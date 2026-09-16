/**
 * The AI card-making workspace, as a pane that can be mounted anywhere.
 *
 * One implementation, three hosts: the floating panel the ribbon opens
 * (iStudioPanel.ts), the tab and popout shells (iStudioView.ts), and
 * nothing else. The layout below is handed a container and fills it; it does
 * not know or care which host it is in.
 *
 * The old flow lived inside the ordinary studio tab: an image drop zone, a
 * button, a list. That made two things impossible to see -- what was sent, and
 * what the model actually did -- and it made "AI card making" and "hand-made
 * cards" look like one feature. This view is the split:
 *
 * * left: where the material comes from (typed text, the current note, a
 *   selection, a folder or the whole vault, or pictures);
 * * middle: the run button, the recognition banner, the candidates, and a draft
 *   editor so the whole job finishes here;
 * * right: the run trace -- every file read, every prompt, the request, the raw
 *   reply, the parse, the validation, the write.
 *
 * The save path is **not** new: `plugin.createFromDraft` is the same call the
 * ordinary studio uses, so a card made here is a card made anywhere.
 */
import { MarkdownView, Notice, TFile, TFolder, type App } from "obsidian";
import type { AiImageData as AiImage, AiImageType } from "../sdk/src/ai/aiChat";
import {
  buildContextBundle,
  contextBudgetFromSettings,
  contextSummaryLine,
  type AiContextItem,
  type ContextBuildResult,
  type ContextFile,
} from "../sdk/src/aiContext";
import {
  statusLabel,
  traceToText,
  type AiRunSnapshot,
  type AiRunTrace,
} from "../sdk/src/aiTrace";
import {
  buildAnalyzePrompts,
  materialSummaryLine,
  parseAnalyzeReply,
  type AiAnalyzeResult,
  type AiCardCandidate,
} from "./aiCards";
import {
  answerReady,
  applyFieldValue,
  buildExplanationPrompts,
  parseFieldReply,
} from "./aiFields";
import { aiBackendFor, hostGate, openHostEntry } from "./aiBridge";
import { imageFilesOf, insertPickedFiles, pickFiles } from "./capture";
import { deckNames } from "./vault";
import { resolveMediaTarget } from "./media";
import { ALL_KINDS, KIND_LABEL, emptyDraft, validateDraft, type StudioDraft } from "./studio";
import type { QuestionKind } from "../sdk/src/types";
import { createDomainRun } from "./aiRun";
import type SfcFlashcards from "./main";

/** Shown in the header so "am I running the new workspace" is answerable. */
export const AI_STUDIO_BUILD = "workspace-1";

type SourceId = "text" | "note" | "selection" | "folder" | "image";

interface SelectionRef {
  file: TFile;
  fromLine: number;
  toLine: number;
  toCh: number;
  quote: string;
}

const SOURCE_LABEL: Record<SourceId, string> = {
  text: "文本",
  note: "当前笔记",
  selection: "选区",
  folder: "笔记库",
  image: "图片",
};

export class AiStudioPane {
  private source: SourceId = "text";
  private text = "";
  private notes: ContextFile[] = [];
  private folders: { path: string; recursive: boolean; files: ContextFile[] }[] = [];
  private selection: SelectionRef | null = null;
  private images: { path: string; label: string }[] = [];
  private busy = false;
  private explanationBusy = false;
  private error = "";
  private result: AiAnalyzeResult | null = null;
  private dropped = new Set<number>();
  private draft: StudioDraft | null = null;
  private draftErrors: string[] = [];
  private trace: AiRunTrace | null = null;
  private lastSnapshot: AiRunSnapshot | null = null;
  private noteFilter = "";
  private showContext = false;

  /** `plugin.app` under the name every renderer below already uses. */
  private readonly app: App;

  constructor(private readonly plugin: SfcFlashcards, private readonly host: HTMLElement) {
    this.app = plugin.app;
  }

  /** Mount into `host`: take any selection handed over while already open. */
  open(): void {
    this.consumePending();
    this.render();
  }

  /** Pick up a selection stored after this view was already open. */
  refreshFromPending(): void {
    this.consumePending();
    this.render();
  }

  /** A selection handed over by the editor menu, if any. */
  private consumePending(): void {
    const pending = this.plugin.consumePendingAiSelection();
    if (!pending) return;
    const file = this.app.vault.getAbstractFileByPath(pending.file);
    if (file instanceof TFile) {
      this.selection = {
        file,
        fromLine: pending.fromLine,
        toLine: pending.toLine,
        toCh: pending.toCh,
        quote: pending.quote,
      };
      this.source = "selection";
    }
  }

  // -- rendering -----------------------------------------------------------

  private render(): void {
    const root = this.host;
    root.empty();
    root.addClass("sfc-aiw");
    this.renderHeader(root);
    const columns = root.createDiv({ cls: "sfc-aiw-columns" });
    const left = columns.createDiv({ cls: "sfc-aiw-left" });
    const middle = columns.createDiv({ cls: "sfc-aiw-middle" });
    const right = columns.createDiv({ cls: "sfc-aiw-right" });
    this.renderSource(left);
    this.renderContext(left);
    this.renderRun(middle);
    this.renderDraft(middle);
    this.renderTrace(right);
  }

