/**
 * sfc-flashcards -- the plugin entry point.
 *
 * Responsibilities, and nothing else: own the store, keep the scan in step with
 * the vault, register the view and commands, and publish the shared API. All
 * scheduling lives in the SDK; all card syntax lives in cards.ts; both are
 * tested without Obsidian.
 *
 * The scan policy is the part worth reading. A full-vault scan on every edit is
 * what makes a plugin feel heavy, and it has a worse failure mode than slowness:
 * while a vault-wide sync is still copying files in, a full scan sees cards that
 * are only *temporarily* missing and orphans them. So this file separates three
 * cases -- a single edited file (rescan just it), a delete or rename (mark just
 * that file), and an explicit user-requested rescan (full, authoritative).
 */

import { Editor, Notice, Platform, Plugin, TFile, WorkspaceLeaf, addIcon } from "obsidian";
import { createVaultFs } from "../sdk/src/vaultFs";
import type { FsShim } from "../sdk/src/persist";
import { API_VERSION, PLUGIN_IDS, getApi, publishApi, unpublishApi } from "../sdk/src/api";
import { iconName, registerFallbackIcons } from "../sdk/src/icons";
import { confirmAction } from "../sdk/src/uiDialogs";
import { Scheduler, type Rating, type ReviewOutcome } from "../sdk/src/fsrs";
import { buildQueue } from "../sdk/src/queue";
import { dayOfInstant } from "../sdk/src/clock";
import { streakFrom } from "../sdk/src/heat";
import { cardId, randomId } from "../sdk/src/ids";
import { normalizeDeckName } from "./vault";
import { DEFAULT_INBOX_PATH } from "./settings";
import { FlashcardStore, blockKey } from "./store";
import { ensureDir, nodeFs } from "./obsidianFs";
import { legacyPluginDir, migrateLegacyData, resolvePluginDir } from "./pluginDir";
import { scanFile, type VaultFile } from "./vault";
import { ScanQueue } from "./scanQueue";
import { looksLikeCardSource, parseCards } from "./cards";
import { StudyView, VIEW_TYPE_STUDY } from "./studyView";
import { AiStudioView, VIEW_TYPE_AI_STUDIO } from "./aiStudioView";
import { AiStudioPanel } from "./aiStudioPanel";
import type { AiRunSnapshot } from "../sdk/src/aiTrace";
import { BlockCardsModal } from "./blockCards";
import { FlashcardsSettingTab } from "./settingsTab";
import { buildApi } from "./api";
import { parseReviewParams, summarizeReviews } from "./block";
import { getSides, invalidate } from "./sideCache";
import { resolveFile } from "./render";
import {
  DEFAULT_MARKER_PREFIX,
  RELOCATE_WINDOW,
  blockTextAt,
  contentHash,
  findBlockTokens,
  insertMarker,
  makeLink,
  resolveLinks,
  type InsertRefusal,
} from "./marker";
import { blankCards, draftToContent, previewOf, validateDraft, type StudioDraft } from "./studio";
import { dueLabel, dueTooltip } from "./statusBar";
import { DEFAULT_INDEX_PATH, readIndexNote, writeIndexNote } from "./capture";
import { flashcardsSkill } from "./aiSkill";
import type { HostSkillApi } from "./aiBridge";
import type { NewCardInput } from "../sdk/src/api";
import type { Card } from "../sdk/src/types";

/**
 * Debounce for a burst of edits, in ms.
 *
 * A constant rather than a setting: the only reason to change it is a machine
 * slow enough that scanning hurts, and someone in that position wants fewer
 * cards and a smaller vault, not a number to tune. (It was a setting until v0.2.1
 * and nobody but the author could say what a good value looked like.)
 */
const SCAN_DEBOUNCE_MS = 700;

/** Why a marker could not be placed, in the interface language. */
function refusalMessage(reason: InsertRefusal): string {
  switch (reason) {
    case "fenced":
      return "选中的位置在代码块里，代码块里的 ^ 不构成块 ID。请选代码块外的段落。";
    case "empty":
      return "这篇笔记是空的，无法插入标记。";
    case "invalid-id":
      return "生成的标记不合法，请换一个位置重试。";
    case "no-line":
      return "选中的行超出了笔记范围，请重新选择。";
    default:
      return "无法插入标记。";
  }
}

export interface ScanReport {
  files: number;
  added: number;
  updated: number;
  orphaned: number;
}

/**
 * The vault's absolute root, from whichever adapter field this Obsidian exposes.
 *
 * A plugin's `data.json` belongs under it, and the old code's relative path did
 * not: this is the value that turns `.obsidian/plugins/<id>` from "wherever the
 * process happened to start" into a real directory inside the vault.
 */
function vaultBasePath(app: { vault: { adapter: unknown } }): string {
  const adapter = app.vault.adapter as { getBasePath?: () => string; basePath?: string };
  return adapter.getBasePath?.() ?? adapter.basePath ?? "";
}

export default class SfcFlashcards extends Plugin {
  store!: FlashcardStore;
  /** The resolved data directory, shown in diagnostics so the real path is never a guess. */
  dataDir = "";
  /** The platform shim the store was built with, reused by diagnostics/imports. */
  dataFs!: FsShim;
  /** Where a one-time migration read from, when the old relative path held newer data. */
  legacyDataDir = "";
  /** The status bar item, once `registerStatusBar` has run. */
  private statusBarEl: HTMLElement | null = null;
  /**
   * Finished AI runs, newest first.
   *
   * Kept on the plugin rather than the workspace view: the view is rebuilt when
   * its leaf moves or the workspace reloads, and a process panel that forgot
   * every run on a tab switch would be a panel nobody trusts.
   */
  aiRunHistory: AiRunSnapshot[] = [];
  /** A selection the editor menu handed to the AI workspace before it opened. */
  private pendingAiSelection: { file: string; fromLine: number; toLine: number; toCh: number; quote: string } | null = null;
  /** The floating AI workspace, when one is open. At most one at a time. */
  private aiStudioPanel: AiStudioPanel | null = null;
  private api = buildApi(this);
  private scanTimer: number | null = null;
  /**
   * Serialises scans.
   *
   * `merge` folds a waiting call's inputs into the run it is queued behind: a
   * file that changed, or a request upgraded to a full scan, must not be
   * dropped. A full scan subsumes everything, so any pending partial set becomes
   * irrelevant and is cleared.
   */
  private scans = new ScanQueue<ScanReport>({
    run: () => this.performScan(),
    merge: () => {
      if (this.scanRequestIsFull) {
        this.scanRequestFiles = this.app.vault.getMarkdownFiles();
      }
      for (const file of this.pendingFiles) {
        if (!this.scanRequestFiles.includes(file)) this.scanRequestFiles.push(file);
      }
      if (this.pendingFull) this.scanRequestFull = true;
      this.pendingFiles.clear();
      this.pendingFull = false;
    },
  });

  /** The request the next `performScan` will honour. */
  private scanRequestFiles: TFile[] = [];
  private scanRequestFull = false;
  private scanRequestIsFull = false;
  private pendingFull = false;

