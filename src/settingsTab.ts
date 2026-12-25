/** 设置界面：学习上限、卡片语法、制卡与判卷、错题、诊断。 */

import { App, FileSystemAdapter, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import { RATINGS, RATING_TEXT, type Rating } from "../sdk/src/fsrs";
import type { QuestionKind } from "../sdk/src/types";
import { ALL_KINDS, KIND_LABEL } from "./studio";
import { NEW_ORDERS, REVIEW_ORDERS, orderLabel, type NewOrder, type ReviewOrder } from "../sdk/src/sort";
import { checkDsh, resolveDshCommand, resolveDshCwd } from "./dsh/dshProfile";
import { ensureAgentSkill } from "./agentSkillInstall";
import type SfcFlashcards from "./main";
import type { FlashcardSettings } from "./settings";
import { readAutoStart, writeAutoStart } from "./web/lanServer";
import { AI_PROVIDER_GROUPS, providerById } from "../sdk/src/aiProviders";
import { ownAiBackend } from "./aiOwn";

/**
 * The card extractor's own AI settings.
 *
 * Provider, endpoint and key moved to the AI Host; what remains here is what
 * the extractor should produce, which is the part the host cannot know.
 */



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

    new Setting(containerEl).setName("手机 / 平板复习（局域网）").setHeading();
    new Setting(containerEl)
      .setName("打开手机复习页面")
      .setDesc(
        "在电脑上启动一个只对同一 Wi-Fi 开放的页面。手机或平板用浏览器打开它会显示的地址，" +
          "输入 6 位配对码后就能复习闪卡、勾选任务；评分和勾选会直接写回这台电脑上的数据。" +
          "不需要安装 App，也不经过互联网。",
      )
      .addButton((button) =>
        button.setButtonText("打开配对页面").setCta().onClick(() => {
          void this.plugin.openLanPairing();
        }),
      );
    if (Platform.isDesktop) {
      new Setting(containerEl)
        .setName("打开 Obsidian 时自动启动")
        .setDesc("关掉后，只有运行命令「打开手机复习页面」才会启动局域网服务。")
        .addToggle((toggle) =>
          toggle.setValue(readAutoStart(this.app)).onChange((value) => {
            writeAutoStart(this.app, value);
          }),
        );
      new Setting(containerEl)
        .setName("重置配对")
        .setDesc("换一个新的访问令牌和配对码。已经配对的手机需要重新输入配对码。")
        .addButton((button) =>
          button.setWarning().setButtonText("重置").onClick(() => {
            void this.plugin.resetLanPairing();
          }),
        );
    } else {
      new Setting(containerEl)
        .setName("当前设备不支持启动服务")
        .setDesc("手机复习页面需要电脑版 Obsidian 作为服务端；手机端只负责用浏览器访问。");
    }

    // The model configuration, right below the LAN section because the phone page
    // is the reason it exists: the assistant used to require installing a second
    // plugin, which is a step nobody takes from a phone.
    new Setting(containerEl).setName("AI 助手（本插件自带）").setHeading();
    containerEl.createDiv({
      cls: "setting-item-description",
      text:
        "填上就能用，不必再装别的插件；留空则回退到「AI Host」（sfc-ai）。" +
        "密钥只写进这台电脑的插件数据里，手机页面不会拿到它——手机只把题目文字发到本机。",
    });
    {
      const current = providerById(settings.aiProvider);
      const providerSetting = new Setting(containerEl)
        .setName("服务商")
        .setDesc(current?.hint ?? "选一个服务商，或选「自定义」自己填地址。");
      providerSetting.addDropdown((dropdown) => {
        for (const group of AI_PROVIDER_GROUPS) {
          for (const preset of group.providers) dropdown.addOption(preset.id, preset.label);
        }
        dropdown.addOption("custom", "自定义（OpenAI 兼容 / 中转）");
        return dropdown.setValue(settings.aiProvider).onChange((value) => {
          const preset = providerById(value);
          store.updateSettings({
            aiProvider: value,
            // The stamp is what lets `readAiSettings` tell this provider's saved
            // address from the previous one's leftover; switching without it is
            // how "DeepSeek 官方 API" ends up pointed at a local port.
            aiStoredFor: value,
            aiBaseUrl: preset?.id === "custom" ? settings.aiBaseUrl : "",
            aiModel: preset?.id === "custom" ? settings.aiModel : "",
            aiProtocol: preset?.id === "custom" ? settings.aiProtocol : "",
            aiAuthHeader: preset?.auth === "custom" ? (preset.header ?? "") : "",
            aiAuthPrefix: preset?.auth === "custom" ? (preset.prefix ?? "") : "",
          });
          this.display();
        });
      });
    }
    new Setting(containerEl)
      .setName("API Key")
      .setDesc(
        settings.aiApiKey
          ? "已保存一份密钥。留空不改；要换或清掉，直接在下面输入或点右边的按钮。"
          : "在这家服务商的控制台申请后粘贴进来。留空表示不使用本插件自带的模型。",
      )
      .addText((text) =>
        text.setPlaceholder(settings.aiApiKey ? "已保存，输入可替换" : "sk-…").onChange((value) => {
          const trimmed = value.trim();
          if (trimmed) store.updateSettings({ aiApiKey: trimmed });
        }),
      )
      .addExtraButton((button) =>
        button
          .setIcon("trash")
          .setTooltip("清掉已保存的密钥")
          .onClick(() => {
            store.updateSettings({ aiApiKey: "" });
            this.display();
          }),
      );
    new Setting(containerEl)
      .setName("端点地址")
      .setDesc("留空就用服务商自己的地址；只有「自定义」和中转站才需要填。")
      .addText((text) =>
        text
          .setPlaceholder(providerById(settings.aiProvider)?.baseUrl || "留空用默认地址")
          .setValue(settings.aiBaseUrl)
          .onChange((value) => store.updateSettings({ aiBaseUrl: value.trim() })),
      );
    new Setting(containerEl)
      .setName("模型")
      .setDesc("留空就用服务商的默认模型。")
      .addText((text) =>
        text
          .setPlaceholder(providerById(settings.aiProvider)?.model || "deepseek-flash")
          .setValue(settings.aiModel)
          .onChange((value) => store.updateSettings({ aiModel: value.trim() })),
      );
    new Setting(containerEl)
      .setName("超时（秒）")
      .setDesc("一次请求最多等多久。网络慢可以调大。")
      .addText((text) =>
        text.setValue(String(Math.round(settings.aiTimeoutMs / 1000))).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 600) {
            store.updateSettings({ aiTimeoutMs: parsed * 1000 });
          }
        }),
      );
    new Setting(containerEl)
      .setName("试一下")
      .setDesc("发一条最短的请求，确认地址、模型和密钥都对得上。")
      .addButton((button) =>
        button.setButtonText("测试连接").onClick(async () => {
          const own = ownAiBackend(store.settings);
          if (!own.ok) {
            new Notice(own.problems.join(" ") || "还没有配置模型。", 8000);
            return;
          }
          button.setDisabled(true);
          button.setButtonText("请求中…");
          try {
            const reply = await own.backend.complete({
              messages: [{ role: "user", text: "回复两个字：可用" }],
              maxTokens: 32,
            });
            new Notice("连接正常：" + (reply.text.trim() || "(空回复)"), 8000);
          } catch (error) {
            new Notice("请求失败：" + (error instanceof Error ? error.message : String(error)), 12000);
          } finally {
            button.setDisabled(false);
            button.setButtonText("测试连接");
          }
        }),
      );

    new Setting(containerEl).setName("闯关模式（可选）").setHeading();
    new Setting(containerEl)
      .setName("开启认知域")
      .setDesc(
        "把复习进度显示成一张会散雾的知识地图：节点稳定度、可得性、每日远征与质量型成就。" +
          "关掉后复习面板与以前完全一样，已有的复习进度不受影响。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.gameMode).onChange((value) => {
          store.updateSettings({ gameMode: value });
          this.plugin.refreshGameSurfaces();
        }),
      );
    new Setting(containerEl)
      .setName("复习时显示读数")
      .setDesc("在复习面板顶部显示今日远征、节点稳定度与可得性、本段留存率与本次巩固量。")
      .addToggle((toggle) =>
        toggle.setValue(settings.gameHud).onChange((value) => {
          store.updateSettings({ gameHud: value });
          this.plugin.refreshGameSurfaces();
        }),
      );
    new Setting(containerEl)
      .setName("界面动效")
      .setDesc(
        "地图节点、趋势图表与成就卡的入场/生长动画。跟随系统时，系统开启「减少动态」就不播放；" +
          "如果系统全局关了动画，这里选「始终开启」仍然能看到动效。",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("system", "跟随系统")
          .addOption("on", "始终开启")
          .addOption("off", "关闭")
          .setValue(settings.motion)
          .onChange((value) => {
            store.updateSettings({ motion: value === "on" || value === "off" ? value : "system" });
            this.plugin.refreshGameSurfaces();
          }),
      );
    new Setting(containerEl)
      .setName("每日目标题量")
      .setDesc("一天答多少张算达标（远征与日进度用这个数）。")
      .addText((text) =>
        text.setValue(String(settings.dailyGoalCards)).onChange((value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 500) {
            store.updateSettings({ dailyGoalCards: parsed });
          }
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
        `命令创建的卡片会追加到这篇笔记（库内相对路径），前提是没有指定来源笔记。它必须在索引范围内：放在 \`${this.app.vault.configDir}/\` 下的笔记会被写入但永远扫不到，因为点开头的目录被排除在外。`,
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
          `卡片与复习进度存在插件目录里，而 \`${this.app.vault.configDir}/\` 既不随 Git 也不随同步走  ` +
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

    new Setting(containerEl).setName("复盘与诊断").setHeading();

    new Setting(containerEl)
      .setName("默认看多久")
      .setDesc("诊断页和复盘笔记默认统计最近多少天。页面上随时可以切换。")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("7d", "近 7 天")
          .addOption("14d", "近 14 天")
          .addOption("30d", "近 30 天")
          .addOption("all", "全部");
        dropdown.setValue(settings.reviewPreset).onChange((value) => {
          store.updateSettings({ reviewPreset: value as FlashcardSettings["reviewPreset"] });
        });
      });

    new Setting(containerEl)
      .setName("掌握度及格线")
      .setDesc("训练组的掌握度达到这个分数才算过关。低于它的组会在诊断页标出来。")
      .addSlider((slider) =>
        slider
          .setLimits(0, 100, 5)
          .setValue(settings.reviewPassLine)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ reviewPassLine: value })),
      );

    new Setting(containerEl)
      .setName("判定等级所需样本")
      .setDesc("一个训练组至少要有这么多次作答，才允许它显示等级；否则一律显示「样本不足」。")
      .addSlider((slider) =>
        slider
          .setLimits(1, 50, 1)
          .setValue(settings.reviewMinSample)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ reviewMinSample: value })),
      );

    new Setting(containerEl)
      .setName("答错后记录错因")
      .setDesc("答错时先选一个错因码（知识缺口 / 方法选错 / 计算错 / 读题错 / 超时），诊断才能定位到具体训练组。")
      .addToggle((toggle) =>
        toggle.setValue(settings.reviewCollectReason).onChange((value) => {
          store.updateSettings({ reviewCollectReason: value });
        }),
      );

    new Setting(containerEl)
      .setName("复盘笔记目录")
      .setDesc("生成的周复盘写进这个文件夹。留空则用 13天冲刺/_复盘。")
      .addText((text) =>
        text
          .setPlaceholder("13天冲刺/_复盘")
          .setValue(settings.reviewFolder)
          .onChange((value) => {
            store.updateSettings({ reviewFolder: value.trim() });
          }),
      );

    new Setting(containerEl).setName("朗读").setHeading();

    new Setting(containerEl)
      .setName("自动读题")
      .setDesc("卡片一出现就自动朗读题目。适合闭着眼睛听题的场景；平时建议关掉，免得每张卡都开口。")
      .addToggle((toggle) =>
        toggle.setValue(settings.speechAutoPlay).onChange((value) => store.updateSettings({ speechAutoPlay: value })),
      );

    new Setting(containerEl)
      .setName("自动读答案")
      .setDesc("判完一张卡后自动朗读答案与解析，接着进入下一张。配合自动读题就是一个完整的「听题」循环。")
      .addToggle((toggle) =>
        toggle.setValue(settings.speechAutoAnswer).onChange((value) => store.updateSettings({ speechAutoAnswer: value })),
      );

    new Setting(containerEl)
      .setName("用哪个声音")
      .setDesc(
        "「AI Host」用 DeepSeek 的语音，音质更好但需要 Key 和网络；" +
          "「系统语音」用 Windows 自带的中文语音，离线免费；" +
          "「自动」优先 AI Host，没装或没配 Key 时自动退回系统语音。",
      )
      .addDropdown((dropdown) => {
        dropdown
          .addOption("auto", "自动")
          .addOption("host", "AI Host（DeepSeek）")
          .addOption("local", "系统语音（离线）");
        dropdown.setValue(settings.speechEngine).onChange((value) => {
          store.updateSettings({
            speechEngine: value === "host" || value === "local" ? value : "auto",
          });
        });
      });

    new Setting(containerEl)
      .setName("DeepSeek 声音")
      .setDesc("只在使用 AI Host 朗读时生效。语种按文字自动判断。")
      .addDropdown((dropdown) => {
        dropdown.addOption("stella", "stella（女声）").addOption("tide", "tide（男声）");
        dropdown.setValue(settings.speechVoice).onChange((value) => {
          store.updateSettings({ speechVoice: value === "tide" ? "tide" : "stella" });
        });
      });

    new Setting(containerEl)
      .setName("语音缓存目录")
      .setDesc("合成过的音频按内容存到这里，重复听同一张卡不再计费。留空表示不缓存。")
      .addText((text) =>
        text
          .setPlaceholder("13天冲刺/_语音")
          .setValue(settings.speechCacheFolder)
          .onChange((value) => {
            store.updateSettings({ speechCacheFolder: value.trim() });
          }),
      );

    new Setting(containerEl)
      .setName("每次朗读的字数")
      .setDesc("长卡会按句子切成多段依次播放。字数越小请求越多，但每段更容易听懂、失败也只丢一段。")
      .addSlider((slider) =>
        slider
          .setLimits(120, 2000, 60)
          .setValue(settings.speechMaxChars)
          .setDynamicTooltip()
          .onChange((value) => store.updateSettings({ speechMaxChars: value })),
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

    new Setting(containerEl).setName("DSH Agent（本地 ACP）").setHeading();
    new Setting(containerEl)
      .setName("启用 DSH Agent")
      .setDesc(
        "打开后，卡片中心会多一个 DSH 聊天面板：它启动本机的 dsh --profile acp，" +
          "按你的 DSH 模型与技能对话，工具调用、权限确认与用量都会显示出来。" +
          "插件本身仍不发网络请求；是 DSH 子进程按它自己的配置联网。",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.dshEnabled).onChange((value) => {
          store.updateSettings({ dshEnabled: value });
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName("dsh 命令")
      .setDesc("留空表示使用 PATH 里的 dsh。也可以填绝对路径，例如 D:\\Tools\\dsh\\dsh.cmd。")
      .addText((text) =>
        text.setValue(settings.dshCli).onChange((value) => void store.updateSettings({ dshCli: value.trim() })),
      );

    new Setting(containerEl)
      .setName("DSH_HOME")
      .setDesc("留空表示 $DSH_HOME 或 ~/.dsh。用于定位 DSH 的 skills、会话与凭据。")
      .addText((text) =>
        text.setValue(settings.dshHome).onChange((value) => void store.updateSettings({ dshHome: value.trim() })),
      );

    new Setting(containerEl)
      .setName("工作目录")
      .setDesc("ACP 会话的 cwd。留空表示当前 vault 根目录；工作区 .dsh/skills 会从这里加载。")
      .addText((text) =>
        text.setValue(settings.dshCwd).onChange((value) => void store.updateSettings({ dshCwd: value.trim() })),
      );

    new Setting(containerEl)
      .setName("默认模型")
      .setDesc("留空表示用 ACP 返回的第一个模型；聊天头部仍可切换。值就是 ACP 选项的 currentValue。")
      .addText((text) =>
        text.setValue(settings.dshModel).onChange((value) => void store.updateSettings({ dshModel: value.trim() })),
      );


    new Setting(containerEl)
      .setName("默认推理挡位")
      .setDesc("新对话的推理挡位；聊天输入框右下角的模型位仍可单独切换。")
      .addDropdown((dropdown) => {
        for (const [value, label] of [["off", "关闭"], ["low", "低"], ["high", "高"], ["max", "最高"]] as const) {
          dropdown.addOption(value, label);
        }
        dropdown.setValue(settings.dshReasoning).onChange((value) => void store.updateSettings({ dshReasoning: value }));
      });

    new Setting(containerEl)
      .setName("DSH 权限策略")
      .setDesc("本插件对 ACP 权限请求的本地策略：仅可查看 / 工作区内修改 / 完全权限；不是 ACP 原生权限模式。")
      .addDropdown((dropdown) => {
        dropdown.addOption("read-only", "仅可查看");
        dropdown.addOption("workspace-write", "工作区内修改");
        dropdown.addOption("danger-full-access", "完全权限");
        dropdown.setValue(settings.dshPermissionMode).onChange((value) => void store.updateSettings({ dshPermissionMode: value === "read-only" || value === "danger-full-access" ? value : "workspace-write" }));
      });

    new Setting(containerEl)
      .setName("语音输入")
      .setDesc("使用 Windows 本机 SAPI 识别中文/英文，只把识别出的文字发进输入框；不把音频发给模型，也不联网。")
      .addToggle((toggle) => toggle.setValue(settings.voiceInputEnabled).onChange((value) => void store.updateSettings({ voiceInputEnabled: value })));
    new Setting(containerEl)
      .setName("语音语言")
      .setDesc("选择本机识别器语言；需要系统已安装对应语音识别。")
      .addDropdown((dropdown) => {
        dropdown.addOption("zh-CN", "中文（zh-CN）");
        dropdown.addOption("en-US", "English (en-US)");
        dropdown.setValue(settings.voiceLanguage).onChange((value) => void store.updateSettings({ voiceLanguage: value }));
      });

    new Setting(containerEl)
      .setName("本地记忆")
      .setDesc("每轮注入 USER.md 与 MEMORY.md，并按问题召回长期事实。记忆只是资料，当前指令优先。")
      .addToggle((toggle) => toggle.setValue(settings.memoryEnabled).onChange((value) => void store.updateSettings({ memoryEnabled: value })));
    new Setting(containerEl)
      .setName("记忆召回条数")
      .setDesc("每轮最多召回多少条长期事实。")
      .addSlider((slider) => slider.setLimits(1, 10, 1).setValue(settings.memoryRecallLimit).setDynamicTooltip().onChange((value) => void store.updateSettings({ memoryRecallLimit: value })));

    new Setting(containerEl)
      .setName("日历周起始")
      .setDesc("主页月历以周一或周日开头。")
      .addDropdown((dropdown) => {
        dropdown.addOption("1", "周一");
        dropdown.addOption("0", "周日");
        dropdown.setValue(String(settings.calendarWeekStart)).onChange((value) => void store.updateSettings({ calendarWeekStart: value === "0" ? 0 : 1 }));
      });
    new Setting(containerEl)
      .setName("任务计划上限")
      .setDesc("Agent 一次 stageTasks 最多暂存多少条任务。")
      .addSlider((slider) => slider.setLimits(1, 30, 1).setValue(settings.taskPlanMaxItems).setDynamicTooltip().onChange((value) => void store.updateSettings({ taskPlanMaxItems: value })));

    new Setting(containerEl)
      .setName("MCP servers（JSON）")
      .setDesc("传给 ACP session/new 的 mcpServers 数组。留空为 []；格式见 ACP 的 McpServer。")
      .addTextArea((area) => {
        area.inputEl.rows = 3;
        area
          .setValue(settings.dshMcpServers)
          .onChange((value) => void store.updateSettings({ dshMcpServers: value }));
      });

    new Setting(containerEl)
      .setName("额外 DSH patch")
      .setDesc("可选：一个 cordis patch 文件路径，启动 ACP 时用 --patch 叠加。用于追加 headless 兼容的 bundle/MCP。")
      .addText((text) =>
        text.setValue(settings.dshExtraPatch).onChange((value) => void store.updateSettings({ dshExtraPatch: value.trim() })),
      );

    new Setting(containerEl)
      .setName("单轮超时（分钟）")
      .setDesc("0 表示不设超时；超时后聊天会停止并 kill 进程树。")
      .addText((text) =>
        text.setValue(String(settings.dshTimeoutMinutes)).onChange((value) => {
          const parsed = Number.parseInt(value.trim(), 10);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 240) {
            void store.updateSettings({ dshTimeoutMinutes: parsed });
          }
        }),
      );

    new Setting(containerEl)
      .setName("检测 DSH")
      .setDesc("运行 dsh --version，检查命令是否可用。不会调用模型。")
      .addButton((button) => {
        button.setButtonText("检测").onClick(async () => {
          const adapter = this.app.vault.adapter;
          const root = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
          const command = resolveDshCommand(store.settings.dshCli);
          const cwd = resolveDshCwd(root, store.settings.dshCwd);
          const check = await checkDsh(command, cwd || root || ".");
          if (!check.ok) new Notice("DSH 检测失败：" + check.error, 8000);
          else new Notice("DSH " + check.version + (check.warning ? "\n" + check.warning : ""), 8000);
        });
      });

    new Setting(containerEl)
      .setName("Obsidian CLI 命令")
      .setDesc(
        "Agent 用它读取笔记/文件夹/整库内容，并调用 Obsidian 插件命令（obsidian eval）。" +
          "留空或填 obsidian；需要先在 Obsidian 设置中安装官方 CLI。",
      )
      .addText((text) =>
        text.setValue(settings.obsidianCli).onChange((value) => void store.updateSettings({ obsidianCli: value.trim() || "obsidian" })),
      );

    new Setting(containerEl)
      .setName("闪卡 Agent 技能")
      .setDesc("把当前 API 版本和制卡/计划约定写到工作区 .dsh/skills/flashcards/SKILL.md，供 DSH 自动加载。")
      .addButton((button) => {
        button.setButtonText("安装 / 更新").onClick(async () => {
          const result = await ensureAgentSkill(this.plugin, { force: true });
          new Notice(
            result === "skipped"
              ? "请先启用 DSH Agent 并同意本地进程。"
              : result === "failed"
                ? "写入技能失败。"
                : "已安装 / 更新 .dsh/skills/flashcards/SKILL.md。",
            8000,
          );
        });
      });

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