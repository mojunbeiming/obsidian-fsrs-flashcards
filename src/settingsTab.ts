/** 设置界面：学习上限、卡片语法、制卡与判卷、错题、诊断。 */

import { App, PluginSettingTab, Setting } from "obsidian";
import { RATINGS, RATING_TEXT, type Rating } from "../sdk/src/fsrs";
import type { QuestionKind } from "../sdk/src/types";
import { ALL_KINDS, KIND_LABEL } from "./studio";
import { NEW_ORDERS, REVIEW_ORDERS, orderLabel, type NewOrder, type ReviewOrder } from "../sdk/src/sort";
import { hostGate, openHostEntry } from "./aiBridge";
import { EXPLANATION_PARTS, type FlashcardSettings } from "./settings";
import type SfcFlashcards from "./main";

/**
 * The card extractor's own AI settings.
 *
 * Provider, endpoint and key moved to the AI Host; what remains here is what
 * the extractor should produce, which is the part the host cannot know.
 */
function renderCardSettings(
  containerEl: HTMLElement,
  save: (patch: Partial<FlashcardSettings>) => void,
  settings: FlashcardSettings,
): void {
  new Setting(containerEl)
    .setName("一次最多几张图片")
    .setDesc("上限 20。图片越多回复越慢，也越容易被截断。")
    .addText((text) =>
      text.setValue(String(settings.aiMaxImages)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiMaxImages: Math.max(1, Math.min(20, count)) });
      }),
    );

  new Setting(containerEl)
    .setName("一次最多生成几张卡片")
    .setDesc("上限 50。超出上限的卡片会被忽略，并在面板上说明。")
    .addText((text) =>
      text.setValue(String(settings.aiMaxCards)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiMaxCards: Math.max(1, Math.min(50, count)) });
      }),
    );

  new Setting(containerEl)
    .setName("允许的题型")
    .setDesc(
      "模型的回复只能使用这些题型。关掉某一项，等于告诉模型不要出这种卡；" +
        "「自动识别题型」关掉后，制卡页会从这里面让你手动挑。",
    );
  for (const kind of ALL_KINDS) {
    // `custom` is left out of the extractor on purpose, so it is not offered here
    // either: a custom card's grading depends on configuration a model cannot
    // supply, and asking for one produces an unmarkable card.
    if (kind === "custom") continue;
    new Setting(containerEl)
      .setName(`  ${KIND_LABEL[kind]}`)
      .addToggle((toggle) =>
        toggle.setValue(settings.aiKinds.includes(kind)).onChange((value) => {
          const next = new Set(settings.aiKinds);
          if (value) next.add(kind);
          else next.delete(kind);
          // Never empty: "no kinds allowed" is not a request the panel can make,
          // and an empty list would produce a prompt naming no kind.
          if (!next.size) return;
          save({ aiKinds: ALL_KINDS.filter((entry) => next.has(entry)) });
        }),
      );
  }

  new Setting(containerEl)
    .setName("默认牌组")
    .setDesc("AI 卡片落在这个牌组里。留空表示用制卡页上当前填的牌组。")
    .addText((text) => text.setValue(settings.aiDeck).onChange((value) => save({ aiDeck: value.trim() })));

  new Setting(containerEl)
    .setName("识别时顺带生成解析")
    .setDesc(
      "默认关闭。关闭时识别只填材料本身；题目缺答案也不会被编一个。" +
        "打开后，识别材料时会连同解析一起生成（仍然只能依据材料）。" +
        "关掉后可以在制卡页按「让 AI 生成解析」，或右键某一栏单独生成。",
    )
    .addToggle((toggle) =>
      toggle.setValue(settings.aiGenerateExplanation).onChange((value) => save({ aiGenerateExplanation: value })),
    );

  new Setting(containerEl)
    .setName("解析包含哪些分节")
    .setDesc("「让 AI 生成解析」时按顺序写这些小节。至少保留一个；全部关掉时回退到解析和要点。");
  for (const part of EXPLANATION_PARTS) {
    new Setting(containerEl)
      .setName(`  ${part}`)
      .addToggle((toggle) =>
        toggle.setValue(settings.aiExplanationParts.includes(part)).onChange((value) => {
          const next = new Set(settings.aiExplanationParts);
          if (value) next.add(part);
          else next.delete(part);
          if (!next.size) return;
          save({ aiExplanationParts: EXPLANATION_PARTS.filter((entry) => next.has(entry)) });
        }),
      );
  }

  new Setting(containerEl)
    .setName("工作台默认来源")
    .setDesc("打开 AI 制卡工作台时默认选中的素材来源。图片上传不会改变这个默认值。")
    .addDropdown((dropdown) =>
      dropdown
        .addOption("text", "文本")
        .addOption("selection", "当前选区")
        .addOption("folder", "笔记库文件夹")
        .addOption("image", "图片")
        .setValue(settings.aiDefaultSource)
        .onChange((value) => save({ aiDefaultSource: value as "text" | "selection" | "folder" | "image" })),
    );

  new Setting(containerEl)
    .setName("上下文：最多几篇笔记")
    .setDesc("选择文件夹时最多送几篇；超出的笔记会在运行过程里标明「已跳过」。")
    .addText((text) =>
      text.setValue(String(settings.aiContextMaxFiles)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiContextMaxFiles: Math.max(1, Math.min(200, count)) });
      }),
    );

  new Setting(containerEl)
    .setName("上下文：总字数上限")
    .setDesc("一次请求最多带多少字的笔记内容；超出时先截断单篇，再跳过后面的笔记。")
    .addText((text) =>
      text.setValue(String(settings.aiContextMaxChars)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiContextMaxChars: Math.max(1_000, Math.min(400_000, count)) });
      }),
    );

  new Setting(containerEl)
    .setName("上下文：单篇上限")
    .setDesc("每篇笔记最多发送多少字。")
    .addText((text) =>
      text.setValue(String(settings.aiContextPerFileChars)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiContextPerFileChars: Math.max(200, Math.min(200_000, count)) });
      }),
    );

  new Setting(containerEl)
    .setName("保留最近几次运行记录")
    .setDesc("运行过程只保留在内存里，不写文件。上限 50。")
    .addText((text) =>
      text.setValue(String(settings.aiTraceKeepRuns)).onChange((value) => {
        const count = Number.parseInt(value.trim(), 10);
        if (Number.isFinite(count)) save({ aiTraceKeepRuns: Math.max(1, Math.min(50, count)) });
      }),
    );
}