  async onload(): Promise<void> {
    // Register our own icon names before any view can ask for one. `setIcon`
    // silently renders nothing for a name Obsidian does not have, and an
    // icon-only button with nothing in it is an invisible control.
    registerFallbackIcons((name, svg) => addIcon(name, svg));
    // Resolve the data directory against the vault, never against the process
    // CWD: the fallback used to be relative, and on this machine that put
    // `data.json` beside Obsidian's executable instead of inside the vault.
    // Two ends, one store: desktop resolves an absolute path and uses Node's
    // fs; mobile keeps the vault-relative `manifest.dir` and serves the same
    // synchronous FsShim from a preloaded adapter cache (Obsidian mobile has
    // no Node builtins). The store never learns which one it got.
    const mobile = Platform.isMobile;
    const dir = resolvePluginDir({
      manifestDir: this.manifest.dir,
      configDir: this.app.vault.configDir,
      vaultBase: mobile ? "" : vaultBasePath(this.app),
      pluginId: PLUGIN_IDS.flashcards,
    });
    let dataFs: FsShim;
    if (mobile) {
      const vaultFs = await createVaultFs(this.app.vault.adapter, dir);
      dataFs = vaultFs.shim;
      // The debounced store writer usually lands well before unload; this is
      // the last barrier for the tail that did not.
      this.register(() => void vaultFs.flush());
    } else {
      if (!ensureDir(dir)) {
        new Notice(`无法写入 ${dir}，卡片将不会被保存。`, 15000);
      }
      dataFs = nodeFs();
    }
    // One rescue pass from the old relative location, before the store reads
    // anything. Newer wins; the other copy is backed up, not deleted. It is a
    // desktop-only path: it is resolved from the process CWD, which mobile
    // does not have.
    const legacyDir = mobile
      ? ""
      : legacyPluginDir({
          configDir: this.app.vault.configDir,
          pluginId: PLUGIN_IDS.flashcards,
          cwd: typeof process !== "undefined" ? process.cwd() : "",
        });
    this.dataDir = dir;
    this.dataFs = dataFs;
    const migrated = migrateLegacyData(dataFs, legacyDir, dir, [
      "data.json",
      "reviews.jsonl",
      "card-lists.json",
    ]);
    this.legacyDataDir = migrated.length ? legacyDir : "";
    if (migrated.length) {
      new Notice(`已从旧位置迁移 ${migrated.length} 个文件到 ${dir}（旧文件保留）。`, 15000);
    }
    this.store = new FlashcardStore({ fs: dataFs, dir });
    const report = this.store.load();
    if (report.corruptBackup) {
      new Notice(
        `已保存的卡片状态读取失败，原文件已保留在 ${report.corruptBackup}。` +
          `现以空集合启动；reviews.jsonl 里的复习历史完好未动。`,
        20000,
      );
    }

    // Another Obsidian window on the same vault keeps its own copy of the card
    // state, so the second window to save would otherwise discard the first
    // window's answers without a word. Warning is the honest option: merging two
    // divergent memory states means guessing, and guessing corrupts scheduling.
    this.registerInterval(
      window.setInterval(() => {
        if (this.store.checkExternalChange()) {
          new Notice(
            "另一个窗口改动了已保存的数据。请重载 Obsidian（或在设置里停用再启用本插件）" +
              "以载入新数据，否则你在这里的作答会覆盖掉那个窗口的记录。",
            20000,
          );
          this.store.externalChange = false;
        }
        // The day can roll over while the app sits open, which changes what is
        // due without anything else happening. Piggy-backing on this timer keeps
        // one interval instead of two.
        this.refreshStatusBar();
      }, 60_000),
    );

    this.registerView(VIEW_TYPE_STUDY, (leaf: WorkspaceLeaf) => new StudyView(leaf, this));
    this.registerView(VIEW_TYPE_AI_STUDIO, (leaf: WorkspaceLeaf) => new AiStudioView(leaf, this));
    // Through `iconName` rather than a bare Lucide name: a name that stops
    // resolving leaves the ribbon button in place and draws nothing in it, and
    // an invisible entry point reads as "this plugin has none".
    this.addRibbonIcon(iconName("gallery-vertical-end"), "卡片中心", () =>
      void this.activateStudyView(),
    );
    this.addRibbonIcon(iconName("sparkles"), "AI 制卡工作台", () => void this.activateAiStudio());
    this.registerCommands();
    this.addSettingTab(new FlashcardsSettingTab(this.app, this));
    this.registerReviewBlock();
    this.registerBlockBadges();
    this.registerStatusBar();

    // Publish before anything can ask for it, and unpublish on unload so a
    // disable is visible to the other plugins immediately rather than leaving
    // a dangling object behind.
    publishApi(this.app, PLUGIN_IDS.flashcards, this.api as unknown as { version: number });
    this.register(() => unpublishApi(this.app, PLUGIN_IDS.flashcards));

    // Register the domain skill with the host. `onLayoutReady` is the retry:
    // plugin load order is not guaranteed, and layout-ready fires after every
    // enabled plugin has had its `onload`.
    this.registerHostSkill();
    this.app.workspace.onLayoutReady(() => this.registerHostSkill());

    this.registerVaultEvents();
    this.registerThemeSwap();
    this.app.workspace.onLayoutReady(() => {
      void this.rescan(true);
    });
  }

  /**
   * Let a theme change fade rather than snap.
   *
   * The shared stylesheet gives every surface a transition, but only while `body`
   * carries `sfc-theming` -- a permanently transitioned `background-color` on every
   * panel, button and chip is a permanent repaint tax on scrolling for the sake of
   * a change that happens when the user clicks a theme.
   *
   * The class is removed on a timer rather than on the next `css-change`, because a
   * theme that schedules anything (a snippet re-evaluating, a plugin injecting a
   * late style) fires the event more than once and the transition would then never
   * end. Registered rather than bare-listened, so a plugin reload cannot leave the
   * listener behind.
   */
  private registerThemeSwap(): void {
    let timer: number | null = null;
    this.registerEvent(
      this.app.workspace.on("css-change", () => {
        const body = document.body;
        body.addClass("sfc-theming");
        if (timer !== null) window.clearTimeout(timer);
        // 320ms is --sfc-slow, the longest transition the class enables. Removing
        // the class later than that only costs repaints; removing it earlier cuts
        // the fade off mid-flight, which looks worse than no fade at all.
        timer = window.setTimeout(() => {
          body.removeClass("sfc-theming");
          timer = null;
        }, 320);
      }),
    );
    this.register(() => {
      if (timer !== null) window.clearTimeout(timer);
      document.body.removeClass("sfc-theming");
    });
  }

  onunload(): void {
    this.descheduleScan();
    // Flush before unregistering anything: the debounced writer holds the last
    // answers, and losing them on a plugin reload would be the most annoying
    // possible bug.
    this.store?.save();
  }