  private renderHeader(root: HTMLElement): void {
    const head = root.createDiv({ cls: "sfc-aiw-head" });
    const title = head.createDiv({ cls: "sfc-aiw-title" });
    title.createEl("h3", { text: "AI 制卡工作台" });
    title.createDiv({
      cls: "sfc-muted sfc-small",
      text: `插件 ${this.plugin.manifest.version}  ${AI_STUDIO_BUILD}  与普通制卡页分开，保存前不写笔记`,
    });
    const actions = head.createDiv({ cls: "sfc-actions" });
    const studio = actions.createEl("button", { cls: "sfc-btn", text: "在普通制卡页编辑", attr: { type: "button" } });
    studio.disabled = !this.draft;
    studio.onclick = () => {
      if (this.draft) this.plugin.openDraftInStudio(this.draft);
    };
    const settings = actions.createEl("button", { cls: "sfc-btn", text: "AI 设置", attr: { type: "button" } });
    settings.onclick = () => this.openSettings();
    if (this.lastSnapshot) {
      const snapshots = this.plugin.aiRunHistory;
      const select = actions.createEl("select", { cls: "dropdown" });
      select.createEl("option", { value: "", text: "本次运行" });
      snapshots.forEach((snapshot, index) => {
        select.createEl("option", {
          value: String(index),
          text: `${statusLabel(snapshot.status)}  ${new Date(snapshot.startedAt).toLocaleTimeString()}  ${snapshot.summary || snapshot.id}`,
        });
      });
      select.onchange = () => {
        this.lastSnapshot = select.value ? snapshots[Number(select.value)] ?? null : null;
        this.render();
      };
    }
  }

  /** Open the host's AI entry, which is where the provider and key now live. */
  private openSettings(): void {
    openHostEntry(this.app);
  }