export class FlashcardsSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: SfcFlashcards) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const store = this.plugin.store;
    const settings = store.settings;

    // The entry point, placed first because "where do I even open this?" is the
    // question the settings pane gets asked. The list of tabs is here for the
    // same reason: not finding the button and not knowing what is behind it look
    // identical from the outside.
    new Setting(containerEl).setName("卡片中心").setHeading();
    new Setting(containerEl)
      .setName("打开卡片中心")
      .setDesc(
        "四个标签页：复习（今天的队列）、制卡（把笔记里的内容做成卡片）、" +
          "卡片库（按牌组层级浏览与整理）、错题（错过和连错的卡，可一键冲刺重刷）。" +
          "也可以点左侧功能区的卡片图标，或从命令面板运行「打开卡片中心」。",
      )
      .addButton((button) =>
        button.setButtonText("打开卡片中心").onClick(() => {
          void this.plugin.activateStudyView();
        }),
      );

    new Setting(containerEl).setName("学习").setHeading();

    new Setting(containerEl)
      .setName("牌组过滤")
      .setDesc(
        "只学这些牌组，用逗号分隔。留空表示全部牌组。牌组名一般来自笔记里的 " +
          "`deck:` 行，或下面的目录规则。",
      )
      .addText((text) =>
        text
          .setPlaceholder("英语, 政治")
          .setValue(settings.deckFilter)
          .onChange((value) => {
            store.updateSettings({ deckFilter: value.trim() });
          }),
      );

    new Setting(containerEl)
      .setName("每天新卡上限")
      .setDesc("每天最多引入多少张没见过的卡。")
      .addText((text) =>
        text.setValue(String(settings.newPerDay)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 0) store.updateSettings({ newPerDay: parsed });
        }),
      );

    new Setting(containerEl)
      .setName("每天复习上限")
      .setDesc("包含重复复习在内的复习次数上限。学习步骤不受这个上限截断。")
      .addText((text) =>
        text.setValue(String(settings.reviewsPerDay)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 0) store.updateSettings({ reviewsPerDay: parsed });
        }),
      );

    new Setting(containerEl)
      .setName("新卡顺序")
      .setDesc(
        "今天的新卡按什么顺序出场。" +
          "「按手动位置」需要先在卡片库里用「手动排序」安排过；没安排过的卡会排在最后。" +
          "「随机」同一天内稳定、隔天才换，所以中途刷新不会把下一张换掉。",
      )
      .addDropdown((dropdown) => {
        for (const order of NEW_ORDERS) dropdown.addOption(order, orderLabel(order));
        dropdown.setValue(settings.newCardOrder).onChange((value) => {
          store.updateSettings({ newCardOrder: value as NewOrder });
        });
      });

    new Setting(containerEl)
      .setName("复习顺序")
      .setDesc(
        "今天的复习卡按什么顺序出场。复习卡的顺序由到期决定，所以这里没有「手动位置」——" +
          "手动安排只对新卡有意义。",
      )
      .addDropdown((dropdown) => {
        for (const order of REVIEW_ORDERS) dropdown.addOption(order, orderLabel(order));
        dropdown.setValue(settings.reviewCardOrder).onChange((value) => {
          store.updateSettings({ reviewCardOrder: value as ReviewOrder });
        });
      });

    new Setting(containerEl)
      .setName("目标保留率")
      .setDesc(
        "间隔是按这个回忆概率算出来的。0.9 是常用值；调高会缩短间隔、同样的内容需要复习更多次。",
      )
      .addSlider((slider) =>
        slider
          .setLimits(0.7, 0.99, 0.01)
          .setValue(settings.desiredRetention)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ desiredRetention: value })),
      );

    new Setting(containerEl)
      .setName("学习步骤（分钟）")
      .setDesc(
        "新卡在交给长期调度器之前要爬的那段短阶梯。用逗号分隔，例如 `1, 10`。",
      )
      .addText((text) =>
        text.setValue(settings.learningSteps.join(", ")).onChange((value) => {
          const steps = parseSteps(value);
          if (steps.length) store.updateSettings({ learningSteps: steps });
        }),
      );

    new Setting(containerEl)
      .setName("重学步骤（分钟）")
      .setDesc("按「重来」之后，遗忘的卡要重新爬的阶梯。")
      .addText((text) =>
        text.setValue(settings.relearningSteps.join(", ")).onChange((value) => {
          const steps = parseSteps(value);
          if (steps.length) store.updateSettings({ relearningSteps: steps });
        }),
      );

    new Setting(containerEl)
      .setName("最大间隔（天）")
      .setDesc("上限。免得一张已经滚瓜烂熟的卡一消失就是十年。")
      .addText((text) =>
        text.setValue(String(settings.maximumIntervalDays)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 1) {
            store.updateSettings({ maximumIntervalDays: parsed });
          }
        }),
      );

    new Setting(containerEl)
      .setName("状态栏显示到期数量")
      .setDesc(
        "在窗口底部的状态栏显示今天到期的卡片数，点一下就能进卡片中心。" +
          "如果你已经有很多东西挤在状态栏，可以关掉。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.statusBar).onChange((value) => {
          store.updateSettings({ statusBar: value });
          this.plugin.refreshStatusBar();
        }),
      );

    new Setting(containerEl)
      .setName("启用「从选中内容制作卡片」命令")
      .setDesc(
        "加一个命令：把选中的内容做成一张卡。" +
          "如果你更愿意只靠制卡页来制卡，可以关掉。关闭后命令会立刻从命令面板消失。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.enableSelectionCommand).onChange((value) => {
          store.updateSettings({ enableSelectionCommand: value });
        }),
      );

    new Setting(containerEl).setName("卡片").setHeading();

    new Setting(containerEl)
      .setName("收件箱笔记")
      .setDesc(
        "命令创建的卡片会追加到这篇笔记（库内相对路径），前提是没有指定来源笔记。" +
          "它必须在 Obsidian 的索引范围内：放在 `.obsidian/` 下的笔记会被写入但永远扫不到，" +
          "因为点开头的目录被排除在外。",
      )
      .addText((text) =>
        text
          .setPlaceholder("Flashcards inbox.md")
          .setValue(settings.inboxPath)
          .onChange((value) => {
            store.updateSettings({ inboxPath: value.trim() });
          }),
      );

    new Setting(containerEl)
      .setName("卡片索引笔记")
      .setDesc(
        "导出／导入卡片索引用这篇笔记（库内相对路径）。" +
          "卡片与复习进度存在插件目录里，而 `.obsidian/` 既不随 Git 也不随同步走 —— " +
          "换设备前先执行一次「导出卡片索引到笔记」，到新设备上再「从笔记导入」。",
      )
      .addText((text) =>
        text
          .setPlaceholder("Flashcards index.md")
          .setValue(settings.indexPath)
          .onChange((value) => {
            store.updateSettings({ indexPath: value.trim() });
          }),
      );

    new Setting(containerEl)
      .setName("媒体文件放哪")
      .setDesc(
        "「按笔记与段落归类」把插入的图片与录音存到 Flashcards/attachments/<笔记>-<段落>/ 下，" +
          "文件名带字段与时间（题干 20260304-153012.png），" +
          "同一段材料做多张卡也只存一份；「放 Obsidian 的附件目录」是旧行为，" +
          "用你原本的文件名直接放进附件目录。",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("folder", "按笔记与段落归类")
          .addOption("attachment", "放 Obsidian 的附件目录")
          .setValue(settings.mediaPlacement)
          .onChange((value) => {
            store.updateSettings({ mediaPlacement: value === "attachment" ? "attachment" : "folder" });
            this.display();
          }),
      );

    // The legacy reader's options, behind its own switch.
    //
    // They were five top-level rows that did nothing in the default
    // configuration -- the parser is never reached with `legacySyntax` off, so
    // editing them changed no behaviour at all. A control that does nothing is
    // worse than a missing one, because the user reads the silence as their own
    // mistake. Grouped here, they appear exactly when they take effect.
    new Setting(containerEl)
      .setName("识别旧版 `问题 :: 答案` 卡片")
      .setDesc(
        "打开后，扫描会把笔记里含分隔符的行也当作卡片来源，下面几项随之生效。" +
          "关闭时不再从正文里认卡，只保留已有卡片和它们与段落的关联——" +
          "已有的卡片不会因为关掉这一项而消失。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.legacySyntax).onChange((value) => {
          store.updateSettings({ legacySyntax: value });
          // Redraw so the dependent rows appear or disappear immediately: a
          // switch that reveals its own options only after a reopen looks broken.
          this.display();
        }),
      );

    if (settings.legacySyntax) {
      const legacy = containerEl.createDiv({ cls: "sfc-legacy-settings" });
      legacy.createDiv({
        cls: "sfc-muted sfc-small",
        text: "以下设置只影响从旧格式读出来的卡片，不影响制卡页新建的卡片。",
      });

      new Setting(legacy)
        .setName("答案分隔符")
        .setDesc("分隔题干与答案的文本。默认是 `::`。")
        .addText((text) =>
          text.setValue(settings.cardMarker).onChange((value) => {
            const marker = value.trim();
            if (marker) store.updateSettings({ cardMarker: marker });
          }),
        );

      new Setting(legacy)
        .setName("完形填空")
        .setDesc("把 `{{c1::答案}}` 当成填空题，每个序号生成一张卡。")
        .addToggle((toggle) =>
          toggle.setValue(settings.clozeEnabled).onChange((value) => {
            store.updateSettings({ clozeEnabled: value });
          }),
        );

      new Setting(legacy)
        .setName("扫描目录")
        .setDesc(
          "要扫描的库内目录，用逗号分隔。留空表示整库扫描，一般就该这样；" +
            "如果觉得扫描慢，缩小范围是最快的办法。",
        )
        .addText((text) =>
          text
            .setPlaceholder("学习, 闪卡制作")
            .setValue(settings.folders.join(", "))
            .onChange((value) => {
              store.updateSettings({
                folders: value.split(",").map((part) => part.trim()).filter(Boolean),
              });
            }),
        );

      new Setting(legacy)
        .setName("整篇笔记标记")
        .setDesc(
          "把这些标签视为「整篇笔记都是卡片来源」，用逗号分隔。按标签根匹配，" +
            "所以 `flashcards` 也能匹配 `#flashcards/日语`。",
        )
        .addText((text) =>
          text.setValue(settings.noteTags.join(", ")).onChange((value) => {
            store.updateSettings({
              noteTags: value.split(",").map((part) => part.trim().replace(/^#/, "")).filter(Boolean),
            });
          }),
        );

      new Setting(legacy)
        .setName("目录到牌组的规则")
        .setDesc(
          "一行一条，格式是 `目录 = 牌组`。匹配最长的目录优先，所以更具体的规则会覆盖更宽的规则。",
        )
        .addTextArea((area) => {
          area.inputEl.rows = 4;
          area
            .setPlaceholder("学习/英语 = 英语\n学习/日语 = 日语")
            .setValue(settings.folderDecks.map((rule) => `${rule.folder} = ${rule.deck}`).join("\n"))
            .onChange((value) => {
              store.updateSettings({ folderDecks: parseRules(value) });
            });
        });
    }

    new Setting(containerEl)
      .setName("默认题型")
      .setDesc("制卡页打开时选中的题型。它必须是下面启用的题型之一，否则会退回第一个启用的题型。")
      .addDropdown((dropdown) => {
        for (const kind of ALL_KINDS) dropdown.addOption(kind, KIND_LABEL[kind]);
        dropdown.setValue(settings.defaultQuestionKind).onChange((value) => {
          store.updateSettings({ defaultQuestionKind: value as QuestionKind });
        });
      });

    new Setting(containerEl)
      .setName("启用的题型")
      .setDesc("制卡页的题型选择条只显示勾选的题型。全部取消时退回显示全部题型。");

    for (const kind of ALL_KINDS) {
      new Setting(containerEl).setName(KIND_LABEL[kind]).addToggle((toggle) =>
        toggle.setValue(settings.enabledKinds.includes(kind)).onChange((value) => {
          // Read the current list rather than the one captured when the pane was
          // drawn: two toggles in a row would otherwise each write a list built
          // from the same stale snapshot, and the first click would be lost.
          const next = new Set(store.settings.enabledKinds);
          if (value) next.add(kind);
          else next.delete(kind);
          store.updateSettings({ enabledKinds: ALL_KINDS.filter((entry) => next.has(entry)) });
        }),
      );
    }

    new Setting(containerEl).setName("错题").setHeading();

    new Setting(containerEl)
      .setName("错题保留天数")
      .setDesc("答错之后，这张卡会在错题列表里待多少天。超过这个天数就不再显示，除非又答错一次。")
      .addText((text) =>
        text.setValue(String(settings.wrongLookbackDays)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed > 0) store.updateSettings({ wrongLookbackDays: parsed });
        }),
      );

    new Setting(containerEl)
      .setName("连续答对几次移出错题")
      .setDesc("连续答对这么多次之后，卡片会自动离开错题列表。填 0 表示不自动移出，只能手动忽略。")
      .addText((text) =>
        text.setValue(String(settings.wrongClearStreak)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 0) store.updateSettings({ wrongClearStreak: parsed });
        }),
      );

    new Setting(containerEl)
      .setName("错题冲刺写回调度")
      .setDesc(
        "打开后，冲刺里的作答和平时复习一样改变到期时间。默认关闭：" +
          "冲刺是一口气把错题过一遍，把它喂给调度器会让间隔失真；" +
          "关闭时作答仍然记进复习历史，只是不动间隔。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.wrongSprintWrites).onChange((value) => {
          store.updateSettings({ wrongSprintWrites: value });
        }),
      );

    new Setting(containerEl).setName("判卷").setHeading();

    new Setting(containerEl)
      .setName("自动判对记哪一档")
      .setDesc("选择题、填空题这类能自动判卷的卡片，判对之后默认接受哪一档。按回车就是它。")
      .addDropdown((dropdown) => {
        for (const rating of RATINGS) dropdown.addOption(String(rating), `${rating} · ${RATING_TEXT[rating]}`);
        dropdown.setValue(String(settings.correctRating)).onChange((value) => {
          store.updateSettings({ correctRating: Number(value) as Rating });
        });
      });

    new Setting(containerEl)
      .setName("自动判错记哪一档")
      .setDesc("判错之后默认接受哪一档。默认是「重来」，让答错的卡尽快回到队列里。")
      .addDropdown((dropdown) => {
        for (const rating of RATINGS) dropdown.addOption(String(rating), `${rating} · ${RATING_TEXT[rating]}`);
        dropdown.setValue(String(settings.wrongRating)).onChange((value) => {
          store.updateSettings({ wrongRating: Number(value) as Rating });
        });
      });

    new Setting(containerEl)
      .setName("简答必须完全一致")
      .setDesc("打开后只接受与参考答案完全一致的作答（忽略大小写和空格）。默认关闭，用下面的相似度判卷。")
      .addToggle((toggle) =>
        toggle.setValue(settings.shortAnswerStrict).onChange((value) => {
          store.updateSettings({ shortAnswerStrict: value });
        }),
      );

    new Setting(containerEl)
      .setName("简答相似度阈值")
      .setDesc(
        "作答与参考答案的字组重合度达到这个值就算对。0.8 比较宽容，" +
          "调到 1 等于要求逐字一致。只在没有关闭「完全一致」时生效。",
      )
      .addSlider((slider) =>
        slider
          .setLimits(0.3, 1, 0.05)
          .setValue(settings.shortAnswerOverlap)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ shortAnswerOverlap: value })),
      );

    new Setting(containerEl)
      .setName("填空区分大小写")
      .setDesc("打开后 `Apple` 和 `apple` 是两个不同的答案。单个空自己的设置会覆盖这一项。")
      .addToggle((toggle) =>
        toggle.setValue(settings.blankCaseSensitive).onChange((value) => {
          store.updateSettings({ blankCaseSensitive: value });
        }),
      );

    new Setting(containerEl)
      .setName("多选漏选也算对")
      .setDesc(
        "多选题里选对了全部选项但漏掉一个时判为正确。选错任何一个选项永远算错。" +
          "默认关闭：漏选通常意味着只记住了一部分。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.choicePartialCredit).onChange((value) => {
          store.updateSettings({ choicePartialCredit: value });
        }),
      );

    new Setting(containerEl).setName("部分分怎么记档").setHeading();
    containerEl.createDiv({
      cls: "setting-item-description",
      text:
        "填空和简答做对一部分时，自动建议哪一档。100% 是简单，往下依次是良好、困难，低于困难就是重来。" +
        "四档按钮永远可以手动覆盖这个建议。",
    });
    // Writing all three boundaries together keeps them ordered: a control that
    // could set Easy below Good would produce a rule that grades nonsense, and
    // the user cannot be expected to know which order the names imply.
    const setRatio = (area: "blank" | "short", level: "easy" | "good" | "hard", value: number) => {
      const current = store.settings;
      const keys =
        area === "blank"
          ? { easy: "blankEasyRatio", good: "blankGoodRatio", hard: "blankHardRatio" } as const
          : { easy: "shortEasyRatio", good: "shortGoodRatio", hard: "shortHardRatio" } as const;
      const next = {
        blankEasyRatio: current.blankEasyRatio,
        blankGoodRatio: current.blankGoodRatio,
        blankHardRatio: current.blankHardRatio,
        shortEasyRatio: current.shortEasyRatio,
        shortGoodRatio: current.shortGoodRatio,
        shortHardRatio: current.shortHardRatio,
      };
      next[keys[level]] = value;
      const easy = next[keys.easy];
      const good = next[keys.good];
      const hard = next[keys.hard];
      if (easy < good) {
        if (level === "easy") next[keys.good] = easy;
        else next[keys.easy] = good;
      }
      if (next[keys.good] < hard) {
        if (level === "hard") next[keys.good] = hard;
        else next[keys.hard] = next[keys.good];
      }
      store.updateSettings(next);
    };
    const ratioSetting = (
      area: "blank" | "short",
      level: "easy" | "good" | "hard",
      name: string,
      ratioValue: number,
    ) => {
      new Setting(containerEl)
        .setName(name)
        .setDesc(`占比达到 ${Math.round(ratioValue * 100)}% 时建议这一档。`)
        .addSlider((slider) =>
          slider
            .setLimits(0, 1, 0.05)
            .setValue(ratioValue)
            .setDynamicTooltip()
            .onChange((value) => setRatio(area, level, value)),
        );
    };
    ratioSetting("blank", "easy", "填空：简单档阈值", settings.blankEasyRatio);
    ratioSetting("blank", "good", "填空：良好档阈值", settings.blankGoodRatio);
    ratioSetting("blank", "hard", "填空：困难档阈值", settings.blankHardRatio);
    ratioSetting("short", "easy", "简答：简单档阈值", settings.shortEasyRatio);
    ratioSetting("short", "good", "简答：良好档阈值", settings.shortGoodRatio);
    ratioSetting("short", "hard", "简答：困难档阈值", settings.shortHardRatio);

    new Setting(containerEl)
      .setName("简答：务必点最低命中率")
      .setDesc(
        "写出的务必点低于这个比例时直接判错，不再看可选要点的补偿。0 表示不启用。" +
          "想让「一个要点都没写、只写对几个词」不再靠相似度蒙混过关时，调到 0.5 左右。",
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 1, 0.05)
          .setValue(settings.shortRequiredPointFloor)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ shortRequiredPointFloor: value })),
      );

    new Setting(containerEl).setName("AI 制卡").setHeading();

    const gate = hostGate(this.app);
    new Setting(containerEl)
      .setName("模型与密钥")
      .setDesc(gate.ok ? "由 AI Host 提供；本插件不再保存 API Key。" : gate.message)
      .addButton((button) => button.setButtonText(gate.ok ? "打开 AI 聊天" : "查看说明").onClick(() => openHostEntry(this.app)));

    renderCardSettings(containerEl, (patch) => void store.updateSettings(patch), settings);

    new Setting(containerEl).setName("诊断").setHeading();

    // The path is the answer to "the vault file never moved": the plugin used to
    // write relative to the process CWD, and a plugin that says where its data
    // actually is makes that diagnosable without reading source.
    new Setting(containerEl)
      .setName("数据目录")
      .setDesc(
        this.plugin.legacyDataDir
          ? `${store.dataPath}（本次启动从旧位置 ${this.plugin.legacyDataDir} 迁移过文件；旧文件保留）`
          : store.dataPath,
      );

    const report = store.report;
    const summary =
      `${store.allCards.length} 张卡片 · 已记录 ${store.reviewCount()} 次复习` +
      (report.corruptBackup ? ` · 此前数据已备份到 ${report.corruptBackup}` : "");
    new Setting(containerEl)
      .setName("状态")
      .setDesc(summary)
      .addButton((button) =>
        button.setButtonText("立即重新扫描").onClick(async () => {
          button.setDisabled(true);
          button.setButtonText("扫描中……");
          try {
            const result = await this.plugin.rescan(true);
            this.plugin.notify(
              `已扫描 ${result.files} 篇笔记 · 新增 ${result.added} · 更新 ${result.updated} · ` +
                `失效 ${result.orphaned}`,
              6000,
            );
            this.display();
          } finally {
            button.setDisabled(false);
            button.setButtonText("立即重新扫描");
          }
        }),
      );

    new Setting(containerEl)
      .setName("来源已失效的卡片")
      .setDesc(
        "来源笔记已经不在的卡片。它们的复习历史会完整保留，" +
          "把笔记恢复回来，这些卡就会原样复活。",
      )
      .addButton((button) =>
        button.setButtonText("查看").onClick(() => {
          const orphans = store.allCards.filter((card) => card.orphaned);
          this.plugin.notify(
            orphans.length
              ? `${orphans.length} 张卡片找不到来源，例如：` +
                  orphans.slice(0, 3).map((card) => card.file).join("、")
              : "没有来源失效的卡片。",
            8000,
          );
        }),
      );
  }
}

function parseSteps(value: string): number[] {
  return value
    .split(/[,\s]+/)
    .map((part) => Number(part))
    .filter((part) => Number.isFinite(part) && part > 0);
}

function parseRules(value: string): { folder: string; deck: string }[] {
  const rules: { folder: string; deck: string }[] = [];
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // `=` rather than `:` so a Windows path or a deck name containing a colon
    // still parses, and so the line reads as an assignment.
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const folder = trimmed.slice(0, separator).trim();
    const deck = trimmed.slice(separator + 1).trim();
    if (folder && deck) rules.push({ folder, deck });
  }
  return rules;
}