  // -- commands ---------------------------------------------------------
  private registerCommands(): void {
    /**
     * One command that answers "is this actually working?" without leaving the
     * app. The first-run questions are: did it load, where is its state, how many
     * cards did it find, and are any of them missing their source note.
     */
    this.addCommand({
      id: "sfc-diagnostics",
      name: "显示诊断信息",
      callback: () => this.notify(this.diagnostics(), 20000),
    });
    this.addCommand({
      id: "sfc-open-study",
      name: "打开卡片中心",
      callback: () => void this.activateStudyView(),
    });
    this.addCommand({
      id: "sfc-open-ai-studio",
      name: "打开 AI 制卡工作台",
      callback: () => void this.activateAiStudio(),
    });
    this.addCommand({
      id: "sfc-open-ai-studio-window",
      name: "在新窗口打开 AI 制卡工作台",
      callback: () => void this.activateAiStudio({ mode: "tab", popout: true }),
    });
    this.addCommand({
      id: "sfc-open-ai-studio-tab",
      name: "在标签页打开 AI 制卡工作台",
      callback: () => void this.activateAiStudio({ mode: "tab" }),
    });

    this.addCommand({
      id: "sfc-rescan",
      name: "重新扫描全库卡片",
      callback: async () => {
        const result = await this.rescan(true);
        new Notice(
          `已扫描 ${result.files} 篇笔记 · 新增 ${result.added} · 更新 ${result.updated} · ` +
            `失效 ${result.orphaned}`,
          6000,
        );
      },
    });

    /**
     * The v0.2 command: the studio, opened with whatever is selected.
     *
     * It is separate from `sfc-make-card` rather than replacing it, because the
     * two do genuinely different things. This one *writes* nothing until the
     * form is saved; the legacy one re-reads the file and lets the parser
     * recognise a `::` line. Keeping both means a vault mid-migration has a
     * working command in either mode.
     */
    this.addCommand({
      id: "sfc-new-card-from-selection",
      name: "从选中内容制作卡片（制卡页）",
      editorCheckCallback: (checking) => {
        if (!this.store.settings.enableSelectionCommand) return false;
        if (checking) return true;
        void this.openStudioWithSelection();
        return true;
      },
    });

    this.addCommand({
      id: "sfc-make-card",
      name: "用分隔符语法制作卡片（旧版）",
      // `editorCheckCallback` rather than a plain `editorCallback`: the command
      // is registered once at load, so a setting read at that moment could never
      // be turned back on without reloading the plugin. Checking here means the
      // toggle applies immediately and the command simply does not appear in the
      // palette while it is off.
      editorCheckCallback: (checking, editor) => {
        if (!this.store.settings.legacySyntax) return false;
        if (!this.store.settings.enableSelectionCommand) return false;
        if (checking) return true;
        void this.makeCardFromSelection(editor);
        return true;
      },
    });

    /**
     * The keyboard route to the block picker.
     *
     * The badge in the rendered note is the discoverable path; this is the one
     * that works in live preview, where a note's block id may still be the raw
     * `^id` text rather than a rendered badge.
     */
    this.addCommand({
      id: "sfc-block-cards",
      name: "显示光标所在块关联的卡片",
      editorCheckCallback: (checking, editor, view) => {
        const file = view.file;
        if (!file) return false;
        const blockId = this.blockIdAt(file, editor.getCursor().line);
        if (!blockId) return false;
        if (checking) return true;
        new BlockCardsModal(this.app, this, file, blockId).open();
        return true;
      },
    });

    this.addCommand({
      id: "sfc-open-card-lists",
      name: "打开卡列表",
      callback: async () => {
        await this.activateStudyView();
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
        if (view instanceof StudyView) view.openCardListsTab();
      },
    });

    this.addCommand({
      id: "sfc-new-card-list",
      name: "新建卡列表",
      callback: async () => {
        await this.activateStudyView();
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
        if (view instanceof StudyView) view.newCardListCommand();
      },
    });

    this.addCommand({
      id: "sfc-review-today-list",
      name: "复习今日列表",
      callback: async () => {
        await this.activateStudyView();
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
        if (view instanceof StudyView) view.reviewTodayListCommand();
      },
    });

    this.addCommand({
      id: "sfc-review-card-list",
      name: "复习一个卡列表",
      callback: async () => {
        await this.activateStudyView();
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
        if (view instanceof StudyView) view.reviewSomeCardListCommand();
      },
    });
    this.addCommand({
      id: "sfc-note-cards",
      name: "显示本篇笔记关联的卡片",
      editorCheckCallback: (checking, _editor, view) => {
        const file = view.file;
        if (!file) return false;
        if (checking) return true;
        new BlockCardsModal(this.app, this, file, null).open();
        return true;
      },
    });

    this.addCommand({
      id: "sfc-check-links",
      name: "重新检查卡片与笔记的关联",
      callback: async () => {
        const files = this.app.vault.getMarkdownFiles().map((file) => file.path);
        const result = await this.checkLinks(files);
        new Notice(
          `已检查 ${files.length} 篇笔记：${result.linked} 张链接正常 · ` +
            `${result.moved} 张来源移动过 · ${result.missing} 张来源缺失`,
          8000,
        );
      },
    });

    this.addCommand({
      id: "sfc-export-index",
      name: "导出卡片索引到笔记",
      callback: () => void this.exportIndex(),
    });

    this.addCommand({
      id: "sfc-import-index",
      name: "从笔记导入卡片索引",
      callback: () => void this.importIndex(),
    });

    this.addCommand({
      id: "sfc-undo",
      name: "撤销上一次作答",
      callback: () => {
        const result = this.store.undoLast();
        new Notice(result.undone ? "已撤销" : "没有可撤销的作答");
        this.refreshStudyViews();
      },
    });

    // The same command on the right-click menu, where the selection actually is.
    // Offered only when there is one: an entry that does nothing but explain
    // that it needs a selection is worse than its absence.
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        if (!this.store.settings.enableSelectionCommand) return;
        if (!editor.getSelection().trim()) return;
        menu.addItem((item) =>
          item
            .setTitle("从选中内容制作卡片")
            .setIcon("layers")
            .onClick(() => void this.openStudioWithSelection()),
        );
        menu.addItem((item) =>
          item
            .setTitle("挖一个空并制卡")
            .setIcon("square-dashed")
            .onClick(() => void this.openClozeStudioWithSelection()),
        );
        // The AI route, next to the manual ones: the same selection, but the
        // model decides the kind and fills the form instead of the user typing it.
        menu.addItem((item) =>
          item
            .setTitle("用 AI 制卡（识别选中内容）")
            .setIcon("sparkles")
            .onClick(() => void this.openAiStudioWithSelection(editor)),
        );
      }),
    );
  }

  /** The same pane, opened straight into the blank kind with the selection prefilled. */
  async openClozeStudioWithSelection(): Promise<void> {
    await this.activateStudyView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
    if (view instanceof StudyView) view.openClozeStudio();
  }

  /**
   * The editor menu's AI route: snapshot the selection, then open the workspace.
   *
   * The text is taken now, while the editor still holds it, and handed to the
   * view through a pending field. Re-reading the editor after the workspace has
   * focus would read whatever happens to be selected then -- the failure mode
   * "make a card from this selection" exists to avoid.
   */
  async openAiStudioWithSelection(editor?: Editor): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (editor && file) {
      const ranges = editor.listSelections();
      if (ranges.length) {
        const range = ranges[0];
        const forward =
          range.anchor.line < range.head.line ||
          (range.anchor.line === range.head.line && range.anchor.ch <= range.head.ch);
        const start = forward ? range.anchor : range.head;
        const end = forward ? range.head : range.anchor;
        const quote = editor.getRange(start, end).trim();
        if (quote) {
          this.pendingAiSelection = {
            file: file.path,
            fromLine: start.line,
            toLine: end.line,
            toCh: end.ch,
            quote,
          };
        }
      }
    }
    await this.activateAiStudio();
  }

  /**
   * Open the AI card workspace, in a tab or a popout window.
   *
   * A popout is a real OS window (`openPopoutLeaf`), which is what "separate
   * from normal card making" means for a user who wants both on screen.
   */
  /** Set once the host accepted the skill, so the layout-ready retry is a no-op. */
  private skillRegistered = false;

  /**
   * Register `flashcards.makeCards` with the host.
   *
   * A missing host is not an error: it is the standalone case, and the entry
   * points stay hidden behind `hostGate` until the host is installed. A version
   * mismatch logs and hides rather than running a skill whose shape the host
   * does not understand.
   */
  private registerHostSkill(): void {
    if (this.skillRegistered) return;
    const api = getApi<HostSkillApi>(this.app, PLUGIN_IDS.ai, API_VERSION);
    if (!api?.registerSkill) return;
    const result = api.registerSkill(flashcardsSkill(() => this.activateAiStudio()));
    if (!result.ok) {
      console.warn(`[sfc-flashcards] AI 技能未注册：${result.message ?? result.reason ?? "未知原因"}`);
      return;
    }
    this.skillRegistered = true;
    this.register(() => api.unregisterSkill?.("flashcards.makeCards"));
  }

  /**
   * Open the AI card workspace.
   *
   * The default is the floating panel. A workspace that takes a tab competes
   * with the note the cards are being made from -- you cannot read the sentence
   * you are turning into a card while the thing making the card has the tab --
   * so the panel is what the ribbon and the commands open. `tab` stays for a
   * second screen or a pane wide enough for all three columns.
   */
  async activateAiStudio(options: { mode?: "panel" | "tab"; popout?: boolean } = {}): Promise<void> {
    if ((options.mode ?? "panel") === "panel") {
      this.openAiStudioPanel();
      return;
    }
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_AI_STUDIO)[0];
    const leaf =
      existing ??
      (options.popout
        ? this.app.workspace.openPopoutLeaf({ size: { width: 1100, height: 800 } })
        : this.app.workspace.getLeaf(true));
    await leaf.setViewState({ type: VIEW_TYPE_AI_STUDIO, active: true });
    void this.app.workspace.revealLeaf(leaf);
    // A selection stored while the view was already open would otherwise sit in
    // the pending field forever: `onOpen` only runs when the view is created.
    const view = leaf.view;
    if (view instanceof AiStudioView) view.refreshFromPending();
  }

  /** One panel per plugin: a second entry point reveals it instead of stacking. */
  private openAiStudioPanel(): void {
    if (this.aiStudioPanel && !this.aiStudioPanel.isClosed) {
      this.aiStudioPanel.reveal();
      return;
    }
    const panel = new AiStudioPanel(this);
    this.aiStudioPanel = panel;
    // Registered rather than closed in `onunload`: a plugin reload leaves no
    // orphan window behind, and the panel is gone the moment the plugin is.
    this.register(() => panel.close());
  }

  /** The selection the workspace should consume on its next open. */
  consumePendingAiSelection(): { file: string; fromLine: number; toLine: number; toCh: number; quote: string } | null {
    const pending = this.pendingAiSelection;
    this.pendingAiSelection = null;
    return pending;
  }

  /** Keep a finished run for the process panel, bounded by the setting. */
  rememberAiRun(snapshot: AiRunSnapshot): void {
    const limit = Math.max(1, Math.floor(this.store.settings.aiTraceKeepRuns));
    this.aiRunHistory = [snapshot, ...this.aiRunHistory].slice(0, limit);
  }

  /** Load an AI workspace draft into the ordinary studio, where saving already lives. */
  openDraftInStudio(draft: StudioDraft): void {
    void this.activateStudyView().then(() => {
      const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
      if (view instanceof StudyView) view.openDraftInStudio(draft);
    });
  }

  /**
   * Bring the study pane up on the studio tab, with the current selection.
   *
   * Nothing is written here: the command opens the form the user will save from,
   * and the form reads the editor again when it is saved. That is what keeps
   * "make a card from this selection" from writing a marker for a card the user
   * then abandons.
   */
  async openStudioWithSelection(): Promise<void> {
    await this.activateStudyView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
    if (view instanceof StudyView) view.openStudio();
  }

  /** Take a card off the wrong-answer list, or put it back. */
  dismissCard(cardId: string, dismissed: boolean): boolean {
    return this.store.dismiss(cardId, dismissed);
  }

  /**
   * The body of the "make a card from the selection" command.
   *
   * This used to hand-build a `syncScan` entry with an id computed from the
   * selection text. That id does not match the one the scanner assigns -- the
   * scanner derives it from the *parsed line*, which includes tags and a block
   * id -- so the command produced a card registered under one id and, on the
   * next rescan, a second card under another. The line was never edited: the
   * selection already exists in the note, so all this has to do is rescan the
   * file and report where the card ended up.
   */
  private async makeCardFromSelection(editor: Editor): Promise<void> {
    const selection = editor.getSelection().trim();
    if (!selection) {
      new Notice(`请先选中一行含有「${this.store.settings.cardMarker}」的内容。`);
      return;
    }
    const marker = this.store.settings.cardMarker;
    if (selection.indexOf(marker) <= 0) {
      new Notice(`选中的内容里没有「${marker}」分隔符。`);
      return;
    }
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("当前没有打开的笔记。");
      return;
    }

    // The card's text is already in the note; scanning is what turns it into a
    // card, and the scanner is the only thing that knows the resulting id.
    await this.rescan(false, [file]);
    const added = this.store.allCards.filter((card) => card.file === file.path && card.state === "new");
    new Notice(
      added.length
        ? `已登记卡片（本篇新增 ${added.length} 张），今天就到期。`
        : `选中的内容里没有找到卡片。请确认这篇笔记在扫描范围内。`,
      5000,
    );
    this.refreshStudyViews();
  }

  /**
   * The `sfc-review` code block.
   *
   * Reads the log on every render rather than caching a summary, because the log
   * is the authority and a cached summary is one more thing that can go stale.
   */
  private registerReviewBlock(): void {
    this.registerMarkdownCodeBlockProcessor("sfc-review", (source, el) => {
      const params = parseReviewParams(source);
      const today = dayOfInstant(Date.now());
      const summary = summarizeReviews(this.store.reviews, params, today);
      el.empty();
      el.addClass("sfc-review-block");
      const head = el.createDiv({ cls: "sfc-block-head" });
      head.createSpan({ cls: "sfc-heat-title", text: params.deck ? `${params.deck}` : "学习活动" });
      head.createSpan({ cls: "sfc-muted sfc-small", text: `最近 ${summary.days} 天` });

      if (!summary.reviews) {
        el.createDiv({
          cls: "sfc-muted sfc-small",
          text: "这个时间窗内还没有复习记录。在刷题面板里答一张卡，这里就会有数据。",
        });
        return;
      }
      const stats = el.createDiv({ cls: "sfc-block-stats" });
      const add = (label: string, value: string): void => {
        const cell = stats.createDiv({ cls: "sfc-block-stat" });
        cell.createSpan({ cls: "sfc-block-stat-value", text: value });
        cell.createSpan({ cls: "sfc-block-stat-label", text: label });
      };
      add("复习次数", String(summary.reviews));
      add("新卡", String(summary.newCards));
      add("分钟", String(summary.minutes));
      add("正确率", `${Math.round(summary.accuracy * 100)}%`);
      add("活跃天数", `${summary.activeDays}/${summary.days}`);
      add("最多的一天", String(summary.bestDay));
    });
  }

  // -- the in-note badge -------------------------------------------------
  /**
   * Mark every `^block-id` in a rendered note that has cards attached.
   *
   * The badge is the only part of the plugin that lives *inside* the user's own
   * text, so it is built to be invisible when it has nothing to say:
   *
   * * the post-processor runs in reading view **and** in live preview, on notes
   *   the plugin has never scanned, in a vault where the store may still be
   *   loading. Every one of those is an ordinary state, so a miss returns
   *   silently rather than throwing into Obsidian's renderer;
   * * `NodeFilter.SHOW_TEXT` walks text nodes rather than `innerHTML`, so the
   *   note's own markup -- and any code block inside it -- is never reparsed;
   * * the index lookup is on `file\0blockId`, so a marker that belongs to
   *   another note can never light up here.
   */
  private registerBlockBadges(): void {
    this.registerMarkdownPostProcessor((el, ctx) => {
      try {
        const path = ctx.sourcePath;
        if (!path) return;
        const index = this.store.blockIndex();
        if (!index.size) return;
        const file = resolveFile(this.app, path);
        if (!file) return;

        const hits: { node: Text; blockId: string; count: number }[] = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.nodeValue ?? "";
          if (!text.includes("^")) continue;
          for (const ref of findBlockTokens(text)) {
            const cardIds = index.get(blockKey(path, ref.id));
            if (cardIds?.length) hits.push({ node: node as Text, blockId: ref.id, count: cardIds.length });
          }
        }

        for (const hit of hits) {
          // Obsidian may run a post-processor over a section it has already
          // rendered. Without this the note accumulates one badge per pass.
          const next = hit.node.nextSibling;
          if (next instanceof HTMLElement && next.hasClass("sfc-block-badge")) continue;
          const badge = createSpan({ cls: "sfc-badge sfc-block-badge", text: `🃏 ${hit.count}` });
          badge.setAttribute("aria-label", `这一段关联了 ${hit.count} 张卡片`);
          // The click must not fall through to the editor: a click on a marker
          // in live preview otherwise puts the caret in the middle of the text.
          badge.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            new BlockCardsModal(this.app, this, file, hit.blockId).open();
          };
          hit.node.after(badge);
        }
      } catch (error) {
        // A renderer plugin that throws takes the whole note down with it, and
        // the badge is decoration. Degrade to "no badge".
        console.error("[sfc-flashcards] block badge failed", error);
      }
    });
  }

  // -- the status bar entry ----------------------------------------------
  /**
   * A permanent entry point that also carries information.
   *
   * The ribbon icon is easy to miss among a dozen others and says nothing about
   * whether anything is waiting. A status bar item answers both: it is always
   * there, and it shows how many cards are due right now.
   *
   * The count comes from the same `buildQueue` call the review pane makes, and
   * deliberately **not** from a cheaper approximation: a number that disagrees
   * with what opening the pane shows is worse than no number, because it teaches
   * the user to ignore it.
   */
  private registerStatusBar(): void {
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("sfc-status");
    this.statusBarEl.onclick = () => void this.activateStudyView();
    this.register(this.store.subscribe(() => this.refreshStatusBar()));
    this.refreshStatusBar();
  }

  /** Recompute the label. Cheap enough to call on every store change. */
  refreshStatusBar(): void {
    const el = this.statusBarEl;
    if (!el) return;
    if (!this.store.settings.statusBar) {
      el.setText("");
      el.addClass("sfc-hidden");
      return;
    }
    el.removeClass("sfc-hidden");
    const now = Date.now();
    const day = dayOfInstant(now);
    const plan = buildQueue({
      cards: this.store.allCards,
      reviews: this.store.reviews,
      // No `sorter`: the label is a *count*, and ordering cannot change how many
      // cards are due. Passing the user's order here would compute a sort for
      // every card on every store change to produce the same number.
      options: { day, now, answeredToday: this.store.stillNewToday(day) },
    });
    // Clamped at zero: `total` counts what the limits still admit, and a spent
    // quota can leave it at zero while learning steps are pending. Negative
    // numbers must never reach the label.
    const due = Math.max(0, plan.counts.total);
    el.setText(dueLabel(due));
    el.setAttribute("aria-label", dueTooltip(due));
  }

  // -- vault events -----------------------------------------------------
  private registerVaultEvents(): void {
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (file.extension !== "md") return;
        this.scheduleScan(false, file);
      }),
    );
    // `create` matters for the "make a card" flow and for a card added outside
    // the app; it is treated as a change to one file.
    this.registerEvent(
      this.app.vault.on("create", (file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.scheduleScan(false, file);
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const count = this.store.markFilesOrphaned([file.path]);
        if (count) this.refreshStudyViews();
      }),
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        // Cards follow the note; their ids are derived from the block id or the
        // text, so a move does not change who they are. The stored path is
        // remapped so a later rescan and the "open note" action still resolve.
        const moved = this.store.remapFile(oldPath, file.path);
        if (moved) invalidate(oldPath);
        invalidate(file.path);
        this.scheduleScan(false, file);
      }),
    );
  }

  /** Coalesce a burst of edits into one scan. */
  private scheduleScan(full: boolean, file?: TFile): void {
    this.pendingFull = this.pendingFull || full;
    if (file && file.extension === "md") this.pendingFiles.add(file);
    if (this.scanTimer != null) window.clearTimeout(this.scanTimer);
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      const files = [...this.pendingFiles];
      const isFull = this.pendingFull;
      this.pendingFiles.clear();
      this.pendingFull = false;
      void this.runScan(() => isFull, files);
    }, SCAN_DEBOUNCE_MS);
  }

  private pendingFiles = new Set<TFile>();

  /**
   * Rescan, either fully or for a set of files.
   *
   * Returns a report so callers can tell the user something concrete. A full
   * scan is the only one allowed to orphan cards, because it is the only one
   * that has actually looked at the whole vault.
   */
  async rescan(full: boolean, files: TFile[] = []): Promise<ScanReport> {
    if (full) {
      const md = this.app.vault.getMarkdownFiles();
      return this.runScan(() => true, md);
    }
    return this.runScan(() => false, files);
  }

  /**
   * Scan the vault, or the given subset of it.
   *
   * Serialisation and the awaitability of a queued call are handled by
   * `ScanQueue` (which is unit tested); this method owns only what the scan
   * reads and what it folds in when it has to wait.
   */
  private async runScan(full: () => boolean, files: TFile[]): Promise<ScanReport> {
    // What this call wants to scan. Held in fields because a queued call has to
    // merge its own inputs into the run it is waiting behind -- a file that
    // changed, or an upgrade to a full scan, must not be dropped.
    this.scanRequestFiles = files.filter((file) => file && file.extension === "md");
    this.scanRequestFull = full();
    this.scanRequestIsFull = this.scanRequestFull;

    return this.scans.run();
  }

  /** The work `ScanQueue` serialises. Reads the request fields at run time. */
  private async performScan(): Promise<ScanReport> {
    const settings = this.store.settings;
    const files = this.scanRequestFiles;
    const isFull = this.scanRequestFull;
    const entries = [];
    let scanned = 0;

    /**
     * `legacySyntax` off means the text is no longer read as card source, and
     * that is deliberately *not* the same as "scan and find nothing".
     *
     * A scan that ran and found nothing would orphan every legacy card in the
     * store -- turning a display preference into data loss. So the legacy reader
     * is skipped and `syncScan` is not called at all; the cards already there
     * stay exactly as they were. They carry no links, so the link check below
     * skips them too and they are never marked as a missing source.
     */
    if (settings.legacySyntax) {
      for (const file of files) {
        let text: string;
        try {
          text = await this.app.vault.cachedRead(file);
        } catch {
          // A file that cannot be read right now (sync in progress, permission
          // glitch) must look like "unchanged", not like "deleted".
          continue;
        }
        scanned += 1;
        if (!looksLikeCardSource(text, settings.noteTags, settings.cardMarker)) continue;
        entries.push(...scanFile({ path: file.path, text } as VaultFile, settings));
      }
    }

    // Pass the files actually read, so a partial scan prunes only its own cards.
    // Without this, rescanning one note marks every other note's cards as
    // missing.
    const result = settings.legacySyntax
      ? this.store.syncScan(entries, {
          now: dayOfInstant(Date.now()),
          fullSync: isFull,
          files: files.map((file) => file.path),
        })
      : { added: 0, updated: 0, orphaned: 0, restored: 0 };
    if (!settings.legacySyntax) scanned = files.length;

    // Re-anchor whatever is already linked to these notes. A marker-based card
    // does not need the parser to survive an edit, but it does need to notice
    // that its passage moved or that the note is gone -- and that is a property
    // of the note, not of the syntax setting.
    await this.checkLinks(files.map((file) => file.path));

    this.refreshStudyViews();
    return {
      files: scanned,
      added: result.added,
      updated: result.updated,
      orphaned: result.orphaned,
    };
  }

  /** Cancel a queued debounced scan; the caller is doing the work directly. */
  private descheduleScan(): void {
    if (this.scanTimer != null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
  }

  // -- answering --------------------------------------------------------

  /**
   * Grade a card and persist the result.
   *
   * The card is re-read from the store and the outcome is computed from that
   * stored state, never from anything the view is holding. A stale pane -- one
   * open while another window answered the same card -- therefore cannot write
   * a memory state derived from data that has already been superseded.
   *
   * `meta` carries what only the answering interface knows: whether the question
   * type graded the answer or the person did, what was typed or picked, and
   * whether the person disagreed with the automatic verdict. All three are
   * recorded because none of them can be reconstructed later, and the override
   * rate is the only evidence that a grading rule is too strict.
   *
   * A sprint answer with `wrongSprintWrites` off is written to the log **without
   * touching the schedule**, so the drill is visible in the history while the
   * intervals stay the product of scheduled reviews alone. That path returns
   * `null`, because there is no new interval to report.
   */
  answerCard(
    cardId: string,
    rating: Rating,
    durationMs: number,
    meta: {
      judgedBy?: "auto" | "self";
      response?: string;
      override?: boolean;
      sprint?: boolean;
      listId?: string;
      practice?: boolean;
    } = {},
  ): ReviewOutcome | null {
    const card = this.store.card(cardId);
    if (!card) return null;
    const now = new Date();
    const logOnly =
      (meta.sprint === true && !this.store.settings.wrongSprintWrites) || meta.practice === true;
    const scheduler = this.schedulerFor();
    const outcome = logOnly
      ? null
      : scheduler.grade(
          {
            state: card.state,
            due: card.due,
            learningStep: card.learningStep,
            stability: card.stability,
            difficulty: card.difficulty,
            reps: card.reps,
            lapses: card.lapses,
            intervalDays: card.intervalDays,
            lastReview: card.lastReview,
          },
          rating,
          now,
        );

    this.store.applyReview({
      card,
      entry: {
        deck: card.deck,
        rating,
        // Without an outcome the entry describes the card as it stands: the
        // answer happened, the memory state did not move.
        stateBefore: outcome?.stateBefore ?? card.state,
        stateAfter: outcome?.stateAfter ?? card.state,
        intervalDays: outcome?.intervalDays ?? card.intervalDays,
        scheduledDays: outcome?.scheduledDays ?? 0,
        elapsedDays: outcome?.elapsedDays ?? 0,
        durationMs: Math.max(0, Math.round(durationMs)),
        reviewedAt: now.toISOString(),
        day: dayOfInstant(now.getTime()),
        stability: outcome?.stability ?? card.stability,
        difficulty: outcome?.difficulty ?? card.difficulty,
        ...(meta.judgedBy ? { judgedBy: meta.judgedBy } : {}),
        ...(meta.response ? { response: meta.response } : {}),
        ...(meta.override ? { override: true } : {}),
        ...(meta.sprint ? { sprint: true } : {}),
        ...(meta.listId ? { listId: meta.listId } : {}),
        ...(meta.practice ? { practice: true } : {}),
      },
      next: outcome
        ? {
            state: outcome.stateAfter,
            due: outcome.due,
            learningStep: outcome.learningStep,
            stability: outcome.stability,
            difficulty: outcome.difficulty,
            intervalDays: outcome.intervalDays,
          }
        : null,
    });
    return outcome;
  }

  /**
   * A scheduler for one deck.
   *
   * Retention is per deck because a deck of vocabulary and a deck of formulas
   * do not deserve the same target; everything else comes from the plugin
   * settings so there is one place to change the learning ladder.
   */
  schedulerFor(): Scheduler {
    const settings = this.store.settings;
    return new Scheduler({
      desiredRetention: settings.desiredRetention,
      learningSteps: settings.learningSteps,
      relearningSteps: settings.relearningSteps,
      maximumIntervalDays: settings.maximumIntervalDays,
    });
  }

  /** The card's current two sides, read from its note. Null when unavailable. */
  async cardSides(id: string): Promise<{ front: string; back: string } | null> {
    const card = this.store.card(id);
    if (!card) return null;
    const settings = this.store.settings;
    return getSides(this.app, card, settings.cardMarker, settings.clozeEnabled);
  }

  /**
   * What a card should show as its question, resolved from the note.
   *
   * The v0.2 counterpart of `cardSides`, and the place where "a card is not a
   * copy of the passage" becomes real:
   *
   * * `live` reads the linked block **as it reads right now**, so editing the
   *   note changes the card without a re-scan and without a second writer;
   * * `inline` shows only what was typed;
   * * `mixed` puts the passage above the written question, which is what a
   *   reading-comprehension card is.
   *
   * Returns null only when the card is gone from the store.
   */
  async cardPrompt(id: string): Promise<{ prompt: string; body: string; live: string | null } | null> {
    const card = this.store.card(id);
    if (!card) return null;
    const content = card.content;
    const body = content?.body ?? "";
    if (!content || content.promptSource === "inline") {
      return { prompt: content?.promptInline ?? card.preview ?? "", body, live: null };
    }
    const live = await this.liveText(card);
    if (content.promptSource === "live") {
      return { prompt: live ?? content.promptInline ?? card.preview ?? "", body, live };
    }
    const written = content.promptInline ?? "";
    return { prompt: [live, written].filter(Boolean).join("\n\n"), body, live };
  }

  /**
   * The linked passage as it reads now, or null when it cannot be found.
   *
   * Deliberately does not fall back to the stored quote: the caller has to be
   * able to tell "this is the material" from "this is what it used to say", and
   * a silent fallback is how a card ends up quietly showing stale text.
   */
  async liveText(card: Card): Promise<string | null> {
    const link = (card.links ?? []).find((entry) => entry.role === "primary") ?? card.links?.[0];
    if (!link) return null;
    const file = resolveFile(this.app, link.file);
    if (!file) return null;
    let text: string;
    try {
      text = await this.app.vault.cachedRead(file);
    } catch {
      return null;
    }
    const block = blockTextAt(text, link.blockId);
    return block ? block.text : null;
  }

  /**
   * Check every card's links against the vault, and record what changed.
   *
   * Run over the cards of the files a scan actually read rather than over the
   * whole collection: a card whose note was not looked at has an *unknown* link
   * state, and marking it missing would be the same class of bug as orphaning
   * the whole collection on a single-file rescan.
   */
  async checkLinks(files: string[]): Promise<{ linked: number; moved: number; missing: number }> {
    const wanted = new Set(files);
    const byFile = new Map<string, Card[]>();
    for (const card of this.store.allCards) {
      for (const link of card.links ?? []) {
        if (!wanted.has(link.file)) continue;
        const list = byFile.get(link.file);
        if (list) list.push(card);
        else byFile.set(link.file, [card]);
        break;
      }
    }

    const results: Parameters<FlashcardStore["markLinks"]>[0] = [];
    const counts = { linked: 0, moved: 0, missing: 0 };
    for (const [path, cards] of byFile) {
      const file = resolveFile(this.app, path);
      if (!file) {
        for (const card of cards) {
          results.push({ cardId: card.id, state: "missing" });
          counts.missing += 1;
        }
        continue;
      }
      let text: string;
      try {
        text = await this.app.vault.cachedRead(file);
      } catch {
        continue; // unreadable is unknown, not gone
      }
      for (const card of cards) {
        const checks = resolveLinks(text, card.links ?? [], { window: RELOCATE_WINDOW });
        const primary = checks.find((check) => check.link.role === "primary") ?? checks[0];
        if (!primary) continue;
        counts[primary.state] += 1;
        results.push({
          cardId: card.id,
          state: primary.state,
          movedTo: primary.movedTo,
          file: primary.link.file,
          quote: primary.text ?? primary.link.quote,
          contentHash: primary.text ? contentHash(primary.text) : primary.link.contentHash,
          line: primary.line ?? undefined,
        });
      }
    }
    this.store.markLinks(results);
    return counts;
  }

  /**
   * Re-check the links in one note, immediately.
   *
   * `checkLinks` is file-based, so after a link edit waiting for the next scan
   * would leave `linkState` stale -- and the library's "source is gone" filter
   * would be lying in the meantime.
   */
  async recheckLinksFor(filePath: string): Promise<void> {
    await this.checkLinks([filePath]);
  }

  /**
   * Point an existing card at a note selection, writing a fresh marker.
   *
   * The card keeps its id and its schedule; only `file` / `block` / `links`
   * change. A marker is written first, so a failure after that leaves a marker
   * with no card -- a passage the user can make a card from again -- rather than
   * a card pointing at nothing.
   */
  async attachCardToSelection(
    cardId: string,
    selection: { file: TFile; fromLine: number; toLine: number; toCh: number; quote: string },
  ): Promise<boolean> {
    const card = this.store.card(cardId);
    if (!card) return false;
    const before = await this.app.vault.read(selection.file);
    const inserted = insertMarker({
      text: before,
      toLine: selection.toLine,
      fromLine: selection.fromLine,
      prefix: DEFAULT_MARKER_PREFIX,
    });
    if (!inserted.ok) {
      new Notice(refusalMessage(inserted.reason), 8000);
      return false;
    }
    if (inserted.text !== before) await this.app.vault.modify(selection.file, inserted.text);
    const lines = inserted.text.split(/\r?\n/);
    const anchorLine = selection.toLine + 1;
    const quote =
      selection.quote.trim() ||
      (lines[anchorLine - 1] ?? "").replace(/[ \t]*\^[A-Za-z0-9_\u4e00-\u9fff-]+\s*$/, "").trim();
    const link = makeLink({ file: selection.file.path, blockId: inserted.blockId, blockText: quote });
    link.line = anchorLine;
    const updated = this.store.setCardLinks(cardId, [link], dayOfInstant(Date.now()));
    if (!updated) return false;
    this.store.flush();
    await this.recheckLinksFor(selection.file.path);
    return true;
  }

  /** Every marker in this note that has cards, for the badge and the picker. */
  async blocksWithCards(file: TFile): Promise<{ blockId: string; cardIds: string[] }[]> {
    let text: string;
    try {
      text = await this.app.vault.cachedRead(file);
    } catch {
      return [];
    }
    const index = this.store.blockIndex();
    const out: { blockId: string; cardIds: string[] }[] = [];
    for (const token of findBlockTokens(text)) {
      const cardIds = index.get(blockKey(file.path, token.id));
      if (cardIds?.length) out.push({ blockId: token.id, cardIds });
    }
    return out;
  }

  /** The block a cursor sits in, so a command can act on "the card here". */
  blockIdAt(file: TFile, line: number): string | null {
    const cards = this.store.allCards.filter((card) => card.file === file.path);
    for (const card of cards) {
      for (const link of card.links ?? []) {
        if (link.file !== file.path) continue;
        if (link.line !== undefined && Math.abs(link.line - line) <= 2) return link.blockId;
      }
    }
    return null;
  }

  /**
   * Write the card index into a note, so it can travel with the vault.
   *
   * The one thing the plugin folder cannot do. `.obsidian/` is excluded from
   * Obsidian Sync and ignored by every sane `.gitignore`, so an index that lives
   * only there is lost the moment the user opens a second machine -- and with it
   * every interval they earned.
   */
  async exportIndex(): Promise<void> {
    const path = this.store.settings.indexPath.trim() || DEFAULT_INDEX_PATH;
    try {
      this.store.flush();
      const cards = Object.fromEntries(this.store.allCards.map((card) => [card.id, card]));
      const file = await writeIndexNote(this.app, path, cards);
      new Notice(
        `已导出 ${this.store.allCards.length} 张卡片到 ${file.path}。` +
          `这张笔记会随 vault 一起同步。`,
        10000,
      );
      await this.app.workspace.getLeaf(false).openFile(file);
    } catch (error) {
      new Notice(`导出失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    }
  }

  /**
   * Read an index back, and say what it would change before changing anything.
   *
   * A confirmation rather than an automatic merge because the decision is the
   * user's: an export from last week must not quietly overwrite this week's
   * answers, and an export from another machine carries cards this one has never
   * seen. The dialog states the three numbers the choice depends on.
   */
  async importIndex(): Promise<void> {
    const path = this.store.settings.indexPath.trim() || DEFAULT_INDEX_PATH;
    const existing = resolveFile(this.app, path);
    if (!existing) {
      new Notice(`找不到索引笔记 ${path}。先在设置里填对路径，或先执行一次导出。`, 10000);
      return;
    }
    try {
      const existingCards: Record<string, Card> = {};
      for (const card of this.store.allCards) existingCards[card.id] = card;
      const { incoming, added, newer, kept } = await readIndexNote(this.app, path, existingCards);
      if (!added.length && !newer.length) {
        new Notice(`索引里没有比本地更新的卡片（${kept.length} 张本地更新或相同）。`, 8000);
        return;
      }
      const proceed = await confirmAction(this.app, {
        title: `从 ${path} 导入？`,
        message:
          `${added.length} 张本地没有的卡片，${newer.length} 张比本地新。\n` +
          `${kept.length} 张本地更新，会保留。\n\n导入不会删除任何卡片。`,
        cta: "导入",
      });
      if (!proceed) return;
      const merged: Card[] = [];
      for (const id of [...added, ...newer]) {
        const card = incoming[id];
        if (card) merged.push({ ...card, id });
      }
      const written = this.store.replaceCards(merged);
      this.store.flush();
      this.refreshStudyViews();
      new Notice(`已导入 ${written} 张卡片（新增 ${added.length}，更新 ${newer.length}）。`, 10000);
    } catch (error) {
      new Notice(`导入失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    }
  }

  /**
   * Create a card from the studio, writing the marker and the index entry.
   *
   * Order matters and is chosen for its failure mode: everything that can be
   * rejected is rejected *before* the note is touched, so a validation error
   * cannot leave a stray marker behind. If the store write then fails, the
   * marker is already in the note -- which is the harmless direction, because a
   * marker with no card is a passage the user can make a card from again, while
   * a card with no marker is one they cannot find.
   */
  async createFromDraft(options: {
    draft: StudioDraft;
    file: TFile | null;
    selection?: { fromLine: number; toLine: number; toCh: number; quote: string };
  }): Promise<{ ids: string[]; blockId: string | null }> {
    const { draft } = options;
    const problems = validateDraft(draft);
    if (problems.length) throw new Error(problems.map((problem) => problem.message).join("\n"));

    const contents = draft.kind === "blank" ? blankCards(draft) : [draftToContent(draft)];
    const now = dayOfInstant(Date.now());
    const deck = normalizeDeckName(draft.deck || null);

    // No note: the card is self-contained, so it needs an id that does not come
    // from a marker.
    if (!options.file || !options.selection) {
      const ids: string[] = [];
      for (const content of contents) {
        const id = `x:${randomId("c-")}`;
        this.store.addCard({
          id,
          deck,
          tags: draft.tags,
          content,
          links: [],
          preview: previewOf(draft),
          now,
        });
        ids.push(id);
      }
      this.refreshStudyViews();
      return { ids, blockId: null };
    }

    const file = options.file;
    const before = await this.app.vault.read(file);
    const inserted = insertMarker({
      text: before,
      toLine: options.selection.toLine,
      fromLine: options.selection.fromLine,
      // Through the default prefix rather than a setting: the point of the
      // marker is a short, unique, human-readable handle, and an id the user
      // wants different is one they type by hand.
      prefix: DEFAULT_MARKER_PREFIX,
    });
    if (!inserted.ok) throw new Error(refusalMessage(inserted.reason));

    if (inserted.text !== before) await this.app.vault.modify(file, inserted.text);
    const lines = inserted.text.split(/\r?\n/);
    const anchorLine = options.selection.toLine + 1;
    const blockId = inserted.blockId;
    const quote =
      options.selection.quote.trim() ||
      (lines[anchorLine - 1] ?? "").replace(/[ \t]*\^[A-Za-z0-9_\u4e00-\u9fff-]+\s*$/, "").trim();
    const link = makeLink({ file: file.path, blockId, blockText: quote });
    link.line = anchorLine;

    const ids: string[] = [];
    for (const content of contents) {
      // One marker, several cards: the id carries the block and a suffix, so a
      // second card from the same passage is a different card with its own
      // schedule while still sharing the handle.
      const id = cardId(file.path, "", ids.length ? `${blockId}#${ids.length}` : blockId);
      this.store.addCard({
        id,
        deck,
        tags: draft.tags,
        content,
        links: [{ ...link }],
        preview: previewOf(draft),
        now,
        file: file.path,
      });
      ids.push(id);
    }
    this.store.flush();
    this.refreshStudyViews();
    return { ids, blockId };
  }

  /** Counts for the queue of one deck, for the API and the deck list. */
  deckCounts(deck: string, day: string) {
    const plan = buildQueue({
      cards: this.store.allCards.filter((card) => card.deck === deck),
      reviews: this.store.reviews,
      // No `sorter`, deliberately: a caller asking for counts is asking how many
      // cards are due, and ordering cannot change that. (The live `sorter` is
      // private to the view -- it carries a session override that exists only
      // while the pane is open.)
      // Same narrow exclusion the study pane uses, so the count a caller sees
      // and the queue it would actually get cannot disagree.
      options: { day, now: Date.now(), answeredToday: this.store.stillNewToday(day) },
    });
    return plan.counts;
  }

  /** Create a card from another plugin, appending it to a dedicated note. */
  async createCard(input: NewCardInput): Promise<{ id: string }> {
    const marker = this.store.settings.cardMarker;
    const block = randomId("s-");
    const front = input.front.trim();
    const back = input.back.trim();
    if (!front || !back) {
      throw new Error("卡片需要同时有题干和答案。");
    }

    const tagText = (input.tags ?? [])
      .map((tag) => `#${tag.replace(/^#/, "")}`)
      .filter((tag) => tag.length > 1)
      .join(" ");
    const line = `${front} ${marker} ${back} ^${block}${tagText ? ` ${tagText}` : ""}`;
    const written = {
      line,
      front,
      back,
      deck: normalizeDeckName(input.deck ?? null),
      tags: (input.tags ?? []).map((tag) => tag.replace(/^#/, "")).filter(Boolean),
    };

    // Write next to the material the card came from when a source note is given:
    // that is where the user will look for it, and it keeps related cards
    // together.
    if (input.sourceNote?.path) {
      const file = resolveFile(this.app, input.sourceNote.path);
      if (file) {
        await this.app.vault.append(file, `\n\n${line}\n`);
        return { id: await this.idOfWrittenCard(file, block, written) };
      }
    }

    const path = this.store.settings.inboxPath.trim() || DEFAULT_INBOX_PATH;
    const existing = this.app.vault.getAbstractFileByPath(path);
    const note = existing instanceof TFile ? existing : null;

    if (note) {
      await this.app.vault.append(note, `\n${line}\n`);
    } else {
      const deck = written.deck;
      const header =
        `---\ntags:\n  - flashcards\n---\n\n` +
        `${deck && deck !== "Default" ? `deck: ${deck}\n\n` : ""}` +
        `# 收件箱\n\n命令创建的卡片会落在这里。把某一行移进它所属的笔记，` +
        `它的复习进度会跟着保留。\n`;
      await this.app.vault.create(path, `${header}\n${line}\n`);
    }

    const target = resolveFile(this.app, path);
    if (!target) {
      // The note was not created or was not readable. Reporting a fabricated id
      // would be worse than an error: the caller would hold a reference to a card
      // that does not exist.
      throw new Error(`卡片没能写入 ${path}。`);
    }
    return { id: await this.idOfWrittenCard(target, block, written) };
  }

  /**
   * The id of a card that was just appended.
   *
   * Three earlier versions of this each built the id by hand from the request --
   * `front`, or the context string, or the preview -- and each was wrong in a
   * different way, because the id the *scanner* assigns comes from the parsed
   * line, not from the caller's inputs. (One of them used the context string as
   * the question and so returned an id that matched nothing.)
   *
   * The block id is unique and is part of the card's own id, so re-reading and
   * matching on it is exact -- and it has the side benefit of proving the card
   * really is in the collection, rather than assuming the append took.
   *
   * With `legacySyntax` off the scan no longer turns text into cards at all, so
   * the line just written would never be picked up. Rather than hand the caller
   * an error for a card that *was* written, it is registered here with the id the
   * parser would have assigned -- which is also what keeps turning the setting
   * back on from producing a second card for the same line.
   */
  private async idOfWrittenCard(
    file: TFile,
    block: string,
    written: { line: string; front: string; back: string; deck: string; tags: string[] },
  ): Promise<string> {
    // The scan is what creates the card's state; without it the id would refer to
    // nothing until the next vault edit happened to trigger one.
    await this.rescan(false, [file]);
    for (const card of this.store.allCards) {
      if (card.file === file.path && card.block === block) return card.id;
    }
    // No block match: the parser did not attach one (a marker inside a code span,
    // a wrapped line). Fall back to the preview, which is what the scanner shows.
    const needle = written.back.slice(0, 40);
    for (const card of this.store.allCards) {
      if (card.file === file.path && (card.preview ?? "").includes(needle)) return card.id;
    }
    if (!this.store.settings.legacySyntax) {
      const id = this.parseSingleCard(file.path, written.line, block) ?? `x:${randomId("c-")}`;
      const already = this.store.card(id);
      if (already) return already.id;
      this.store.addCard({
        id,
        deck: written.deck,
        tags: written.tags,
        content: {
          kind: "recall",
          promptSource: "inline",
          promptInline: written.front,
          answer: written.back,
        },
        links: [makeLink({ file: file.path, blockId: block, blockText: written.line })],
        preview: written.back,
        now: dayOfInstant(Date.now()),
        file: file.path,
      });
      return id;
    }
    throw new Error(
      `卡片已写入 ${file.path}，但扫描器没有在它里面找到这张卡。` +
        `请确认这篇笔记在扫描范围内。`,
    );
  }
  /** The id the scanner would assign to a single card. Used by cardIdFor. */
  parseSingleCard(path: string, text: string, blockId: string | null): string | null {
    const parsed = parseCards(text, {
      path,
      marker: this.store.settings.cardMarker,
      cloze: this.store.settings.clozeEnabled,
    });
    if (!parsed.length) {
      const marker = this.store.settings.cardMarker;
      if (!text.includes(marker)) return null;
      return cardId(path, text, blockId);
    }
    return parsed[0].id;
  }

  // -- plumbing ---------------------------------------------------------
  async activateStudyView(): Promise<void> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = null;
    for (const existing of workspace.getLeavesOfType(VIEW_TYPE_STUDY)) {
      leaf = existing;
      break;
    }
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf?.setViewState({ type: VIEW_TYPE_STUDY, active: true });
    }
    if (leaf) void workspace.revealLeaf(leaf);
  }

  /** Jump the open study pane straight onto one card. */
  studyCardNow(cardId: string): void {
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
    if (view instanceof StudyView) view.showCard(cardId);
  }

  /** Open the studio on an existing card, from anywhere that lists cards. */
  async editCard(cardId: string): Promise<void> {
    await this.activateStudyView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0]?.view;
    if (view instanceof StudyView) view.openCardForEdit(cardId);
  }

  /** Drop cached note text for a path that changed underneath us. */
  forgetCachedText(path: string): void {
    invalidate(path);
  }

  private refreshStudyViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)) {
      const view = leaf.view;
      if (view instanceof StudyView) view.refresh();
    }
  }

  async openSource(path: string): Promise<void> {
    const file = resolveFile(this.app, path);
    if (!file) {
      new Notice(`${path} 已经不在库里了。`);
      return;
    }
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  streakLabel(): string {
    const today = dayOfInstant(Date.now());
    const active = new Set<string>();
    for (const entry of this.store.reviews) {
      if (!entry.undone) active.add(entry.day);
    }
    const info = streakFrom([...active], today);
    if (!info.current && !info.longest) return "还没有连续记录";
    return `连续 ${info.current} 天 · 最长 ${info.longest} 天`;
  }

  openSettings(): void {
    const setting = (
      this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }
    ).setting;
    setting?.open();
    setting?.openTabById(this.manifest.id);
  }

  /**
   * A plain-text status report.
   *
   * Reads the store directly rather than any cached summary, so the numbers are
   * about the state right now -- a scan may have finished a moment ago, and a
   * count captured at load would be misleading in exactly the situation someone
   * runs this command to investigate.
   */
  diagnostics(): string {
    const store = this.store;
    const settings = store.settings;
    const cards = store.allCards;
    const orphaned = cards.filter((card) => card.orphaned);
    const suspended = cards.filter((card) => card.suspended);
    const lines: string[] = [];
    lines.push(`sfc-flashcards v${this.manifest.version}`);
    lines.push(`状态文件：${store.dataPath}`);
    lines.push(`复习日志：${store.reviewsPath}`);
    lines.push(
      `${cards.length} 张卡片（${orphaned.length} 张来源笔记已失效，${suspended.length} 张已暂停） · ` +
        `已记录 ${store.reviewCount()} 次复习`,
    );
    if (store.report.corruptBackup) {
      lines.push(`此前的数据已保留在：${store.report.corruptBackup}`);
    }
    lines.push("");
    lines.push(`扫描目录：${settings.folders.length ? settings.folders.join("、") : "（全库）"}`);
    lines.push(`答案分隔符：「${settings.cardMarker}」 · 完形填空 ${settings.clozeEnabled ? "开" : "关"}`);
    lines.push(`每日上限：新卡 ${settings.newPerDay} · 复习 ${settings.reviewsPerDay}`);
    lines.push(`牌组过滤：${settings.deckFilter.trim() || "（全部牌组）"}`);
    lines.push(`收件箱笔记：${settings.inboxPath.trim() || "（默认）"}`);
    lines.push("");
    const decks = new Set(cards.map((card) => card.deck));
    lines.push(`在用牌组：${decks.size ? [...decks].sort().join("、") : "（暂无）"}`);
    if (!cards.length) {
      lines.push("");
      lines.push(
        "没有找到任何卡片。在笔记里写一行 `问题 :: 答案`，然后运行" +
          "「重新扫描全库卡片」。",
      );
    }
    return lines.join("\n");
  }

  notify(message: string, timeout = 4000): void {
    if (message) new Notice(message, timeout);
  }
}