  private renderSource(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "1. 素材来源" });
    const tabs = root.createDiv({ cls: "sfc-actions sfc-seg" });
    for (const id of ["text", "note", "selection", "folder", "image"] as SourceId[]) {
      const active = this.source === id;
      const button = tabs.createEl("button", {
        cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
        text: SOURCE_LABEL[id],
        attr: { type: "button", "aria-pressed": String(active) },
      });
      button.onclick = () => {
        this.source = id;
        this.render();
      };
    }

    if (this.source === "text") {
      const area = root.createEl("textarea", { cls: "sfc-ai-text" });
      area.value = this.text;
      area.rows = 6;
      area.placeholder = "粘贴或输入要制卡的内容；可以在下面继续叠加当前笔记、选区或整批笔记。";
      area.oninput = () => {
        this.text = area.value;
      };
      return;
    }
    if (this.source === "note") {
      const active = this.app.workspace.getActiveFile();
      if (!active) {
        root.createDiv({ cls: "sfc-muted sfc-small", text: "当前没有打开的笔记。" });
        return;
      }
      const row = root.createDiv({ cls: "sfc-actions" });
      const add = row.createEl("button", { cls: "sfc-btn sfc-small", text: `加入当前笔记：${active.basename}`, attr: { type: "button" } });
      add.onclick = () => void this.addNote(active);
      if (this.notes.some((note) => note.path === active.path)) {
        row.createSpan({ cls: "sfc-muted sfc-small", text: "已在上下文中。" });
      }
      this.renderNoteSearch(root);
      return;
    }
    if (this.source === "selection") {
      const info = this.readSelection();
      if (!info) {
        root.createDiv({ cls: "sfc-muted sfc-small", text: "编辑器里没有选中内容。选中一段笔记后点下面的按钮，或改用文本。" });
        return;
      }
      root.createDiv({
        cls: "sfc-muted sfc-small",
        text: `当前选中：${info.file.basename} 第 ${info.fromLine + 1} 行，共 ${info.quote.length} 字。`,
      });
      const row = root.createDiv({ cls: "sfc-actions" });
      const add = row.createEl("button", { cls: "sfc-btn sfc-small", text: "使用这段选区", attr: { type: "button" } });
      add.onclick = () => {
        this.selection = info;
        this.render();
      };
      if (this.selection?.quote === info.quote) row.createSpan({ cls: "sfc-muted sfc-small", text: "已在上下文中。" });
      return;
    }
    if (this.source === "folder") {
      this.renderFolderPicker(root);
      return;
    }
    this.renderImagePicker(root);
  }

  private renderNoteSearch(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "搜索笔记库" });
    const input = root.createEl("input", { cls: "sfc-input", attr: { type: "text", placeholder: "按文件名或路径过滤" } });
    input.value = this.noteFilter;
    const list = root.createDiv({ cls: "sfc-aiw-note-list" });
    const paint = (): void => {
      list.empty();
      const query = this.noteFilter.trim().toLowerCase();
      const matches = this.app.vault
        .getMarkdownFiles()
        .filter((file) => !query || file.path.toLowerCase().includes(query) || file.basename.toLowerCase().includes(query))
        .slice(0, 30);
      if (!matches.length) {
        list.createDiv({ cls: "sfc-muted sfc-small", text: "没有匹配的笔记。" });
        return;
      }
      for (const file of matches) {
        const row = list.createDiv({ cls: "sfc-aiw-note-row" });
        row.createSpan({ cls: "sfc-small", text: file.path });
        const added = this.notes.some((note) => note.path === file.path);
        const button = row.createEl("button", {
          cls: "sfc-btn sfc-small",
          text: added ? "已加入" : "加入",
          attr: { type: "button" },
        });
        button.disabled = added;
        button.onclick = () => void this.addNote(file);
      }
      if (this.app.vault.getMarkdownFiles().length > 30) {
        list.createDiv({ cls: "sfc-muted sfc-small", text: "只显示前 30 条，输入更多字符继续过滤。" });
      }
    };
    input.oninput = () => {
      this.noteFilter = input.value;
      paint();
    };
    paint();
  }

  private renderFolderPicker(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "按文件夹加入" });
    const folders = this.allFolders();
    const row = root.createDiv({ cls: "sfc-actions" });
    const select = row.createEl("select", { cls: "dropdown" });
    select.createEl("option", { value: "", text: "选择一个文件夹" });
    for (const folder of folders) select.createEl("option", { value: folder.path, text: folder.path || "/" });
    const recursive = row.createEl("input", { attr: { type: "checkbox" } });
    recursive.checked = true;
    const label = row.createEl("label", { cls: "sfc-small" });
    label.setText("含子文件夹");
    recursive.onchange = () => label.setText(recursive.checked ? "含子文件夹" : "只这一层");
    const add = row.createEl("button", { cls: "sfc-btn sfc-small", text: "加入", attr: { type: "button" } });
    add.onclick = () => void this.addFolder(select.value, recursive.checked);
    root.createDiv({
      cls: "sfc-muted sfc-small",
      text: "加入后会读取文件夹里的 Markdown 笔记；数量与字数按 AI 设置里的上下文预算截断。",
    });
  }

  private renderImagePicker(root: HTMLElement): void {
    const zone = root.createDiv({ cls: "sfc-ai-drop" });
    zone.createDiv({ cls: "sfc-ai-drop-title", text: "把图片拖到这里，或直接粘贴截图" });
    zone.createDiv({
      cls: "sfc-muted sfc-small",
      text: `支持 PNG / JPEG / WebP / GIF；一次最多 ${this.plugin.store.settings.aiMaxImages} 张。`,
    });
    const row = zone.createDiv({ cls: "sfc-actions" });
    const pick = row.createEl("button", { cls: "sfc-btn sfc-small", text: "选择图片", attr: { type: "button" } });
    pick.onclick = () => void this.pickImages();
    zone.setAttr("tabindex", "0");
    zone.onpaste = (event) => {
      const files = imageFilesOf(event as ClipboardEvent);
      if (!files.length) return;
      event.preventDefault();
      void this.acceptImages(files);
    };
    zone.ondragover = (event) => {
      event.preventDefault();
      zone.addClass("sfc-ai-drop-active");
    };
    zone.ondragleave = () => zone.removeClass("sfc-ai-drop-active");
    zone.ondrop = (event) => {
      event.preventDefault();
      zone.removeClass("sfc-ai-drop-active");
      const files = imageFilesOf(event as DragEvent);
      if (!files.length) {
        new Notice("这里只接受图片（PNG / JPEG / WebP / GIF）。", 8000);
        return;
      }
      void this.acceptImages(files);
    };
    if (this.images.length) {
      const thumbs = root.createDiv({ cls: "sfc-ai-thumbs" });
      this.images.forEach((image, index) => {
        const cell = thumbs.createDiv({ cls: "sfc-ai-thumb" });
        const file = this.app.vault.getAbstractFileByPath(image.path);
        if (file instanceof TFile) {
          cell.createEl("img", { cls: "sfc-ai-thumb-img", attr: { alt: image.label, src: this.app.vault.getResourcePath(file) } });
        }
        cell.createDiv({ cls: "sfc-muted sfc-small", text: image.label });
        const remove = cell.createEl("button", { cls: "sfc-btn sfc-small", text: "移除", attr: { type: "button" } });
        remove.onclick = () => {
          this.images.splice(index, 1);
          this.render();
        };
      });
    }
  }

  private renderContext(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "2. 本次上下文" });
    const bundle = this.bundle();
    root.createDiv({
      cls: "sfc-small",
      text: `${contextSummaryLine(bundle)}${this.selection ? "  已含选区" : ""}`,
    });
    const list = root.createDiv({ cls: "sfc-aiw-context-list" });
    if (this.text.trim()) this.contextRow(list, "手打文本", `${this.text.trim().length} 字`, () => { this.text = ""; this.render(); });
    if (this.selection) {
      this.contextRow(list, `选区：${this.selection.file.basename}`, `${this.selection.quote.length} 字`, () => {
        this.selection = null;
        this.render();
      });
    }
    for (const note of this.notes) {
      this.contextRow(list, `笔记：${note.title}`, `${note.text.length} 字`, () => {
        this.notes = this.notes.filter((entry) => entry.path !== note.path);
        this.render();
      });
    }
    for (const folder of this.folders) {
      this.contextRow(list, `文件夹：${folder.path}`, `${folder.files.length} 篇`, () => {
        this.folders = this.folders.filter((entry) => entry.path !== folder.path);
        this.render();
      });
    }
    for (const image of this.images) {
      this.contextRow(list, `图片：${image.label}`, "", () => {
        this.images = this.images.filter((entry) => entry.path !== image.path);
        this.render();
      });
    }
    if (!this.text.trim() && !this.selection && !this.notes.length && !this.folders.length && !this.images.length) {
      list.createDiv({ cls: "sfc-muted sfc-small", text: "还没有素材。" });
    }
    for (const problem of bundle.problems) {
      root.createDiv({ cls: "sfc-small sfc-aiw-warn", text: problem });
    }
    const toggle = root.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: this.showContext ? "收起将发送的上下文" : "预览将发送的上下文",
      attr: { type: "button" },
    });
    toggle.onclick = () => {
      this.showContext = !this.showContext;
      this.render();
    };
    if (this.showContext) {
      const preview = root.createEl("textarea", { cls: "sfc-ai-text" });
      preview.readOnly = true;
      preview.rows = 12;
      preview.value = bundle.text || "（上下文为空）";
    }
  }

  private contextRow(list: HTMLElement, title: string, meta: string, remove: () => void): void {
    const row = list.createDiv({ cls: "sfc-aiw-context-row" });
    row.createSpan({ cls: "sfc-small", text: title });
    if (meta) row.createSpan({ cls: "sfc-muted sfc-small", text: meta });
    const button = row.createEl("button", { cls: "sfc-btn sfc-small", text: "移除", attr: { type: "button" } });
    button.onclick = remove;
  }

  private renderRun(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "3. 识别与生成" });
    const gate = hostGate(this.app);
    if (!gate.ok) {
      const box = root.createDiv({ cls: "sfc-ai-problem" });
      box.createDiv({ cls: "sfc-small", text: gate.message });
      const row = box.createDiv({ cls: "sfc-actions" });
      const open = row.createEl("button", { cls: "sfc-btn sfc-primary", text: "打开 AI Host", attr: { type: "button" } });
      open.onclick = () => openHostEntry(this.app);
      return;
    }
    const provider = root.createDiv({ cls: "sfc-muted sfc-small", text: gate.label });
    provider.setAttr("title", "请求发送前仍会显示在右侧运行过程里");
    const row = root.createDiv({ cls: "sfc-actions" });
    const run = row.createEl("button", {
      cls: "sfc-btn sfc-primary",
      text: this.busy ? "正在识别" : this.result ? "重新识别" : "识别并制卡",
      attr: { type: "button" },
    });
    run.disabled = this.busy;
    run.onclick = () => void this.run();
    if (this.busy) row.createSpan({ cls: "sfc-muted sfc-small", text: "模型正在处理，右侧可以看到每一步。" });
    if (this.error) {
      const box = root.createDiv({ cls: "sfc-ai-problem" });
      box.createDiv({ text: this.error });
    }
  }

  private renderDraft(root: HTMLElement): void {
    root.createDiv({ cls: "sfc-aiw-section-title", text: "4. 卡片草稿与保存" });
    if (this.result) this.renderCandidates(root);
    const draft = this.draft;
    if (!draft) {
      const row = root.createDiv({ cls: "sfc-actions" });
      const blank = row.createEl("button", { cls: "sfc-btn", text: "新建空白草稿", attr: { type: "button" } });
      blank.onclick = () => {
        this.draft = emptyDraft(this.plugin.store.settings.defaultQuestionKind);
        this.render();
      };
      return;
    }

    if (this.draftErrors.length) {
      const box = root.createDiv({ cls: "sfc-ai-problem" });
      for (const problem of this.draftErrors) box.createDiv({ cls: "sfc-small", text: problem });
    }

    const kinds = root.createDiv({ cls: "sfc-actions sfc-seg" });
    for (const kind of this.enabledKinds()) {
      const active = draft.kind === kind;
      const button = kinds.createEl("button", {
        cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
        text: KIND_LABEL[kind],
        attr: { type: "button", "aria-pressed": String(active) },
      });
      button.onclick = () => this.switchKind(kind);
    }

    this.field(root, "题干 / 总结", (cell) => {
      const area = this.textArea(cell, draft.promptInline, "这一面给学习者看什么", (value) => {
        draft.promptInline = value;
      });
      area.rows = 3;
    });
    if (draft.kind === "blank") {
      this.field(root, "挖空题干", (cell) => {
        const area = this.textArea(cell, draft.template, "用 [[1]]、[[2]] 标出空", (value) => {
          draft.template = value;
        });
        area.rows = 3;
      });
      this.field(root, "空位答案（一行一个空，逗号分隔可接受答案）", (cell) => {
        const value = draft.blanks.map((blank) => blank.answers.join(", ")).join("\n");
        const area = this.textArea(cell, value, "叶绿体, 叶绿体基质", (next) => {
          const blanks = next
            .split(/\r?\n/)
            .map((line) => ({ answers: line.split(/[,，]/).map((entry) => entry.trim()).filter(Boolean) }))
            .filter((blank) => blank.answers.length);
          draft.blanks = blanks.length ? blanks : [{ answers: [""] }];
        });
        area.rows = 3;
      });
    }
    if (draft.kind === "choice") {
      this.field(root, "选项", (cell) => this.renderOptions(cell, draft));
    }
    if (draft.kind === "truefalse") {
      this.field(root, "判断", (cell) => {
        const row = cell.createDiv({ cls: "sfc-actions sfc-seg" });
        for (const value of [true, false]) {
          const active = draft.tf === value;
          const button = row.createEl("button", {
            cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
            text: value ? "真" : "假",
            attr: { type: "button" },
          });
          button.onclick = () => {
            draft.tf = value;
            this.render();
          };
        }
      });
    }
    if (draft.kind === "recall" || draft.kind === "short" || draft.kind === "essay") {
      this.field(root, "答案 / 背诵内容", (cell) => {
        const area = this.textArea(cell, draft.answer, "背面内容", (value) => {
          draft.answer = value;
        });
        area.rows = 4;
      });
    }
    if (draft.kind === "essay") {
      this.field(root, "要点（一行一条，前缀 ! 表示必需）", (cell) => {
        const value = draft.keyPoints.map((point) => `${point.required ? "!" : ""}${point.text}`).join("\n");
        const area = this.textArea(cell, value, "!光反应\n暗反应", (next) => {
          draft.keyPoints = next
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => (line.startsWith("!") ? { text: line.slice(1).trim(), required: true } : { text: line, required: false }))
            .filter((point) => point.text);
        });
        area.rows = 3;
      });
    }
    this.field(root, "解析", (cell) => {
      const value = draft.explanation;
      const area = this.textArea(cell, value, "为什么是这个答案；AI 生成的解析会填在这里", (next) => {
        draft.explanation = next;
      });
      area.rows = 3;
    });
    this.field(root, "牌组与标签", (cell) => {
      const deck = this.textInput(cell, draft.deck, "默认牌组", (value) => {
        draft.deck = value;
      });
      const listId = "sfc-aiw-decks";
      deck.setAttribute("list", listId);
      const data = cell.createEl("datalist", { attr: { id: listId } });
      for (const name of deckNames(this.plugin.store.allCards)) data.createEl("option", { value: name });
      this.textInput(cell, draft.tags.join(", "), "标签，逗号分隔", (value) => {
        draft.tags = value.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean);
      });
    });

    const actions = root.createDiv({ cls: "sfc-actions" });
    const save = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "保存这张卡", attr: { type: "button" } });
    save.onclick = () => void this.saveDraft(draft);
    const explain = actions.createEl("button", {
      cls: "sfc-btn",
      text: this.explanationBusy ? "正在生成解析" : "让 AI 生成解析",
      attr: { type: "button" },
    });
    explain.disabled = this.explanationBusy;
    explain.onclick = () => void this.generateExplanation();
    const clear = actions.createEl("button", { cls: "sfc-btn", text: "清空草稿", attr: { type: "button" } });
    clear.onclick = () => {
      this.draft = null;
      this.draftErrors = [];
      this.render();
    };
    actions.createSpan({
      cls: "sfc-muted sfc-small",
      text: answerReady(draft) ? "保存前可以继续改；AI 生成的内容不会自动写笔记。" : "题目还没有答案；可以先保存，也可以补上答案后再生成解析。",
    });
  }

  private renderCandidates(root: HTMLElement): void {
    const result = this.result;
    if (!result) return;
    const kept = result.candidates.filter((candidate) => !this.dropped.has(candidate.index));
    const banner = root.createDiv({ cls: "sfc-ai-recognized" });
    banner.createDiv({ cls: "sfc-small", text: materialSummaryLine(result.material, kept[0]?.kind ?? null) });
    if (result.material?.summary) banner.createDiv({ cls: "sfc-muted sfc-small", text: `材料主题：${result.material.summary}` });
    if (result.material?.reasons.length) banner.createDiv({ cls: "sfc-muted sfc-small", text: `判断依据：${result.material.reasons.join("；")}` });
    for (const warning of result.warnings) banner.createDiv({ cls: "sfc-small sfc-aiw-warn", text: warning });
    if (!kept.length) {
      root.createDiv({ cls: "sfc-muted sfc-small", text: "没有可用的草稿。" });
      return;
    }
    const list = root.createDiv({ cls: "sfc-ai-preview" });
    for (const candidate of kept) {
      const row = list.createDiv({ cls: "sfc-ai-row" });
      const info = row.createDiv({ cls: "sfc-ai-row-info" });
      const title = info.createDiv({ cls: "sfc-ai-row-title" });
      title.createSpan({ cls: "sfc-badge", text: KIND_LABEL[candidate.kind] });
      title.createSpan({ text: candidate.preview });
      const meta = info.createDiv({ cls: "sfc-muted sfc-small" });
      const bits = [`第 ${candidate.index} 张`];
      if (candidate.sourcePath) bits.push(`来源 ${candidate.sourcePath}`);
      if (!candidate.answerPresent) bits.push("材料里没有答案，填入后先确认答案");
      if (candidate.problems.length) bits.push(`还不能保存：${candidate.problems.join("；")}`);
      meta.setText(bits.join("  "));
      const tools = row.createDiv({ cls: "sfc-ai-row-tools" });
      const use = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "填入草稿", attr: { type: "button" } });
      use.disabled = candidate.problems.length > 0 || candidate.unreadable;
      use.onclick = () => {
        this.applyCandidate(candidate);
        this.render();
      };
      const drop = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "丢弃", attr: { type: "button" } });
      drop.onclick = () => {
        this.dropped.add(candidate.index);
        this.render();
      };
    }
    const usable = kept.filter((candidate) => !candidate.problems.length && !candidate.unreadable);
    if (usable.length > 1) {
      const rest = usable.filter((candidate) => candidate.index !== this.appliedIndex);
      if (rest.length) {
        const actions = root.createDiv({ cls: "sfc-actions" });
        const saveAll = actions.createEl("button", {
          cls: "sfc-btn sfc-primary",
          text: `保存其余 ${rest.length} 张`,
          attr: { type: "button" },
        });
        saveAll.onclick = () => void this.saveCandidates(rest);
      }
    }
  }

  // -- draft editing -------------------------------------------------------

  private appliedIndex: number | null = null;

  private applyCandidate(candidate: AiCardCandidate): void {
    this.draft = candidate.draft;
    this.draftErrors = [];
    this.appliedIndex = candidate.index;
  }

  private switchKind(kind: QuestionKind): void {
    const current = this.draft;
    if (!current || current.kind === kind) return;
    const next = emptyDraft(kind);
    next.deck = current.deck;
    next.tags = [...current.tags];
    next.promptInline = current.promptInline;
    next.answer = current.answer;
    next.explanation = current.explanation;
    next.body = current.body;
    if (kind === "choice") next.options = [...current.options];
    if (kind === "blank") {
      next.template = current.template;
      next.blanks = current.blanks.map((blank) => ({ ...blank, answers: [...blank.answers] }));
    }
    if (kind === "truefalse") next.tf = current.tf;
    if (kind === "essay") next.keyPoints = current.keyPoints.map((point) => ({ ...point }));
    this.draft = next;
    this.render();
  }

  private renderOptions(cell: HTMLElement, draft: StudioDraft): void {
    const rows = cell.createDiv({ cls: "sfc-option-rows" });
    draft.options.forEach((option, index) => {
      const row = rows.createDiv({ cls: "sfc-aiw-option-row" });
      const check = row.createEl("input", { attr: { type: "checkbox" } });
      check.checked = option.correct;
      check.onchange = () => {
        option.correct = check.checked;
      };
      const input = row.createEl("input", { cls: "sfc-input", attr: { type: "text", placeholder: `选项 ${index + 1}` } });
      input.value = option.text;
      input.oninput = () => {
        option.text = input.value;
      };
      const remove = row.createEl("button", { cls: "sfc-btn sfc-small", text: "删", attr: { type: "button" } });
      remove.onclick = () => {
        draft.options.splice(index, 1);
        this.render();
      };
    });
    const actions = cell.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "加一个选项", attr: { type: "button" } });
    add.onclick = () => {
      draft.options.push({ text: "", correct: false });
      this.render();
    };
    const multi = actions.createEl("label", { cls: "sfc-check" });
    const box = multi.createEl("input", { attr: { type: "checkbox" } });
    box.checked = draft.multi;
    box.onchange = () => {
      draft.multi = box.checked;
    };
    multi.createSpan({ text: "多选" });
  }

  // -- running -------------------------------------------------------------

  private async run(): Promise<void> {
    if (this.busy) return;
    const gate = hostGate(this.app);
    if (!gate.ok) {
      this.error = gate.message;
      this.render();
      return;
    }
    const settings = this.plugin.store.settings;
    const bundle = this.bundle();
    if (!bundle.text.trim() && !this.images.length) {
      this.error = "先加入素材：文本、当前笔记、选区、文件夹或图片。";
      this.render();
      return;
    }
    const run = createDomainRun(this.app, { kind: "skill", title: "AI 识图制卡", skillId: "flashcards.makeCards" });
    const trace = run.trace;
    this.trace = trace;
    this.lastSnapshot = null;
    this.busy = true;
    this.error = "";
    this.render();
    try {
      const contextLine = contextSummaryLine(bundle);
      trace.push("context.summary", contextLine, {
        detail: bundle.notes.join("\n"),
        meta: { files: bundle.fileCount, chars: bundle.charCount, images: bundle.imageCount },
      });
      for (const problem of bundle.problems) trace.push("context.read", problem);
      const pluginInfo = this.pluginInfo();
      trace.push("context.plugin", "插件信息", { detail: pluginInfo });
      const prompts = buildAnalyzePrompts({
        source: this.images.length ? "image" : "text",
        text: bundle.text,
        kinds: settings.aiAutoKind ? settings.aiKinds : settings.aiKinds,
        autoKind: settings.aiAutoKind,
        generateExplanation: settings.aiGenerateExplanation === true,
        maxCards: settings.aiMaxCards,
      });
      trace.push("prompt.system", "系统提示词", { detail: prompts.system });
      trace.push("prompt.user", "用户提示词", { detail: prompts.user });
      const backend = aiBackendFor(this.app);
      trace.push("request", `请求 ${backend.describe()}`, {
        meta: {
          host: gate.label,
          images: this.images.length,
          files: bundle.fileCount,
        },
      });
      this.render();
      const images = await this.encodeImages();
      const reply = await backend.complete({
        ...(run.runId ? { runId: run.runId } : {}),
        messages: [
          { role: "system", text: prompts.system },
          { role: "user", text: prompts.user, images },
        ],
        ...(run.runId ? { runId: run.runId } : {}),
      });
      if (reply.reasoning) trace.push("reasoning", "模型返回的推理内容", { detail: reply.reasoning });
      else trace.push("reasoning", "该模型未返回推理内容（不是所有服务商都会返回）");
      trace.push("response.raw", "原始回复", { detail: reply.text });
      this.render();
      this.result = parseAnalyzeReply(reply.text, { maxCards: settings.aiMaxCards });
      this.dropped.clear();
      this.appliedIndex = null;
      trace.push("parse", `解析：接受 ${this.result.candidates.length} 张，拒绝 ${this.result.rejected.length} 条`, {
        detail: this.result.rejected.map((entry) => `#${entry.index} ${entry.reason}`).join("\n"),
      });
      if (!this.result.candidates.length) {
        this.error = "模型没有返回可用的卡片。";
        trace.push("error", this.error);
        trace.finish("failed", this.error);
      } else {
        const allowed = new Set(this.enabledKinds());
        for (const candidate of this.result.candidates) {
          if (!allowed.has(candidate.kind)) candidate.problems.push(`这个插件没有启用「${KIND_LABEL[candidate.kind]}」题型`);
        }
        const first = this.result.candidates.find((candidate) => !candidate.problems.length && !candidate.unreadable);
        if (first) this.applyCandidate(first);
        trace.push("validate", first ? "已把第一张可用草稿填进编辑器" : "没有通过校验的草稿，请查看候选列表");
        trace.finish("ok", `接受 ${this.result.candidates.length} 张，填入 ${first ? 1 : 0} 张`);
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      trace.push("error", "运行失败", { detail: this.error });
      trace.finish("failed", this.error);
    } finally {
      this.busy = false;
      this.keepRun(trace);
      this.render();
    }
  }

  private async generateExplanation(): Promise<void> {
    const draft = this.draft;
    if (!draft || this.explanationBusy) return;
    if (!answerReady(draft)) {
      this.error = "先确认答案（选择题勾正确项 / 填空填答案），再生成解析。";
      this.render();
      return;
    }
    const settings = this.plugin.store.settings;
    this.explanationBusy = true;
    this.render();
    const run = createDomainRun(this.app, { kind: "skill", title: "AI 生成解析", skillId: "flashcards.makeCards" });
    const trace = run.trace;
    this.trace = trace;
    try {
      trace.push("context.plugin", "为当前草稿生成解析");
      const prompts = buildExplanationPrompts(draft, {
        parts: settings.aiExplanationParts,
        sourceExcerpt: this.bundle().text,
      });
      trace.push("prompt.system", "系统提示词", { detail: prompts.system });
      trace.push("prompt.user", "用户提示词", { detail: prompts.user });
      const backend = aiBackendFor(this.app);
      trace.push("request", `请求 ${backend.describe()}`);
      const reply = await backend.complete({
        messages: [
          { role: "system", text: prompts.system },
          { role: "user", text: prompts.user },
        ],
      });
      if (reply.reasoning) trace.push("reasoning", "模型返回的推理内容", { detail: reply.reasoning });
      trace.push("response.raw", "原始回复", { detail: reply.text });
      this.render();
      const parsed = parseFieldReply(reply.text, "explanation");
      if (!parsed.ok) throw new Error(parsed.reason);
      const applied = applyFieldValue(draft, "explanation", parsed.value);
      this.draft = applied.draft;
      this.draftErrors = applied.problems;
      trace.push("write", "已填入解析（尚未保存到笔记）");
      trace.finish("ok", "已生成解析");
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      trace.push("error", "生成解析失败", { detail: this.error });
      trace.finish("failed", this.error);
    } finally {
      this.explanationBusy = false;
      this.keepRun(trace);
      this.render();
    }
  }

  private keepRun(trace: AiRunTrace): void {
    const snapshot = trace.snapshot();
    this.lastSnapshot = snapshot.status === "running" ? null : snapshot;
    this.plugin.rememberAiRun(snapshot);
  }

  // -- saving --------------------------------------------------------------

  private async saveDraft(draft: StudioDraft): Promise<void> {
    const problems = validateDraft(draft).map((problem) => problem.message);
    if (problems.length) {
      this.draftErrors = problems;
      this.render();
      return;
    }
    try {
      const selection = this.selection;
      const written = await this.plugin.createFromDraft({
        draft,
        file: selection?.file ?? null,
        ...(selection
          ? { selection: { fromLine: selection.fromLine, toLine: selection.toLine, toCh: selection.toCh, quote: selection.quote } }
          : {}),
      });
      this.draftErrors = [];
      this.trace?.push("write", `已保存 ${written.ids.length} 张卡片`, {
        meta: { ids: written.ids.length, linked: Boolean(selection) },
      });
      new Notice(`已保存 ${written.ids.length} 张卡片（${selection ? "并关联到选区" : "独立卡片"}）。`, 8000);
      this.render();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  private async saveCandidates(candidates: AiCardCandidate[]): Promise<void> {
    let saved = 0;
    const failures: string[] = [];
    for (const candidate of candidates) {
      try {
        const file = candidate.sourcePath ? this.fileAt(candidate.sourcePath) : null;
        const written = await this.plugin.createFromDraft({ draft: candidate.draft, file, });
        saved += written.ids.length;
      } catch (error) {
        failures.push(`第 ${candidate.index} 张：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (saved) new Notice(`已保存 ${saved} 张卡片。`, 8000);
    if (failures.length) {
      this.error = failures.join("；");
      this.render();
    }
  }

  // -- context plumbing ----------------------------------------------------

  private bundle(): ContextBuildResult {
    const items: AiContextItem[] = [];
    if (this.text.trim()) items.push({ kind: "text", text: this.text });
    if (this.selection) {
      items.push({
        kind: "selection",
        file: this.selection.file.path,
        fromLine: this.selection.fromLine,
        toLine: this.selection.toLine,
        text: this.selection.quote,
      });
    }
    if (this.notes.length) items.push({ kind: "notes", files: this.notes });
    for (const folder of this.folders) {
      items.push({ kind: "folder", path: folder.path, recursive: folder.recursive, files: folder.files });
    }
    if (this.images.length) items.push({ kind: "image", paths: this.images.map((image) => image.path) });
    const settings = this.plugin.store.settings;
    // The key names are spelled here rather than passing the raw settings record:
    // `tools/check-settings.mjs` looks for each declared key in this plugin's own
    // source, and a budget read through a cast would look like a dead setting.
    const budget = contextBudgetFromSettings({
      aiContextMaxFiles: settings.aiContextMaxFiles,
      aiContextMaxChars: settings.aiContextMaxChars,
      aiContextPerFileChars: settings.aiContextPerFileChars,
      aiMaxImages: settings.aiMaxImages,
    });
    return buildContextBundle(items, budget);
  }

  private pluginInfo(): string {
    const settings = this.plugin.store.settings;
    const decks = deckNames(this.plugin.store.allCards);
    return [
      `启用的题型：${settings.enabledKinds.map((kind) => KIND_LABEL[kind]).join(" / ")}`,
      `牌组：${decks.length ? decks.slice(0, 12).join(" / ") : "（无）"}`,
      `一次最多 ${settings.aiMaxCards} 张卡；最多 ${settings.aiContextMaxFiles} 篇笔记 / ${settings.aiContextMaxChars} 字`,
      `模型能读图：${settings.aiSupportsImages ? "是" : "否"}`,
      settings.aiGenerateExplanation ? "识别时顺带生成解析" : "解析需要单独请求",
    ].join("\n");
  }

  private async addNote(file: TFile): Promise<void> {
    const text = await this.readNote(file);
    if (text === null) return;
    const entry: ContextFile = { path: file.path, title: file.basename, text };
    this.notes = [...this.notes.filter((note) => note.path !== file.path), entry];
    this.render();
  }

  private async addFolder(path: string, recursive: boolean): Promise<void> {
    if (!path) {
      new Notice("先选择一个文件夹。", 6000);
      return;
    }
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((file) => (recursive ? file.path.startsWith(prefix) : file.path.startsWith(prefix) && !file.path.slice(prefix.length).includes("/")))
      .slice(0, 60);
    const loaded: ContextFile[] = [];
    for (const file of files) {
      const text = await this.readNote(file, false);
      if (text === null) continue;
      loaded.push({ path: file.path, title: file.basename, text });
    }
    this.folders = [...this.folders.filter((folder) => folder.path !== path), { path: prefix, recursive, files: loaded }];
    this.render();
  }

  private async readNote(file: TFile, notify = true): Promise<string | null> {
    try {
      return await this.app.vault.cachedRead(file);
    } catch (error) {
      if (notify) new Notice(`读取 ${file.path} 失败：${error instanceof Error ? error.message : String(error)}`, 10000);
      return null;
    }
  }

  private async acceptImages(files: readonly File[]): Promise<void> {
    const settings = this.plugin.store.settings;
    const room = settings.aiMaxImages - this.images.length;
    if (room <= 0) {
      new Notice(`一次最多 ${settings.aiMaxImages} 张图片。`, 8000);
      return;
    }
    const accepted: File[] = [];
    for (const file of files) {
      if (accepted.length >= room) break;
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) {
        new Notice(`${file.name}：只支持 PNG / JPEG / WebP / GIF，已跳过。`, 10000);
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return;
    try {
      const sourcePath = this.selection?.file.path ?? this.app.workspace.getActiveFile()?.path ?? "";
      const media = resolveMediaTarget(settings.mediaPlacement, sourcePath ? { file: sourcePath } : null, "AI素材", "AI素材");
      const saved = await insertPickedFiles(this.app, accepted, { sourcePath, media });
      for (const item of saved) this.images.push({ path: item.path, label: item.path.split("/").pop() ?? item.path });
      this.render();
    } catch (error) {
      new Notice(`保存图片失败：${error instanceof Error ? error.message : String(error)}`, 12000);
    }
  }

  private async pickImages(): Promise<void> {
    const files = await pickFiles("image/png,image/jpeg,image/webp,image/gif", true);
    if (files.length) await this.acceptImages(files);
  }

  private async encodeImages(): Promise<AiImage[]> {
    const out: AiImage[] = [];
    for (const image of this.images) {
      const file = this.app.vault.getAbstractFileByPath(image.path);
      if (!(file instanceof TFile)) continue;
      const bytes = new Uint8Array(await this.app.vault.readBinary(file));
      const ext = file.extension.toLowerCase();
      const mediaType: AiImageType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/jpeg";
      out.push({ mediaType, base64: bytesToBase64(bytes), name: file.name });
    }
    return out;
  }

  private allFolders(): TFolder[] {
    const folders: TFolder[] = [];
    const walk = (folder: TFolder): void => {
      folders.push(folder);
      for (const child of folder.children) if (child instanceof TFolder) walk(child);
    };
    walk(this.app.vault.getRoot());
    return folders;
  }

  private readSelection(): SelectionRef | null {
    // A direct active-view lookup, with a fallback that walks markdown leaves:
    // clicking a button in this pane makes the pane active, and the note's
    // selection would look empty at exactly the moment the user asks for it.
    const views: MarkdownView[] = [];
    const direct = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (direct?.file) views.push(direct);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView) views.push(view);
    }
    for (const view of views) {
      const editor = view.editor;
      if (!editor || !view.file) continue;
      const ranges = editor.listSelections();
      if (!ranges.length) continue;
      const range = ranges[0];
      const forward = range.anchor.line < range.head.line || (range.anchor.line === range.head.line && range.anchor.ch <= range.head.ch);
      const start = forward ? range.anchor : range.head;
      const end = forward ? range.head : range.anchor;
      const quote = editor.getRange(start, end).trim();
      if (!quote) continue;
      return { file: view.file, fromLine: start.line, toLine: end.line, toCh: end.ch, quote };
    }
    return null;
  }

  private fileAt(path: string): TFile | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? file : null;
  }

  private enabledKinds(): QuestionKind[] {
    const enabled = this.plugin.store.settings.enabledKinds.filter((kind) => ALL_KINDS.includes(kind));
    return enabled.length ? enabled : [...ALL_KINDS];
  }

  // -- trace panel ---------------------------------------------------------

  private renderTrace(root: HTMLElement): void {
    const head = root.createDiv({ cls: "sfc-aiw-trace-head" });
    const snapshot = this.lastSnapshot ?? this.trace?.snapshot() ?? null;
    head.createDiv({ cls: "sfc-aiw-section-title", text: "5. 运行过程" });
    if (!snapshot) {
      head.createDiv({ cls: "sfc-muted sfc-small", text: "还没有运行记录。" });
      return;
    }
    const status = head.createDiv({ cls: "sfc-muted sfc-small", text: `${statusLabel(snapshot.status)}${snapshot.summary ? `  ${snapshot.summary}` : ""}` });
    status.addClass(snapshot.status === "failed" ? "sfc-ai-status-bad" : snapshot.status === "ok" ? "sfc-ai-status-ok" : "");
    const actions = head.createDiv({ cls: "sfc-actions" });
    const copy = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "复制记录", attr: { type: "button" } });
    copy.onclick = () => void navigator.clipboard?.writeText(traceToText(snapshot));
    const clear = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "回到运行", attr: { type: "button" } });
    clear.disabled = this.lastSnapshot === null;
    clear.onclick = () => {
      this.lastSnapshot = null;
      this.render();
    };
    const list = root.createDiv({ cls: "sfc-aiw-trace-list" });
    for (const step of snapshot.steps) {
      const details = list.createEl("details", { cls: "sfc-aiw-step" });
      details.open = step.kind === "error" || step.kind === "request";
      const summary = details.createEl("summary");
      summary.createSpan({ cls: "sfc-aiw-step-kind", text: step.kind });
      summary.createSpan({ text: step.title });
      const body = details.createDiv({ cls: "sfc-aiw-step-body" });
      if (step.detail) {
        const pre = body.createEl("pre", { cls: "sfc-aiw-pre" });
        pre.setText(step.detail);
      }
      if (step.meta) {
        body.createDiv({
          cls: "sfc-muted sfc-small",
          text: Object.entries(step.meta).map(([key, value]) => `${key}=${String(value)}`).join("  "),
        });
      }
    }
  }

  // -- tiny DOM helpers ----------------------------------------------------

  private field(parent: HTMLElement, label: string, build: (cell: HTMLElement) => void): void {
    const field = parent.createDiv({ cls: "sfc-field" });
    field.createDiv({ cls: "sfc-field-label", text: label });
    const cell = field.createDiv({ cls: "sfc-field-body" });
    build(cell);
  }

  private textArea(
    cell: HTMLElement,
    value: string,
    placeholder: string,
    onChange: (value: string) => void,
  ): HTMLTextAreaElement {
    const area = cell.createEl("textarea", { cls: "sfc-ai-text" });
    area.value = value;
    area.placeholder = placeholder;
    area.oninput = () => onChange(area.value);
    return area;
  }

  private textInput(cell: HTMLElement, value: string, placeholder: string, onChange: (value: string) => void): HTMLInputElement {
    const input = cell.createEl("input", { cls: "sfc-input", attr: { type: "text", placeholder } });
    input.value = value;
    input.oninput = () => onChange(input.value);
    return input;
  }
}

/** Base64 for an image part; the transport takes the bare string, not a data URL. */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}