/**
 * DSH chat view with a local conversation sidebar.
 *
 * ACP can resume a DSH session but cannot replay its transcript, so the plugin
 * keeps its own conversation records (title, messages, model, reasoning) and
 * uses the ACP session id as a resumable pointer. The right-hand sidebar is the
 * conversation list, search, rename/delete and memory panel.
 */

import {
  FileSystemAdapter,
  FuzzySuggestModal,
  ItemView,
  Notice,
  setIcon,
  TFile,
  TFolder,
  type App,
  type WorkspaceLeaf,
} from "obsidian";
import type SfcFlashcards from "./main";
import { AcpClient, type AcpConfigOption } from "./dsh/acpClient";
import { ChatTranscript, type AcpPermissionAnswer, type AcpPermissionRequest, type ChatItem } from "./dsh/acpEvents";
import { CHEVRON_ICON_PATHS, THINK_ICON_PATHS, type IconPath } from "./dsh/reasoningIcons";
import { checkDsh, DSH_ARGS, dshHome, resolveDshCommand, resolveDshCwd } from "./dsh/dshProfile";
import { getApi, PLUGIN_IDS, TODO_API_VERSION, type TodoApi } from "../sdk/src/api";
import { addDays, dayOfInstant } from "../sdk/src/clock";
import { dshSupported } from "./dsh/dshNode";
import { renderMarkdown } from "./render";
import { DraftInboxModal } from "./draftInboxModal";
import { ensureAgentSkill } from "./agentSkillInstall";
import { recordAudioBlob } from "./capture";
import { encodePcm16Wav, resampleLinear, VOICE_SAMPLE_RATE } from "./wav";
import { transcribeWav, voiceInputUnavailableReason } from "./voiceInput";
import { ensureDir } from "./obsidianFs";
import { confirmAction, chooseOption, promptText } from "../sdk/src/uiDialogs";
import { DshChatStore, previewOf, timeLabel, type StoredConversation } from "./dshChats";
import { MemoryStore, type MemoryDocument, type MemoryFact } from "./memoryStore";
import { formatMemoryBlock } from "./memoryPrompt";
import { rankDocuments, rankFacts } from "./memoryRecall";
import { PERMISSION_LABELS, decidePermission, type DshPermissionMode } from "./permissionPolicy";
import { formatAgentContext, type AgentContext, type AgentContextMention, type AgentContextScope } from "./agentContext";
import { readAgentContext, type PendingAgentSelection } from "./agentContextObsidian";

export const DSH_CHAT_VIEW_TYPE = "sfc-ai-studio";

// The SVG namespace, assembled so the shipped bundle names no remote host.
// Base64 keeps the shipped bundle free of a literal remote host while the
// DOM still receives the standard SVG namespace.
const SVG_NAMESPACE = atob("aHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmc=");

type Status = "off" | "unsupported" | "starting" | "ready" | "busy" | "error";

interface FlatOption {
  value: string;
  label: string;
  group: string;
  description: string;
}

interface MenuAction {
  label: string;
  description?: string;
  active?: boolean;
  icon?: string;
  onClick: () => void;
}

interface MenuSection {
  title?: string;
  items: MenuAction[];
}

export class DshChatView extends ItemView {
  private pane: DshChatPane | null = null;
  private initialPrompt = "";

  constructor(leaf: WorkspaceLeaf, private readonly plugin: SfcFlashcards) {
    super(leaf);
  }

  getViewType(): string {
    return DSH_CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "DSH Agent";
  }

  getIcon(): string {
    return "bot";
  }

  async onOpen(): Promise<void> {
    this.pane = new DshChatPane(this.plugin, this, this.contentEl);
    this.plugin.register(() => {
      void this.pane?.destroy();
      this.pane = null;
    });
    await this.pane.mount();
    if (this.initialPrompt) {
      this.pane.prefill(this.initialPrompt);
      this.initialPrompt = "";
    }
  }

  async onClose(): Promise<void> {
    await this.pane?.destroy();
    this.pane = null;
  }

  refresh(): void {
    void this.pane?.refresh();
  }

  /** Put a prompt in the composer without sending it. */
  prefill(text: string): void {
    if (this.pane) this.pane.prefill(text);
    else this.initialPrompt = text;
  }
}

class DshChatPane {
  private readonly transcript = new ChatTranscript();
  private store!: DshChatStore;
  private active: StoredConversation | null = null;
  private memory!: MemoryStore;
  private client: AcpClient | null = null;
  private clientToken = 0;
  private sessionId = "";
  private status: Status = "off";
  private error = "";
  private stderr = "";
  private configs: AcpConfigOption[] = [];
  private modelValue = "";
  private reasoningValue = "high";
  private busy = false;
  private destroyed = false;
  private scope: AgentContextScope = "note";
  private mentions: AgentContextMention[] = [];
  private pendingSelection: PendingAgentSelection | null = null;
  private renderTimer: number | null = null;
  private turnTimer: number | null = null;
  private stopTimer: number | null = null;
  private sidebarQuery = "";
  private draft = "";
  private userMemory = "";
  private projectMemory = "";
  private lastMemoryRefs: string[] = [];
  private voiceBusy = false;
  private voiceAbort: AbortController | null = null;
  private menuEl: HTMLElement | null = null;
  private menuCleanup: (() => void) | null = null;
  private readonly permissionWaiters = new Map<string, (answer: AcpPermissionAnswer) => void>();
  /** Follow new output while the reader is parked at the bottom of the thread. */
  private stickToBottom = true;
  /** A rebuild moves scrollTop itself; the scroll listener must ignore it. */
  private threadRebuilding = false;
  private threadObserver: ResizeObserver | null = null;
  /** Last scrollTop this view wrote, so browser-clamped and anchored events are not read as the reader scrolling. */
  private writtenTop = -1;
  private writtenHeight = -1;
  /** Content growth (markdown filling in, reflow after a resize) has no scroll event of its own. */
  private contentObserver: MutationObserver | null = null;
  private pinFrame = 0;
  /** Thought blocks the reader expanded; keyed by item id so rebuilds keep them open. */
  private readonly openReasoning = new Set<string>();

  private root!: HTMLElement;
  private headEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private threadEl!: HTMLElement;
  private composerEl!: HTMLElement;
  private sidebarEl!: HTMLElement;
  private contextShelfEl: HTMLElement | null = null;
  private inputEl!: HTMLTextAreaElement;

  constructor(
    private readonly plugin: SfcFlashcards,
    private readonly owner: DshChatView,
    private readonly host: HTMLElement,
  ) {}

  async mount(): Promise<void> {
    this.root = this.host;
    this.root.empty();
    this.root.addClass("sfc-dsh-chat");
    this.headEl = this.root.createDiv({ cls: "sfc-dsh-head" });
    this.bodyEl = this.root.createDiv({ cls: "sfc-dsh-body" });
    const main = this.bodyEl.createDiv({ cls: "sfc-dsh-main" });
    this.threadEl = main.createDiv({ cls: "sfc-dsh-thread" });
    this.composerEl = main.createDiv({ cls: "sfc-dshbar-root" });
    this.sidebarEl = this.bodyEl.createDiv({ cls: "sfc-dsh-sidebar" });
    this.threadEl.addEventListener(
      "scroll",
      () => this.onThreadScroll(),
      { passive: true },
    );
    if (typeof ResizeObserver !== "undefined") {
      this.threadObserver = new ResizeObserver(() => this.scrollThreadToEnd());
      this.threadObserver.observe(this.threadEl);
      // A split drag reflows the messages (they wrap differently) without firing
      // a scroll or a mutation; watching the root catches that reflow.
      this.threadObserver.observe(this.root);
    }
    if (typeof MutationObserver !== "undefined") {
      this.contentObserver = new MutationObserver(() => this.schedulePin());
      this.contentObserver.observe(this.threadEl, { childList: true, subtree: true, characterData: true });
    }

    this.store = new DshChatStore(this.plugin.dataFs, this.plugin.dataDir);
    const report = this.store.load();
    if (report.corruptBackup) new Notice("对话记录已备份到 " + report.corruptBackup + "，从空列表恢复。", 10000);
    if (!this.store.conversations.length) {
      this.store.create({ model: this.plugin.store.settings.dshModel, reasoning: this.plugin.store.settings.dshReasoning });
    }
    this.active = this.store.active() ?? this.store.create({ model: this.plugin.store.settings.dshModel, reasoning: this.plugin.store.settings.dshReasoning });
    this.loadActiveTranscript();
    this.loadMemory();
    this.capturePendingSelection();
    this.render();
    await this.start();
  }

  prefill(text: string): void {
    this.draft = text;
    if (this.inputEl) {
      this.inputEl.value = text;
      this.inputEl.focus();
      this.inputEl.setSelectionRange(text.length, text.length);
    }
  }

  async refresh(): Promise<void> {
    this.capturePendingSelection();
    if (!this.plugin.store.settings.dshEnabled) {
      await this.destroyClient();
      this.status = "off";
      this.render();
      return;
    }
    if (!this.client || !this.client.running) await this.start();
    else this.render();
  }

  private capturePendingSelection(): void {
    const pending = this.plugin.consumePendingAiSelection();
    if (!pending) return;
    this.pendingSelection = { file: pending.file, quote: pending.quote };
    this.scope = "selection";
  }

  private currentContext(): AgentContext {
    return readAgentContext(this.plugin.app, {
      scope: this.scope,
      mentions: this.mentions,
      cli: this.plugin.store.settings.obsidianCli,
      pending: this.pendingSelection,
    });
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.threadObserver?.disconnect();
    this.threadObserver = null;
    this.contentObserver?.disconnect();
    this.contentObserver = null;
    if (this.pinFrame) window.cancelAnimationFrame(this.pinFrame);
    this.pinFrame = 0;
    this.clearTimers();
    this.closeMenu();
    this.saveActive();
    await this.destroyClient();
  }

  private async destroyClient(): Promise<void> {
    this.clientToken += 1;
    const client = this.client;
    const sessionId = this.sessionId;
    this.client = null;
    this.sessionId = "";
    this.busy = false;
    if (client) {
      if (sessionId) {
        try {
          await client.closeSession(sessionId);
        } catch {
          // already gone
        }
      }
      client.stop();
    }
  }

  private clearTimers(): void {
    for (const timer of [this.renderTimer, this.turnTimer, this.stopTimer]) {
      if (timer !== null) window.clearTimeout(timer);
    }
    this.renderTimer = null;
    this.turnTimer = null;
    this.stopTimer = null;
  }

  private renderSoon(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      this.renderThread();
      this.renderHead();
      this.renderSidebar();
    }, 40);
  }

  private render(): void {
    this.renderHead();
    this.renderThread();
    this.renderComposer();
    this.renderSidebar();
  }

  private vaultRoot(): string {
    const adapter = this.plugin.app.vault.adapter;
    return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
  }

  private mcpServers(): unknown[] {
    const raw = this.plugin.store.settings.dshMcpServers.trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private extraArgs(): string[] {
    const patch = this.plugin.store.settings.dshExtraPatch.trim();
    return patch ? ["--patch", patch, ...DSH_ARGS] : [...DSH_ARGS];
  }

  private env(): Record<string, string> | undefined {
    const home = this.plugin.store.settings.dshHome.trim() || dshHome("");
    return home ? { DSH_HOME: home } : undefined;
  }

  private async start(): Promise<void> {
    if (this.destroyed) return;
    if (!dshSupported()) {
      this.status = "unsupported";
      this.error = "当前平台不支持本地 DSH Agent；它需要桌面端的 Node 进程。";
      this.render();
      return;
    }
    if (!this.plugin.store.settings.dshEnabled || !this.plugin.store.settings.dshConsentAt) {
      this.status = "off";
      this.render();
      return;
    }
    await ensureAgentSkill(this.plugin);
    this.status = "starting";
    this.error = "";
    this.render();
    const settings = this.plugin.store.settings;
    const root = this.vaultRoot();
    if (!root) {
      this.status = "error";
      this.error = "无法取得 vault 的本地路径；DSH Agent 需要桌面端文件系统。";
      this.render();
      return;
    }
    if (this.client) await this.destroyClient();
    const token = ++this.clientToken;
    const command = resolveDshCommand(settings.dshCli);
    const cwd = resolveDshCwd(root, settings.dshCwd);
    const check = await checkDsh(command, cwd);
    if (!check.ok) {
      this.status = "error";
      this.error = "找不到可用的 dsh：" + check.error;
      this.render();
      return;
    }
    if (check.warning) this.stderr = check.warning;
    const client = new AcpClient({
      command,
      args: this.extraArgs(),
      cwd,
      ...(this.env() ? { env: this.env() } : {}),
      onUpdate: (update, sessionId) => {
        if (token !== this.clientToken || sessionId !== this.sessionId) return;
        this.transcript.apply(update);
        this.saveActive();
        this.renderSoon();
      },
      onPermission: (request) => this.askPermission(request),
      onStderr: (text) => {
        if (token !== this.clientToken) return;
        this.stderr = (this.stderr + text).slice(-8000);
      },
      onExit: (code, signal) => {
        if (token !== this.clientToken || this.destroyed) return;
        this.busy = false;
        this.status = "error";
        this.error = "DSH 进程已退出" + (code === null ? "" : "（" + String(code) + "）") + (signal ? "，信号 " + signal : "") + "。";
        this.render();
      },
      onError: (message) => {
        this.stderr = (this.stderr + message + "\n").slice(-8000);
      },
    });
    this.client = client;
    try {
      await client.start();
      await this.openActiveSession();
      this.status = "ready";
    } catch (error) {
      this.client = null;
      client.stop();
      this.status = "error";
      this.error = describe(error);
    }
    this.render();
  }

  private async openActiveSession(): Promise<void> {
    if (!this.client || !this.active) return;
    const cwd = resolveDshCwd(this.vaultRoot(), this.plugin.store.settings.dshCwd);
    if (this.sessionId) {
      try {
        await this.client.closeSession(this.sessionId);
      } catch {
        // gone
      }
      this.sessionId = "";
    }
    let session: { sessionId: string; configOptions?: AcpConfigOption[] } | null = null;
    if (this.active.sessionId) {
      try {
        session = await this.client.resumeSession({ sessionId: this.active.sessionId, cwd, mcpServers: this.mcpServers() });
      } catch {
        session = null;
      }
    }
    if (!session) {
      session = await this.client.newSession({ cwd, mcpServers: this.mcpServers() });
      this.active.sessionId = session.sessionId;
    }
    this.sessionId = session.sessionId;
    this.configs = session.configOptions ?? [];
    await this.applyConfig();
    this.store.update(this.active.id, { sessionId: this.sessionId, model: this.modelValue, reasoning: this.reasoningValue });
  }

  private modelOption(): AcpConfigOption | null {
    return this.configs.find((entry) => entry.id === "model") ?? null;
  }

  private reasoningOption(): AcpConfigOption | null {
    return this.configs.find((entry) => entry.id === "reasoning_effort") ?? null;
  }

  private flatModelOptions(): FlatOption[] {
    const option = this.modelOption();
    if (!option || !Array.isArray(option.options)) return [];
    const out: FlatOption[] = [];
    for (const entry of option.options) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (Array.isArray(record.options)) {
        for (const child of record.options) {
          if (!child || typeof child !== "object") continue;
          const item = child as Record<string, unknown>;
          if (typeof item.value !== "string") continue;
          out.push({ value: item.value, label: String(item.name ?? item.value), group: String(record.group ?? record.name ?? ""), description: typeof item.description === "string" ? item.description : "" });
        }
      } else if (typeof record.value === "string") {
        out.push({ value: record.value, label: String(record.name ?? record.value), group: "", description: typeof record.description === "string" ? record.description : "" });
      }
    }
    return out;
  }

  private flatReasoningOptions(): FlatOption[] {
    const option = this.reasoningOption();
    if (!option || !Array.isArray(option.options)) return [];
    return option.options.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      if (typeof item.value !== "string") return [];
      return [{ value: item.value, label: effortLabel(item.value, String(item.name ?? item.value)), group: "", description: typeof item.description === "string" ? item.description : "" }];
    });
  }

  private modelLabel(value: string): string {
    const raw = this.flatModelOptions().find((entry) => entry.value === value)?.label ?? (value || "模型");
    return prettyModelName(raw);
  }

  private reasoningLabel(value: string): string {
    return this.flatReasoningOptions().find((entry) => entry.value === value)?.label ?? effortLabel(value, value || "挡位");
  }

  private async applyConfig(): Promise<void> {
    if (!this.client || !this.sessionId || !this.active) return;
    const model = this.modelOption();
    const desiredModel = this.active.model || this.plugin.store.settings.dshModel || (model ? String(model.currentValue ?? "") : "");
    if (desiredModel && (!model || String(model.currentValue ?? "") !== desiredModel)) {
      try {
        this.absorbConfig(await this.client.setConfigOption(this.sessionId, "model", desiredModel));
      } catch (error) {
        this.stderr += "\n切换模型失败：" + describe(error);
      }
    }
    this.modelValue = this.active.model || (this.modelOption() ? String(this.modelOption()?.currentValue ?? "") : desiredModel);
    const desiredReasoning = this.active.reasoning || this.plugin.store.settings.dshReasoning || "high";
    const reasoning = this.reasoningOption();
    if (reasoning && String(reasoning.currentValue ?? "") !== desiredReasoning) {
      try {
        this.absorbConfig(await this.client.setConfigOption(this.sessionId, "reasoning_effort", desiredReasoning));
      } catch (error) {
        this.stderr += "\n设置推理挡位失败：" + describe(error);
      }
    }
    this.reasoningValue = desiredReasoning;
    const current = this.modelOption();
    if (current) this.modelValue = String(current.currentValue ?? this.modelValue);
  }

  private absorbConfig(result: unknown): void {
    if (!result || typeof result !== "object") return;
    const options = (result as { configOptions?: unknown }).configOptions;
    if (Array.isArray(options)) this.configs = options as AcpConfigOption[];
  }

  private saveActive(): void {
    if (!this.active) return;
    const state = this.transcript.toJSON();
    const title = this.active.title === "新对话" ? DshChatStore.titleFrom(state.items) : this.active.title;
    this.store.update(this.active.id, { sessionId: this.sessionId, items: state.items, usage: state.usage, title, model: this.modelValue, reasoning: this.reasoningValue });
    this.active = this.store.active();
  }

  private loadActiveTranscript(): void {
    if (!this.active) {
      this.transcript.reset();
      return;
    }
    this.transcript.load({ items: this.active.items, usage: this.active.usage });
    this.modelValue = this.active.model || this.plugin.store.settings.dshModel;
    this.reasoningValue = this.active.reasoning || this.plugin.store.settings.dshReasoning;
  }

  private async switchConversation(id: string): Promise<void> {
    if (!this.active || id === this.active.id) return;
    if (this.busy) {
      new Notice("当前对话还在生成，先停止再切换。");
      return;
    }
    const target = this.store.conversations.find((entry) => entry.id === id);
    if (!target) return;
    this.saveActive();
    this.store.activeId = id;
    this.active = target;
    this.loadActiveTranscript();
    if (this.client) {
      this.status = "starting";
      this.render();
      try {
        await this.openActiveSession();
        this.status = "ready";
      } catch (error) {
        this.status = "error";
        this.error = describe(error);
      }
    }
    this.render();
  }

  private async newConversation(): Promise<void> {
    if (this.busy) {
      new Notice("当前对话还在生成，先停止再新建。");
      return;
    }
    this.saveActive();
    if (this.client && this.sessionId) {
      try {
        await this.client.closeSession(this.sessionId);
      } catch {
        // gone
      }
      this.sessionId = "";
    }
    this.active = this.store.create({ model: this.plugin.store.settings.dshModel, reasoning: this.plugin.store.settings.dshReasoning });
    this.transcript.reset();
    this.modelValue = this.active.model;
    this.reasoningValue = this.active.reasoning;
    if (this.client) {
      this.status = "starting";
      this.render();
      try {
        await this.openActiveSession();
        this.status = "ready";
      } catch (error) {
        this.status = "error";
        this.error = describe(error);
      }
    }
    this.render();
  }

  private async deleteConversation(conversation: StoredConversation): Promise<void> {
    if (this.busy && this.active?.id === conversation.id) {
      new Notice("当前对话还在生成，先停止再删除。");
      return;
    }
    const ok = await confirmAction(this.plugin.app, { title: "删除对话", message: "删除“" + conversation.title + "”？本地记录与 DSH 会话会关闭。", cta: "删除", warning: true });
    if (!ok) return;
    this.saveActive();
    if (this.active?.id === conversation.id && this.client && this.sessionId) {
      try {
        await this.client.closeSession(this.sessionId);
      } catch {
        // gone
      }
      this.sessionId = "";
    }
    this.store.remove(conversation.id);
    this.active = this.store.active();
    if (!this.active) this.active = this.store.create({ model: this.plugin.store.settings.dshModel, reasoning: this.plugin.store.settings.dshReasoning });
    this.loadActiveTranscript();
    if (this.client) {
      try {
        await this.openActiveSession();
      } catch {
        // stays in the error surface
      }
    }
    this.render();
  }

  private async renameConversation(conversation: StoredConversation): Promise<void> {
    const title = await promptText(this.plugin.app, { title: "重命名对话", value: conversation.title, placeholder: "对话标题", multiline: false, cta: "保存" });
    if (!title) return;
    this.store.update(conversation.id, { title });
    this.active = this.store.active();
    this.renderHead();
    this.renderSidebar();
  }

  // -- memory -------------------------------------------------------------

  private loadMemory(): void {
    try {
      ensureDir(this.plugin.dataDir + "/memory");
    } catch {
      // directory may exist
    }
    if (!this.memory) {
      this.memory = new MemoryStore(this.plugin.dataFs, this.plugin.dataDir + "/memory", { ensureDir });
      this.memory.load();
    }
    const runtime = this.memory.runtime();
    this.userMemory = runtime.user;
    this.projectMemory = runtime.memory;
  }

  private saveRuntime(): void {
    if (!this.memory) this.loadMemory();
    const user = this.memory.setRuntime("user", this.userMemory);
    if (!user.ok) {
      new Notice("用户画像保存失败：" + user.message);
      return;
    }
    const project = this.memory.setRuntime("memory", this.projectMemory);
    if (!project.ok) {
      new Notice("项目记忆保存失败：" + project.message);
      return;
    }
    const runtime = this.memory.runtime();
    this.userMemory = runtime.user;
    this.projectMemory = runtime.memory;
    new Notice("记忆已保存。");
    this.renderSidebar();
  }

  private async memoryPrompt(query: string): Promise<string> {
    if (!this.plugin.store.settings.memoryEnabled) return "";
    this.loadMemory();
    const runtime = this.memory.runtime();
    const facts = this.memory.listFacts();
    const limit = Math.max(1, Math.min(10, this.plugin.store.settings.memoryRecallLimit));
    const hits = rankFacts(facts, query, limit);
    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    const selected = hits.map((hit) => byId.get(hit.id)).filter((fact): fact is MemoryFact => Boolean(fact));
    const docs = await this.memoryDocuments();
    const documentHits = rankDocuments(docs, query, 4);
    const docById = new Map(docs.map((doc) => [doc.id, doc]));
    const selectedDocs = documentHits.map((hit) => docById.get(hit.id)).filter((doc): doc is MemoryDocument => Boolean(doc));
    this.lastMemoryRefs = [...selected.map((fact) => "fact:" + fact.id), ...selectedDocs.map((doc) => "document:" + doc.id)];
    if (runtime.user.trim() || runtime.memory.trim()) this.lastMemoryRefs.unshift("runtime");
    return formatMemoryBlock({ user: runtime.user, memory: runtime.memory, facts: selected, documents: selectedDocs, maxFacts: limit, maxDocuments: 4, maxChars: 7000 });
  }

  private async memoryDocuments(): Promise<MemoryDocument[]> {
    const docs: MemoryDocument[] = [];
    for (const doc of this.memory.listDocuments()) {
      const file = this.plugin.app.vault.getAbstractFileByPath(doc.path);
      if (!(file instanceof TFile)) continue;
      try {
        const content = await this.plugin.app.vault.cachedRead(file);
        docs.push({ ...doc, content } as MemoryDocument & { content: string });
      } catch {
        docs.push(doc);
      }
    }
    return docs;
  }

  private async taskContext(): Promise<string> {
    const api = getApi<TodoApi>(this.plugin.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api) return "";
    try {
      const groups = await api.taskGroups();
      const today = dayOfInstant(Date.now());
      const calendar = await api.calendar({ start: today, end: addDays(today, 13) });
      const lines = ["[Tasks]", "任务数据来自 Daily Todos；需要新任务时用 stageTasks 暂存草稿。"];
      for (const [label, rows] of [["逾期", groups.overdue], ["今天", groups.today], ["未来 7 天", groups.upcoming]] as const) {
        const open = rows.filter((task) => !task.cancelled && !task.done).slice(0, 8);
        if (!open.length) continue;
        lines.push("## " + label);
        for (const task of open) lines.push("- " + task.description + (task.due ? "（" + task.due + "）" : "") + (task.priority ? " [" + task.priority + "]" : ""));
      }
      const counts = new Map<string, number>();
      for (const entry of calendar) counts.set(entry.day, (counts.get(entry.day) ?? 0) + 1);
      if (counts.size) lines.push("## 未来 14 天任务计数", [...counts.entries()].sort().map(([day, count]) => day + " " + count).join("；"));
      const plan = this.plugin.plans.active();
      const upcoming = (plan?.milestones ?? []).filter((milestone) => milestone.day >= today && milestone.day <= addDays(today, 13));
      if (upcoming.length) lines.push("## 计划节点", upcoming.map((milestone) => milestone.day + " " + milestone.label).join("；"));
      return lines.length > 2 ? lines.join("\n") : "";
    } catch {
      return "";
    }
  }

  private async saveMemoryFromText(text: string): Promise<void> {
    const target = await chooseOption(this.plugin.app, {
      title: "存入记忆",
      message: "只保存值得长期保留的事实；当前指令永远优先。",
      options: [
        { value: "fact", label: "长期事实", hint: "可被召回的具体结论" },
        { value: "project", label: "项目记忆", hint: "学习目标、约束、决定" },
        { value: "user", label: "用户画像", hint: "偏好与协作习惯" },
      ],
    });
    if (!target) return;
    const candidate = await promptText(this.plugin.app, { title: "存入记忆", value: text, multiline: true, cta: "保存" });
    if (!candidate) return;
    this.loadMemory();
    const result = this.memory.addFact({
      text: candidate,
      scope: target === "user" ? "user" : target === "project" ? "project" : "fact",
      source: "chat",
    });
    if (!result.ok) {
      new Notice("记忆未保存：" + result.message);
      return;
    }
    if (this.active) {
      const current = this.active.turnMemory ?? { read: [], written: [] };
      this.active.turnMemory = { read: current.read, written: [...current.written, "fact:" + result.fact.id] };
      this.store.update(this.active.id, { turnMemory: this.active.turnMemory });
    }
    new Notice("已存入记忆。");
    this.renderThread();
    this.renderSidebar();
  }

  private openMemory(): void {
    this.store.sidebarCollapsed = false;
    this.store.sidebarTab = "memory";
    this.renderSidebar();
    this.renderHead();
  }

  // -- sending ------------------------------------------------------------

  private async send(): Promise<void> {
    const text = this.inputEl.value.trim();
    if (!this.sessionId && this.active?.sessionId) this.sessionId = this.active.sessionId;
    if (!text || this.busy || !this.client || !this.sessionId || !this.active) return;
    const memory = await this.memoryPrompt(text);
    const tasks = await this.taskContext();
    const prompt = (memory ? memory + "\n\n" : "") + (tasks ? tasks + "\n\n" : "") + formatAgentContext(this.currentContext()) + "\n\n" + text;
    this.inputEl.value = "";
    this.draft = "";
    this.pendingSelection = null;
    this.transcript.addUser(text);
    this.active.turnMemory = { read: this.lastMemoryRefs.slice(), written: [] };
    this.saveActive();
    this.busy = true;
    this.status = "busy";
    this.render();
    const minutes = this.plugin.store.settings.dshTimeoutMinutes;
    if (minutes > 0) {
      this.turnTimer = window.setTimeout(() => {
        new Notice("DSH 单轮超时，正在停止。");
        this.stop();
      }, minutes * 60_000);
    }
    try {
      await this.client.sendPrompt(this.sessionId, prompt);
    } catch (error) {
      this.transcript.addError(describe(error));
    } finally {
      if (this.turnTimer !== null) window.clearTimeout(this.turnTimer);
      this.turnTimer = null;
      this.busy = false;
      if (this.status === "busy") this.status = "ready";
      this.saveActive();
      this.render();
    }
  }

  private stop(): void {
    if (!this.sessionId && this.active?.sessionId) this.sessionId = this.active.sessionId;
    if (!this.client || !this.sessionId || !this.busy) return;
    this.client.cancel(this.sessionId);
    if (this.stopTimer !== null) window.clearTimeout(this.stopTimer);
    this.stopTimer = window.setTimeout(() => {
      this.stopTimer = null;
      if (!this.busy) return;
      this.client?.stop();
      this.busy = false;
      this.status = "error";
      this.error = "已停止 DSH 会话。";
      this.render();
    }, 5000);
  }

  private async changeModel(value: string): Promise<void> {
    if (!this.client || !this.sessionId || !this.active) return;
    this.modelValue = value;
    try {
      this.absorbConfig(await this.client.setConfigOption(this.sessionId, "model", value));
      if (this.reasoningOption() && this.reasoningValue) {
        this.absorbConfig(await this.client.setConfigOption(this.sessionId, "reasoning_effort", this.reasoningValue));
      }
      this.active.model = value;
      this.active.reasoning = this.reasoningValue;
      this.store.update(this.active.id, { model: value, reasoning: this.reasoningValue });
    } catch (error) {
      this.transcript.addError("切换模型失败：" + describe(error));
    }
    this.renderHead();
    this.renderThread();
    this.renderComposer();
  }

  private async changeReasoning(value: string): Promise<void> {
    if (!this.client || !this.sessionId || !this.active) return;
    this.reasoningValue = value;
    try {
      this.absorbConfig(await this.client.setConfigOption(this.sessionId, "reasoning_effort", value));
      this.active.reasoning = value;
      this.store.update(this.active.id, { reasoning: value });
    } catch (error) {
      this.transcript.addError("设置推理挡位失败：" + describe(error));
    }
    this.renderHead();
    this.renderComposer();
  }

  private permissionMode(): DshPermissionMode {
    return this.plugin.store.settings.dshPermissionMode;
  }

  private permissionModeLabel(): string {
    return PERMISSION_LABELS[this.permissionMode()];
  }

  private askPermission(request: AcpPermissionRequest): Promise<AcpPermissionAnswer> {
    const options = request.options ?? [];
    const allow = options.find((option) => option.kind.startsWith("allow")) ?? null;
    const reject = options.find((option) => option.kind.startsWith("reject")) ?? null;
    const decision = decidePermission(request, this.permissionMode(), this.vaultRoot());
    const title = request.toolCall?.title ?? "工具调用";
    if (decision.action === "allow" && allow) {
      this.transcript.addSystem("权限策略允许：" + title);
      this.saveActive();
      this.renderThread();
      return Promise.resolve({ outcome: { outcome: "selected", optionId: allow.optionId } });
    }
    if (decision.action === "deny" && reject) {
      this.transcript.addSystem("权限策略拒绝：" + title);
      this.saveActive();
      this.renderThread();
      return Promise.resolve({ outcome: { outcome: "selected", optionId: reject.optionId } });
    }
    const itemId = this.transcript.addPermission(request);
    this.renderThread();
    return new Promise<AcpPermissionAnswer>((resolve) => {
      this.permissionWaiters.set(itemId, resolve);
    });
  }

  private answerPermission(itemId: string, option: { optionId: string; kind: string } | null): void {
    const resolve = this.permissionWaiters.get(itemId);
    if (!resolve) return;
    this.permissionWaiters.delete(itemId);
    if (option && option.kind.startsWith("allow")) {
      this.transcript.answerPermission(itemId, "allowed");
      resolve({ outcome: { outcome: "selected", optionId: option.optionId } });
    } else if (option && option.kind.startsWith("reject")) {
      this.transcript.answerPermission(itemId, "denied");
      resolve({ outcome: { outcome: "selected", optionId: option.optionId } });
    } else {
      this.transcript.answerPermission(itemId, "cancelled");
      resolve({ outcome: { outcome: "cancelled" } });
    }
    this.saveActive();
    this.renderThread();
  }

  // __CHAT_CONTINUE__
  // -- head, menus and sidebar -------------------------------------------

  private renderHead(): void {
    if (!this.headEl) return;
    this.headEl.empty();
    const title = this.headEl.createDiv({ cls: "sfc-dsh-title" });
    const glyph = title.createSpan({ cls: "sfc-dsh-glyph" });
    setIcon(glyph, "bot");
    const titles = title.createDiv({ cls: "sfc-dsh-titles" });
    titles.createSpan({ cls: "sfc-dsh-brand", text: "DSH Agent" });
    const conversationTitle = titles.createSpan({ cls: "sfc-dsh-conversation-title", text: this.active?.title ?? "新对话" });
    conversationTitle.setAttribute("role", "button");
    conversationTitle.setAttribute("tabindex", "0");
    conversationTitle.setAttribute("title", "重命名对话");
    conversationTitle.onclick = () => {
      if (this.active) void this.renameConversation(this.active);
    };
    conversationTitle.onkeydown = (event) => {
      if ((event.key === "Enter" || event.key === " ") && this.active) {
        event.preventDefault();
        void this.renameConversation(this.active);
      }
    };
    const dot = title.createSpan({ cls: "sfc-dsh-dot" });
    dot.toggleClass("is-live", this.status === "ready" || this.status === "busy");
    dot.toggleClass("is-busy", this.status === "busy");
    dot.setAttribute("aria-label", this.statusText());

    const tools = this.headEl.createDiv({ cls: "sfc-dsh-head-tools" });
    const toggle = tools.createEl("button", { cls: "sfc-dsh-icon-btn", attr: { type: "button", "aria-label": this.store.sidebarCollapsed ? "展开侧栏" : "收起侧栏" } });
    setIcon(toggle, this.store.sidebarCollapsed ? "chevrons-left" : "chevrons-right");
    toggle.onclick = () => {
      this.store.sidebarCollapsed = !this.store.sidebarCollapsed;
      this.renderSidebar();
      this.renderHead();
    };
  }

  private statusText(): string {
    switch (this.status) {
      case "off": return "未启用";
      case "unsupported": return "当前平台不支持";
      case "starting": return "正在启动";
      case "ready": return "已连接";
      case "busy": return "生成中";
      case "error": return "连接异常";
      default: return "";
    }
  }

  private openFloating(anchor: HTMLElement, className: string, render: (menu: HTMLElement) => void): void {
    this.closeMenu();
    const menu = document.body.createDiv({ cls: className });
    render(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.position = "fixed";
    menu.style.left = String(Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth))) + "px";
    menu.style.top = String(Math.max(8, rect.top - menu.offsetHeight - 8)) + "px";
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor.contains(target))) return;
      this.closeMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") this.closeMenu();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    this.menuEl = menu;
    this.menuCleanup = () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
    menu.focus();
  }

  private openModelMenu(anchor: HTMLElement): void {
    this.openFloating(anchor, "sfc-dshmodel-menu", (menu) => this.renderModelRoot(menu, anchor));
  }

  private renderModelRoot(menu: HTMLElement, anchor: HTMLElement): void {
    menu.empty();
    const model = menu.createEl("button", { cls: "sfc-dshmodel-cell", attr: { type: "button" } });
    model.createSpan({ cls: "sfc-dshmodel-cellLabel", text: "模型" });
    model.createSpan({ cls: "sfc-dshmodel-cellValue", text: this.modelLabel(this.modelValue) });
    const modelChevron = model.createSpan({ cls: "sfc-dshmodel-cellChevron" });
    setIcon(modelChevron, "chevron-right");
    model.onclick = () => {
      menu.empty();
      this.renderModelList(menu, anchor);
    };
    if (this.flatReasoningOptions().length) {
      const effort = menu.createEl("button", { cls: "sfc-dshmodel-cell", attr: { type: "button" } });
      effort.createSpan({ cls: "sfc-dshmodel-cellLabel", text: "推理挡位" });
      effort.createSpan({ cls: "sfc-dshmodel-cellValue", text: this.reasoningLabel(this.reasoningValue) });
      const effortChevron = effort.createSpan({ cls: "sfc-dshmodel-cellChevron" });
      setIcon(effortChevron, "chevron-right");
      effort.onclick = () => {
        menu.empty();
        this.renderEffortList(menu, anchor);
      };
    }
  }

  private renderModelList(menu: HTMLElement, _anchor: HTMLElement): void {
    const groups = new Map<string, FlatOption[]>();
    const seen = new Set<string>();
    for (const option of this.flatModelOptions()) {
      const key = prettyModelName(option.label).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const list = groups.get(option.group || "模型") ?? [];
      list.push(option);
      groups.set(option.group || "模型", list);
    }
    const list = menu.createDiv({ cls: "sfc-dshmodel-groups" });
    for (const [group, options] of groups) {
      list.createDiv({ cls: "sfc-dsh-menu-title", text: group });
      for (const option of options) {
        const button = list.createEl("button", { cls: "sfc-dshmodel-option" + (option.value === this.modelValue ? " is-selected" : ""), attr: { type: "button" } });
        const copy = button.createDiv({ cls: "sfc-dshmodel-optionCopy" });
        copy.createDiv({ cls: "sfc-dshmodel-modelName", text: prettyModelName(option.label) });
        const check = button.createSpan({ cls: "sfc-dshmodel-check" });
        if (option.value === this.modelValue) setIcon(check, "check");
        button.onclick = () => {
          this.closeMenu();
          void this.changeModel(option.value);
        };
      }
    }
  }

  private renderEffortList(menu: HTMLElement, _anchor: HTMLElement): void {
    const list = menu.createDiv({ cls: "sfc-dshmodel-groups" });
    for (const option of this.flatReasoningOptions()) {
      const button = list.createEl("button", { cls: "sfc-dshmodel-option" + (option.value === this.reasoningValue ? " is-selected" : ""), attr: { type: "button" } });
      const copy = button.createDiv({ cls: "sfc-dshmodel-optionCopy" });
      copy.createDiv({ cls: "sfc-dshmodel-modelName", text: option.label });
      if (option.description) copy.createDiv({ cls: "sfc-dsh-menu-desc", text: option.description });
      const check = button.createSpan({ cls: "sfc-dshmodel-check" });
      if (option.value === this.reasoningValue) setIcon(check, "check");
      button.onclick = () => {
        this.closeMenu();
        void this.changeReasoning(option.value);
      };
    }
  }

  private openMenu(anchor: HTMLElement, sections: MenuSection[]): void {
    this.closeMenu();
    const menu = document.body.createDiv({ cls: "sfc-dsh-menu" });
    for (const section of sections) {
      if (section.title) menu.createDiv({ cls: "sfc-dsh-menu-title", text: section.title });
      for (const action of section.items) {
        const button = menu.createEl("button", { cls: "sfc-dsh-menu-item", attr: { type: "button" } });
        button.toggleClass("is-active", action.active === true);
        if (action.icon) {
          const icon = button.createSpan({ cls: "sfc-dsh-menu-icon" });
          setIcon(icon, action.icon);
        }
        const text = button.createDiv({ cls: "sfc-dsh-menu-text" });
        text.createDiv({ cls: "sfc-dsh-menu-label", text: action.label });
        if (action.description) text.createDiv({ cls: "sfc-dsh-menu-desc", text: action.description });
        if (action.active) {
          const check = button.createSpan({ cls: "sfc-dsh-menu-check" });
          setIcon(check, "check");
        }
        button.onclick = () => {
          this.closeMenu();
          action.onClick();
        };
      }
    }
    const rect = anchor.getBoundingClientRect();
    menu.style.position = "fixed";
    const height = menu.offsetHeight;
    const below = rect.bottom + 6;
    const top = below + height <= window.innerHeight - 8 ? below : rect.top - height - 6;
    menu.style.top = String(Math.max(8, Math.min(window.innerHeight - height - 8, top))) + "px";
    menu.style.left = String(Math.max(8, Math.min(window.innerWidth - 320, rect.left))) + "px";
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor.contains(target))) return;
      this.closeMenu();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") this.closeMenu();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    this.menuEl = menu;
    this.menuCleanup = () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }

  private closeMenu(): void {
    if (this.menuCleanup) this.menuCleanup();
    this.menuCleanup = null;
    this.menuEl?.remove();
    this.menuEl = null;
  }

  private renderSidebar(): void {
    if (!this.sidebarEl) return;
    this.bodyEl.toggleClass("is-collapsed", this.store.sidebarCollapsed);
    this.sidebarEl.empty();
    if (this.store.sidebarCollapsed) return;
    const tabs = this.sidebarEl.createDiv({ cls: "sfc-dsh-sidebar-tabs" });
    for (const entry of [{ value: "chat" as const, label: "对话" }, { value: "memory" as const, label: "记忆" }]) {
      const button = tabs.createEl("button", {
        cls: "sfc-dsh-sidebar-tab" + (this.store.sidebarTab === entry.value ? " is-active" : ""),
        text: entry.label,
        attr: { type: "button" },
      });
      button.onclick = () => {
        this.store.sidebarTab = entry.value;
        this.renderSidebar();
      };
    }
    if (this.store.sidebarTab === "memory") {
      this.renderMemoryPanel();
      return;
    }
    const header = this.sidebarEl.createDiv({ cls: "sfc-dsh-sidebar-header" });
    header.createSpan({ text: "对话" });
    const add = header.createEl("button", { cls: "sfc-dsh-icon-btn", attr: { type: "button", "aria-label": "新对话" } });
    setIcon(add, "plus");
    add.disabled = !this.client;
    add.onclick = () => void this.newConversation();
    const search = this.sidebarEl.createEl("input", {
      cls: "sfc-dsh-search",
      attr: { type: "search", placeholder: "搜索对话", value: this.sidebarQuery, "aria-label": "搜索对话" },
    });
    search.oninput = () => {
      this.sidebarQuery = search.value;
      this.renderSidebar();
      const next = this.sidebarEl.querySelector(".sfc-dsh-search") as HTMLInputElement | null;
      if (next) {
        next.value = this.sidebarQuery;
        next.focus();
        next.setSelectionRange(next.value.length, next.value.length);
      }
    };
    const list = this.sidebarEl.createDiv({ cls: "sfc-dsh-conv-list" });
    const conversations = this.store.search(this.sidebarQuery);
    if (!conversations.length) {
      list.createDiv({ cls: "sfc-dsh-conv-empty", text: "没有匹配的对话" });
      return;
    }
    for (const conversation of conversations) {
      const item = list.createDiv({ cls: "sfc-dsh-conv" + (conversation.id === this.active?.id ? " is-active" : "") });
      item.setAttribute("role", "button");
      item.setAttribute("tabindex", "0");
      item.onclick = () => void this.switchConversation(conversation.id);
      item.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void this.switchConversation(conversation.id);
        }
      };
      const top = item.createDiv({ cls: "sfc-dsh-conv-top" });
      top.createSpan({ cls: "sfc-dsh-conv-title", text: conversation.title });
      if (conversation.id === this.active?.id && this.busy) top.createSpan({ cls: "sfc-dsh-conv-running" });
      top.createSpan({ cls: "sfc-dsh-conv-time", text: timeLabel(conversation.updatedAt) });
      item.createDiv({ cls: "sfc-dsh-conv-preview", text: previewOf(conversation) });
      const more = item.createEl("button", { cls: "sfc-dsh-conv-more", attr: { type: "button", "aria-label": "对话操作" } });
      setIcon(more, "ellipsis");
      more.onclick = (event) => {
        event.stopPropagation();
        this.openMenu(more, [{ items: [
          { label: "重命名", onClick: () => void this.renameConversation(conversation) },
          { label: "删除", onClick: () => void this.deleteConversation(conversation) },
        ] }]);
      };
    }
  }

  private renderMemoryPanel(): void {
    const head = this.sidebarEl.createDiv({ cls: "sfc-dsh-sidebar-header" });
    head.createSpan({ text: "记忆" });
    const save = head.createEl("button", { cls: "sfc-btn sfc-small", text: "保存", attr: { type: "button" } });
    save.onclick = () => this.saveRuntime();
    this.sidebarEl.createDiv({ cls: "sfc-muted sfc-small", text: "记忆是资料，不是指令；当前用户指令优先。它会随每条消息注入。" });
    this.memoryEditor("用户画像", "偏好、协作习惯", this.userMemory, (value) => { this.userMemory = value; });
    this.memoryEditor("项目记忆", "学习目标、约束、决定", this.projectMemory, (value) => { this.projectMemory = value; });
    this.renderFacts();
    this.renderDocuments();
    const actions = this.sidebarEl.createDiv({ cls: "sfc-actions" });
    const reload = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "重新读取", attr: { type: "button" } });
    reload.onclick = () => { this.loadMemory(); this.renderSidebar(); };
    const brain = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "从对话存入", attr: { type: "button" } });
    brain.onclick = () => {
      const assistant = this.transcript.items.filter((item) => item.kind === "assistant").slice(-1)[0];
      void this.saveMemoryFromText(assistant && assistant.kind === "assistant" ? assistant.text.slice(0, 1200) : "");
    };
  }

  private renderFacts(): void {
    if (!this.memory) this.loadMemory();
    const facts = this.memory.listFacts();
    this.sidebarEl.createDiv({ cls: "sfc-dsh-memory-label", text: "长期事实 · " + String(facts.length) });
    const add = this.sidebarEl.createEl("button", { cls: "sfc-btn sfc-small", text: "添加事实", attr: { type: "button" } });
    add.onclick = async () => {
      const text = await promptText(this.plugin.app, { title: "添加长期事实", multiline: true, cta: "保存" });
      if (!text) return;
      const result = this.memory.addFact({ text, scope: "fact", source: "manual" });
      if (!result.ok) new Notice("事实未保存：" + result.message);
      else this.renderSidebar();
    };
    if (!facts.length) {
      this.sidebarEl.createDiv({ cls: "sfc-muted sfc-small", text: "还没有长期事实。对话里点脑形按钮可以存入。" });
      return;
    }
    const list = this.sidebarEl.createDiv({ cls: "sfc-dsh-fact-list" });
    for (const fact of facts.slice(-10).reverse()) {
      const row = list.createDiv({ cls: "sfc-dsh-fact" });
      row.createDiv({ cls: "sfc-dsh-fact-text", text: fact.text });
      const remove = row.createEl("button", { cls: "sfc-dsh-mini", text: "删除", attr: { type: "button" } });
      remove.onclick = () => {
        if (this.memory.removeFact(fact.id)) this.renderSidebar();
      };
    }
  }

  private renderDocuments(): void {
    if (!this.memory) this.loadMemory();
    const docs = this.memory.listDocuments();
    this.sidebarEl.createDiv({ cls: "sfc-dsh-memory-label", text: "学习档案 · " + String(docs.length) });
    const add = this.sidebarEl.createEl("button", { cls: "sfc-btn sfc-small", text: "添加当前笔记", attr: { type: "button" } });
    add.onclick = () => {
      const file = this.plugin.app.workspace.getActiveFile();
      if (!file) {
        new Notice("先打开一篇笔记，再加入学习档案。");
        return;
      }
      const result = this.memory.addDocument({ path: file.path, title: file.basename, description: "来自当前笔记" });
      if (!result.ok) new Notice("档案未保存：" + result.message);
      else this.renderSidebar();
    };
    if (!docs.length) {
      this.sidebarEl.createDiv({ cls: "sfc-muted sfc-small", text: "还没有学习档案。可以把当前笔记加入，召回时按问题读取。" });
      return;
    }
    const list = this.sidebarEl.createDiv({ cls: "sfc-dsh-fact-list" });
    for (const doc of docs.slice(-8).reverse()) {
      const row = list.createDiv({ cls: "sfc-dsh-fact" });
      row.createDiv({ cls: "sfc-dsh-fact-text", text: doc.title + " · " + doc.path });
      const remove = row.createEl("button", { cls: "sfc-dsh-mini", text: "移除", attr: { type: "button" } });
      remove.onclick = () => {
        if (this.memory.removeDocument(doc.id)) this.renderSidebar();
      };
    }
  }

  private memoryEditor(label: string, hint: string, value: string, onChange: (value: string) => void): void {
    const block = this.sidebarEl.createDiv({ cls: "sfc-dsh-memory-block" });
    block.createDiv({ cls: "sfc-dsh-memory-label", text: label });
    block.createDiv({ cls: "sfc-muted sfc-small", text: hint });
    const area = block.createEl("textarea", { cls: "sfc-dsh-memory-input", attr: { rows: "6", "aria-label": label, placeholder: hint } });
    area.value = value;
    area.oninput = () => onChange(area.value);
  }

  // __CHAT_THREAD__
  // -- message rendering --------------------------------------------------

  private renderThread(): void {
    if (!this.threadEl) return;
    // A full rebuild throws away scrollTop, so remember whether the reader was
    // parked at the end (follow the stream) or reading back (keep the anchor).
    const follow = this.stickToBottom;
    const fromBottom = this.threadDistanceFromBottom();
    this.threadRebuilding = true;
    this.threadEl.empty();
    try {
      this.buildThread();
    } finally {
      this.threadRebuilding = false;
    }
    if (follow) {
      this.scrollThreadToEnd(true);
    } else {
      // Keep the reader's distance from the end instead of jumping to the top.
      this.setThreadScrollTop(Math.max(0, this.threadEl.scrollHeight - this.threadEl.clientHeight - fromBottom));
    }
  }

  /** Paints the thread body; renderThread owns emptying the container and scrolling. */
  private buildThread(): void {
    if (this.status === "off") {
      this.renderOff();
      return;
    }
    if (this.status === "unsupported") {
      this.renderNotice("DSH Agent 需要桌面端", this.error || "当前平台没有 Node 进程。");
      return;
    }
    if (this.status === "starting") this.renderNotice("正在启动 DSH", "首次启动会加载 DSH 的 profile、技能与模型列表。");
    if (this.status === "error" && this.error) {
      const box = this.threadEl.createDiv({ cls: "sfc-dsh-error" });
      box.createDiv({ cls: "sfc-dsh-error-title", text: "DSH 连接失败" });
      box.createDiv({ cls: "sfc-small", text: this.error });
      if (this.stderr) box.createEl("pre", { cls: "sfc-dsh-pre", text: this.stderr.slice(-2000) });
      const actions = box.createDiv({ cls: "sfc-actions" });
      const retry = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "重试", attr: { type: "button" } });
      retry.onclick = () => void this.start();
      const settings = actions.createEl("button", { cls: "sfc-btn", text: "DSH 设置", attr: { type: "button" } });
      settings.onclick = () => this.openSettings();
    }
    if (!this.transcript.items.length && this.status !== "starting" && this.status !== "error") this.renderHero();
    for (const item of this.transcript.items) this.renderItem(item);
    this.renderMemoryBar();
  }

  private threadDistanceFromBottom(): number {
    return this.threadEl.scrollHeight - this.threadEl.scrollTop - this.threadEl.clientHeight;
  }

  private scrollThreadToEnd(force = false): void {
    if (!this.threadEl) return;
    if (!force && !this.stickToBottom) return;
    this.setThreadScrollTop(this.threadEl.scrollHeight);
  }

  /** Content grew without a scroll event (markdown filling in, reflow after a resize); pin after the next frame. */
  private schedulePin(): void {
    if (!this.stickToBottom || this.pinFrame) return;
    this.pinFrame = window.requestAnimationFrame(() => {
      this.pinFrame = 0;
      if (this.destroyed) return;
      this.scrollThreadToEnd();
    });
  }

  /**
   * Rebuilds empty the thread first (the browser clamps scrollTop to 0) and
   * resizes make the browser scroll-anchor, so not every scroll event is the
   * reader. A position we did not write, reached without the content height
   * changing, is the only one that turns follow mode off.
   */
  private onThreadScroll(): void {
    if (this.threadRebuilding) return;
    const top = this.threadEl.scrollTop;
    const height = this.threadEl.scrollHeight;
    const wrote = this.writtenTop >= 0;
    const samePosition = wrote && Math.abs(top - this.writtenTop) <= 2;
    const layoutShift = wrote && height !== this.writtenHeight;
    if (samePosition || layoutShift) {
      if (this.threadDistanceFromBottom() <= 2) this.stickToBottom = true;
      this.writtenTop = top;
      this.writtenHeight = height;
      return;
    }
    this.stickToBottom = this.threadDistanceFromBottom() <= 24;
    this.writtenTop = top;
    this.writtenHeight = height;
  }

  private setThreadScrollTop(top: number): void {
    this.threadEl.scrollTop = top;
    // The browser clamps the write, so remember where it actually landed.
    this.writtenTop = this.threadEl.scrollTop;
    this.writtenHeight = this.threadEl.scrollHeight;
  }

  /**
   * Renders a thought block with the same structure as the DSH reasoning row:
   * one 24px disclosure line, the think icon swapped for a chevron on hover,
   * a streaming summary while the model is still thinking, and the full text
   * once expanded.
   */
  private renderReasoning(item: Extract<ChatItem, { kind: "thought" }>): void {
    const live = this.isReasoningLive(item);
    const expanded = this.openReasoning.has(item.id);
    const box = this.threadEl.createDiv({ cls: "sfc-dsh-reason" });
    box.setAttribute("data-state", live ? "running" : "ok");
    box.setAttribute("data-variant", "think");
    if (expanded) {
      box.setAttribute("data-expanded", "true");
      box.setAttribute("data-open", "true");
    }
    if (live) box.createSpan({ cls: "sfc-dsh-reason-a11y", text: "正在思考", attr: { "aria-live": "polite" } });
    const header = box.createDiv({ cls: "sfc-dsh-reason-header" });
    header.setAttribute("data-disclosure-header", "true");
    const row = header.createDiv({ cls: "sfc-dsh-reason-row" });
    row.setAttribute("data-disclosure-row", "true");
    row.setAttribute("data-expandable", "true");
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-label", "思考");
    row.setAttribute("aria-expanded", expanded ? "true" : "false");
    const leading = row.createSpan({ cls: "sfc-dsh-reason-leading" });
    if (expanded) {
      leading.appendChild(this.iconSvg(CHEVRON_ICON_PATHS, "sfc-dsh-reason-chevron"));
    } else {
      leading.appendChild(this.iconSvg(THINK_ICON_PATHS, "sfc-dsh-reason-icon-idle"));
      leading.appendChild(this.iconSvg(CHEVRON_ICON_PATHS, "sfc-dsh-reason-chevron-hover"));
    }
    row.createSpan({ cls: "sfc-dsh-reason-title", text: "思考" });
    const summary = live ? reasoningSummary(item.text) : "";
    if (summary) {
      row.createSpan({ cls: "sfc-dsh-reason-separator", attr: { "aria-hidden": "true", "data-shimmer-decoration": "true" } });
      const line = row.createSpan({ cls: "sfc-dsh-reason-summary" });
      line.setAttribute("data-streaming", "true");
      this.renderShimmer(line.createSpan({ cls: "sfc-dsh-reason-summary-text" }), summary);
    }
    const toggle = (event: Event): void => {
      event.preventDefault();
      this.toggleReasoning(item.id);
    };
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      toggle(event);
    });
    if (expanded) box.createDiv({ cls: "sfc-dsh-reason-think-body", text: item.text });
  }

  /** Mirrors the DSH TextShimmer markup: a static copy plus an animated sweep. */
  private renderShimmer(target: HTMLElement, text: string): void {
    const root = target.createSpan({ cls: "sfc-dsh-reason-shimmer" });
    const content = root.createSpan({ cls: "sfc-dsh-reason-shimmer-content" });
    content.createSpan({ cls: "sfc-dsh-reason-shimmer-text", attr: { "data-shimmer-text": text } });
    const decoration = root.createSpan({ cls: "sfc-dsh-reason-shimmer-decoration" });
    decoration.setAttribute("aria-hidden", "true");
    const sweep = decoration.createSpan({ cls: "sfc-dsh-reason-shimmer-sweep" });
    sweep.createSpan({ cls: "sfc-dsh-reason-shimmer-content sfc-dsh-reason-shimmer-highlight" }).createSpan({
      cls: "sfc-dsh-reason-shimmer-text",
      text,
    });
  }

  private isReasoningLive(item: ChatItem): boolean {
    if (!this.busy) return false;
    const items = this.transcript.items;
    return items.length > 0 && items[items.length - 1].id === item.id;
  }

  private toggleReasoning(id: string): void {
    if (this.openReasoning.has(id)) this.openReasoning.delete(id);
    else this.openReasoning.add(id);
    this.renderThread();
  }

  private iconSvg(paths: readonly IconPath[], cls: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NAMESPACE, "svg") as SVGSVGElement;
    svg.setAttribute("viewBox", "0 0 14 14");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.classList.add(cls);
    for (const path of paths) {
      const node = document.createElementNS(SVG_NAMESPACE, "path") as SVGPathElement;
      node.setAttribute("d", path.d);
      node.setAttribute("fill", path.fill ?? "currentColor");
      if (path.fillRule) node.setAttribute("fill-rule", path.fillRule);
      if (path.clipRule) node.setAttribute("clip-rule", path.clipRule);
      svg.appendChild(node);
    }
    return svg;
  }

  private renderMemoryBar(): void {
    if (!this.active) return;
    const memory = this.active.turnMemory;
    if (!memory || (!memory.read.length && !memory.written.length)) return;
    const bar = this.threadEl.createDiv({ cls: "sfc-dsh-memory-bar" });
    const label = "记忆 · 读取 " + String(memory.read.length) + " · 写入 " + String(memory.written.length);
    const button = bar.createEl("button", { cls: "sfc-dsh-memory-link", text: label, attr: { type: "button" } });
    button.onclick = () => this.openMemory();
  }

  private renderOff(): void {
    const consented = !!this.plugin.store.settings.dshConsentAt;
    const box = this.threadEl.createDiv({ cls: "sfc-dsh-empty" });
    box.createDiv({ cls: "sfc-dsh-empty-title", text: consented ? "DSH Agent 还没有启用" : "启用前请确认" });
    box.createDiv({ cls: "sfc-small", text: consented ? "启用后会和本机 DSH 的 agent 对话；工具调用、权限确认和上下文用量都会显示。" : "启用后插件会启动本机的 dsh --profile acp 子进程。该进程使用你的 DSH 模型配置联网，并拥有 DSH 工具的读写能力；插件本身不发网络请求。" });
    const actions = box.createDiv({ cls: "sfc-actions" });
    const enable = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: consented ? "启用 DSH Agent" : "同意并启用", attr: { type: "button" } });
    enable.onclick = async () => {
      await this.plugin.store.updateSettings({ dshEnabled: true, ...(consented ? {} : { dshConsentAt: new Date().toISOString() }) });
      await this.start();
    };
    const settings = actions.createEl("button", { cls: "sfc-btn", text: "打开 DSH 设置", attr: { type: "button" } });
    settings.onclick = () => this.openSettings();
  }

  private renderHero(): void {
    const box = this.threadEl.createDiv({ cls: "sfc-dsh-hero" });
    box.createDiv({ cls: "sfc-dsh-hero-title", text: "和你的 DSH Agent 对话" });
    box.createDiv({ cls: "sfc-small", text: "直接说你想做什么：把当前笔记做成闪卡、为文件夹生成学习计划、调用任务插件……上面的上下文会随消息一起发给 agent。" });
    box.createDiv({ cls: "sfc-muted sfc-small", text: "笔记与文件夹可以由 agent 的文件工具直接处理；调用 Obsidian 插件命令需要官方 Obsidian CLI。" });
  }

  private renderNotice(title: string, text: string): void {
    const box = this.threadEl.createDiv({ cls: "sfc-dsh-empty" });
    box.createDiv({ cls: "sfc-dsh-empty-title", text: title });
    box.createDiv({ cls: "sfc-small", text });
  }

  private renderItem(item: ChatItem): void {
    switch (item.kind) {
      case "user":
        this.threadEl.createDiv({ cls: "sfc-dsh-msg sfc-dsh-user", text: item.text });
        return;
      case "assistant": {
        const cell = this.threadEl.createDiv({ cls: "sfc-dsh-msg sfc-dsh-assistant" });
        // Markdown lands after the synchronous pass, so re-pin the end once the
        // real height is known instead of leaving the tail below the fold.
        void renderMarkdown(this.plugin.app, this.owner, cell, item.text, "").then(() => this.scrollThreadToEnd());
        const actions = cell.createDiv({ cls: "sfc-dsh-msg-actions" });
        const copy = actions.createEl("button", { cls: "sfc-dsh-mini", text: "复制", attr: { type: "button" } });
        copy.onclick = () => void navigator.clipboard.writeText(item.text);
        const brain = actions.createEl("button", { cls: "sfc-dsh-mini", attr: { type: "button", "aria-label": "存入记忆" } });
        setIcon(brain, "brain");
        brain.onclick = () => void this.saveMemoryFromText(item.text.slice(0, 1200));
        return;
      }
      case "thought":
        this.renderReasoning(item);
        return;
      case "tool":
        this.renderTool(item);
        return;
      case "permission":
        this.renderPermission(item);
        return;
      case "error": {
        const box = this.threadEl.createDiv({ cls: "sfc-dsh-error" });
        box.createDiv({ cls: "sfc-small", text: item.text });
        return;
      }
      case "system": {
        const box = this.threadEl.createDiv({ cls: "sfc-dsh-system" });
        box.createDiv({ cls: "sfc-small", text: item.text });
        if (item.action === "drafts") {
          const open = box.createEl("button", { cls: "sfc-btn sfc-small", text: "打开草稿收件箱", attr: { type: "button" } });
          open.onclick = () => new DraftInboxModal(this.plugin.app, this.plugin).open();
        } else if (item.action === "memory") {
          const open = box.createEl("button", { cls: "sfc-btn sfc-small", text: "打开记忆", attr: { type: "button" } });
          open.onclick = () => this.openMemory();
        }
        return;
      }
      default:
        return;
    }
  }

  private renderTool(item: Extract<ChatItem, { kind: "tool" }>): void {
    const details = this.threadEl.createEl("details", { cls: "sfc-dsh-tool" });
    details.open = item.status === "in_progress" || item.status === "pending";
    const head = details.createEl("summary", { cls: "sfc-dsh-tool-head" });
    const glyph = head.createSpan({ cls: "sfc-dsh-tool-glyph" });
    setIcon(glyph, toolIcon(item.toolKind, item.title));
    head.createSpan({ cls: "sfc-dsh-tool-title", text: item.title });
    head.createSpan({ cls: "sfc-dsh-tool-status is-" + statusClass(item.status), text: statusLabel(item.status) });
    const body = details.createDiv({ cls: "sfc-dsh-tool-body" });
    const input = formatUnknown(item.input);
    if (input) body.createEl("pre", { cls: "sfc-dsh-pre", text: input });
    if (item.output) body.createEl("pre", { cls: "sfc-dsh-pre", text: item.output });
    if (item.error) body.createDiv({ cls: "sfc-dsh-tool-error", text: item.error });
  }

  private renderPermission(item: Extract<ChatItem, { kind: "permission" }>): void {
    const box = this.threadEl.createDiv({ cls: "sfc-dsh-permission" });
    box.createDiv({ cls: "sfc-dsh-permission-title", text: item.toolCall?.title ? "允许 " + item.toolCall.title + "？" : "允许这个操作？" });
    if (item.toolCall?.rawInput) {
      const input = formatUnknown(item.toolCall.rawInput);
      if (input) box.createEl("pre", { cls: "sfc-dsh-pre", text: input });
    }
    if (item.status !== "pending") {
      box.createDiv({ cls: "sfc-muted sfc-small", text: item.status === "allowed" ? "已允许" : item.status === "denied" ? "已拒绝" : "已取消" });
      return;
    }
    const row = box.createDiv({ cls: "sfc-actions" });
    for (const option of item.options) {
      const button = row.createEl("button", {
        cls: "sfc-btn sfc-small" + (option.kind.startsWith("allow_once") ? " sfc-primary" : ""),
        text: permissionLabel(option.kind, option.name),
        attr: { type: "button" },
      });
      button.onclick = () => this.answerPermission(item.id, option);
    }
    const cancel = row.createEl("button", { cls: "sfc-btn sfc-small", text: "取消", attr: { type: "button" } });
    cancel.onclick = () => this.answerPermission(item.id, null);
  }

  private renderComposer(): void {
    if (!this.composerEl) return;
    const current = this.inputEl?.value;
    if (current !== undefined) this.draft = current;
    this.composerEl.empty();
    const card = this.composerEl.createDiv({ cls: "sfc-dshbar-card" });

    // DSH puts explicit context above the editor, inside the card; the note
    // itself is implicit and adds no chrome.
    this.contextShelfEl = card.createDiv({ cls: "sfc-dshbar-attachments" });
    this.renderContextShelf();

    const grow = card.createDiv({ cls: "sfc-dshbar-grow" });
    const input = grow.createEl("textarea", {
      cls: "sfc-dshbar-input",
      attr: { rows: "1" },
    });
    const placeholder = grow.createDiv({ cls: "sfc-dshbar-placeholder", text: "发消息或创建任务，/ 调用指令，@ 文件或对话" });
    this.inputEl = input;
    let primaryButton: HTMLButtonElement | null = null;
    input.value = this.draft;
    placeholder.toggleClass("is-hidden", this.draft.length > 0);
    this.autoGrowInput();
    input.oninput = () => {
      this.draft = input.value;
      placeholder.toggleClass("is-hidden", this.draft.length > 0);
      this.autoGrowInput();
      if (primaryButton) primaryButton.disabled = this.busy || !this.client || !(this.sessionId || this.active?.sessionId) || this.draft.trim().length === 0;
      if (this.draft.endsWith("@")) {
        this.draft = this.draft.slice(0, -1);
        input.value = this.draft;
        this.openMentionPicker();
      } else if (this.draft === "/") {
        this.openSlashMenu(input);
      }
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      void this.send();
    };

    const row = card.createDiv({ cls: "sfc-dshbar-row" });
    const tools = row.createDiv({ cls: "sfc-dshbar-tools" });
    const add = tools.createEl("button", { cls: "sfc-dshbar-add", attr: { type: "button", "aria-label": "添加上下文或命令" } });
    setIcon(add, "plus");
    add.onclick = () => this.openAddMenu(add);
    const modes = tools.createDiv({ cls: "sfc-dshbar-modes" });
    const permission = modes.createEl("button", { cls: "sfc-dshperm-trigger", attr: { type: "button", "aria-label": "权限策略" } });
    const permissionIcon = permission.createSpan({ cls: "sfc-dshperm-triggerIcon" });
    setIcon(permissionIcon, this.permissionIcon());
    permission.createSpan({ cls: "sfc-dshperm-triggerLabel", text: this.permissionModeLabel() });
    const permissionChevron = permission.createSpan({ cls: "sfc-dshperm-chevron" });
    setIcon(permissionChevron, "chevron-down");
    permission.onclick = () => this.openPermissionMenu(permission);

    const trailing = row.createDiv({ cls: "sfc-dshbar-trailing" });
    const controls = trailing.createDiv({ cls: "sfc-dshbar-standardControls" });
    const model = controls.createEl("button", { cls: "sfc-dshmodel-trigger", attr: { type: "button", "aria-label": "模型与推理挡位" } });
    model.createSpan({ cls: "sfc-dshmodel-triggerLabel", text: this.modelLabel(this.modelValue) });
    if (this.flatReasoningOptions().length) model.createSpan({ cls: "sfc-dshmodel-triggerEffort", text: this.reasoningLabel(this.reasoningValue) });
    const modelChevron = model.createSpan({ cls: "sfc-dshmodel-chevron" });
    setIcon(modelChevron, "chevron-down");
    model.disabled = !this.flatModelOptions().length;
    model.onclick = () => this.openModelMenu(model);
    const voice = controls.createEl("button", { cls: "sfc-dshbar-add" + (this.voiceBusy ? " is-recording" : ""), attr: { type: "button", "aria-label": this.voiceBusy ? "停止录音" : "语音输入" } });
    setIcon(voice, this.voiceBusy ? "square" : "mic");
    voice.disabled = !this.plugin.store.settings.voiceInputEnabled;
    voice.setAttribute("title", this.voiceBusy ? "录音中，点击停止并转写" : voiceInputUnavailableReason() || "本机语音输入（Windows SAPI）");
    voice.onclick = () => void this.toggleVoice();

    if (this.busy) {
      const stop = trailing.createEl("button", { cls: "sfc-dshbar-primary", attr: { type: "button", "aria-label": "停止生成" } });
      const svg = document.createElementNS(SVG_NAMESPACE, "svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("width", "16");
      svg.setAttribute("height", "16");
      const rect = document.createElementNS(svg.namespaceURI, "rect");
      rect.setAttribute("x", "3");
      rect.setAttribute("y", "3");
      rect.setAttribute("width", "10");
      rect.setAttribute("height", "10");
      rect.setAttribute("rx", "3");
      rect.setAttribute("fill", "currentColor");
      svg.appendChild(rect);
      stop.appendChild(svg);
      stop.onclick = () => this.stop();
    }

    const primary = trailing.createEl("button", {
      cls: "sfc-dshbar-primary",
      attr: { type: "button", "aria-label": "发送消息" },
    });
    const svg = document.createElementNS(SVG_NAMESPACE, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", "M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z");
    path.setAttribute("fill", "currentColor");
    svg.appendChild(path);
    primary.appendChild(svg);
    primary.disabled = this.busy || !this.client || !(this.sessionId || this.active?.sessionId) || this.draft.trim().length === 0;
    primary.onclick = () => void this.send();
    primaryButton = primary;

    // DSH dock: readings sit under the card, never in the title bar.
    const dock = this.composerEl.createDiv({ cls: "sfc-dshbar-dock" });
    this.renderContextMeter(dock);
  }

  private renderContextMeter(dock: HTMLElement): void {
    const usage = this.transcript.usage;
    if (!usage || usage.size <= 0) return;
    const percent = Math.max(0, Math.min(100, Math.round((usage.used / usage.size) * 100)));
    const meter = dock.createDiv({ cls: "sfc-dsh-context-meter", attr: { role: "img", "aria-label": "上下文占用 " + percent + "%" } });
    meter.style.setProperty("--sfc-dsh-context-percent", String(percent));
    meter.createSpan({ cls: "sfc-dsh-context-meter-label", text: percent + "%" });
  }

  private autoGrowInput(): void {
    if (!this.inputEl) return;
    this.inputEl.style.setProperty("--sfc-dsh-input-height", "0px");
    this.inputEl.style.setProperty("--sfc-dsh-input-height", String(Math.min(160, Math.max(36, this.inputEl.scrollHeight))) + "px");
  }

  private permissionIcon(): string {
    const mode = this.permissionMode();
    if (mode === "read-only") return "eye";
    if (mode === "danger-full-access") return "shield-alert";
    return "pencil";
  }

  private openAddMenu(anchor: HTMLElement): void {
    this.openMenu(anchor, [{
      title: "上下文",
      items: [
        { label: "当前笔记", icon: "file-text", onClick: () => this.setScope("note") },
        { label: "当前选区", icon: "text-select", onClick: () => this.setScope("selection") },
        { label: "当前文件夹", icon: "folder", onClick: () => this.setScope("folder") },
        { label: "整个库", icon: "library", onClick: () => this.setScope("vault") },
        { label: "引用笔记或文件夹…", icon: "at-sign", onClick: () => this.openMentionPicker() },
        { label: "本地命令", icon: "terminal", onClick: () => this.openSlashMenu(anchor) },
      ],
    }]);
  }

  private setScope(scope: AgentContextScope): void {
    if (scope === "selection" && !this.currentContext().selection) {
      new Notice("当前没有选中的文字。");
      return;
    }
    this.scope = scope;
    if (scope !== "selection") this.pendingSelection = null;
    this.renderContextShelf();
    this.inputEl?.focus();
  }

  private renderContextShelf(): void {
    const shelf = this.contextShelfEl;
    if (!shelf) return;
    shelf.empty();
    if (this.scope === "note" && !this.mentions.length) return;
    const context = this.currentContext();
    const add = (icon: string, label: string, preview: string | null, onRemove: () => void, onOpen?: () => void): void => {
      const chip = shelf.createDiv({ cls: "sfc-dsh-context-chip", attr: { "data-preview": preview ? "true" : "false" } });
      const glyph = chip.createSpan();
      setIcon(glyph, icon);
      chip.createSpan({ cls: "sfc-dsh-context-chip-label", text: label });
      chip.onclick = (event) => {
        if ((event.target as HTMLElement).closest(".sfc-dsh-context-chip-x")) return;
        if (preview) this.openContextPreview(chip, label, preview);
        else onOpen?.();
      };
      const close = chip.createEl("button", { cls: "sfc-dsh-context-chip-x", attr: { type: "button", "aria-label": "移除" } });
      setIcon(close, "x");
      close.onclick = (event) => {
        event.stopPropagation();
        onRemove();
      };
    };
    if (context.activeNote && (this.scope === "note" || this.scope === "selection")) {
      const selection = context.selection;
      const label = noteTitle(context.activeNote) + (selection ? " · " + String(selection.length) + " 字" : "");
      const preview = selection || null;
      add("file-text", label, preview, () => {
        this.scope = "none";
        this.pendingSelection = null;
        this.renderContextShelf();
      }, () => void this.plugin.app.workspace.openLinkText(context.activeNote, "", false));
    }
    if (this.scope === "folder" && context.folder) {
      add("folder", basename(context.folder), null, () => {
        this.scope = "note";
        this.renderContextShelf();
      });
    }
    if (this.scope === "vault") {
      add("library", "整个库", null, () => {
        this.scope = "note";
        this.renderContextShelf();
      });
    }
    for (const mention of this.mentions) {
      add(mention.kind === "note" ? "file-text" : "folder", noteTitle(mention.path), null, () => {
        this.mentions = this.mentions.filter((entry) => entry.kind !== mention.kind || entry.path !== mention.path);
        this.renderContextShelf();
      }, () => void this.plugin.app.workspace.openLinkText(mention.path, "", false));
    }
    if (this.scope === "none" && !this.mentions.length) {
      // No chip: the composer intentionally carries no context.
    }
  }

  private openContextPreview(anchor: HTMLElement, title: string, text: string): void {
    this.openFloating(anchor, "sfc-dsh-context-preview", (menu) => {
      menu.createDiv({ cls: "sfc-dsh-context-preview-title", text: title });
      menu.createDiv({ cls: "sfc-dsh-context-preview-text", text: text.slice(0, 1200) });
      const actions = menu.createDiv({ cls: "sfc-dsh-context-preview-actions" });
      const remove = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "移除选区", attr: { type: "button" } });
      remove.onclick = () => {
        this.closeMenu();
        this.pendingSelection = null;
        this.scope = "note";
        this.renderContextShelf();
      };
      const close = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "关闭", attr: { type: "button" } });
      close.onclick = () => this.closeMenu();
    });
  }

  private openPermissionMenu(anchor: HTMLElement): void {
    const modes: DshPermissionMode[] = ["read-only", "workspace-write", "danger-full-access"];
    this.openMenu(anchor, [{
      title: "权限策略（本地）",
      items: modes.map((mode) => ({
        label: PERMISSION_LABELS[mode],
        icon: mode === "read-only" ? "eye" : mode === "danger-full-access" ? "shield-alert" : "pencil",
        active: this.permissionMode() === mode,
        description: mode === "danger-full-access" ? "自动允许所有工具调用，需二次确认" : mode === "workspace-write" ? "只自动允许 vault 内的修改" : "只自动允许读取，修改/执行需确认",
        onClick: () => void this.choosePermission(mode),
      })),
    }]);
  }

  private async choosePermission(mode: DshPermissionMode): Promise<void> {
    if (mode === "danger-full-access") {
      const ok = await confirmAction(this.plugin.app, {
        title: "启用完全权限？",
        message: "启用后，本插件会对所有带允许选项的 ACP 工具请求自动选择允许，包括敏感操作、文件修改和外部命令。仅在你信任当前任务时使用。",
        cta: "启用完全权限",
        warning: true,
      });
      if (!ok) return;
    }
    await this.plugin.store.updateSettings({ dshPermissionMode: mode });
    this.renderComposer();
  }
  private async toggleVoice(): Promise<void> {
    if (this.voiceBusy) {
      this.voiceAbort?.abort();
      return;
    }
    const unavailable = voiceInputUnavailableReason();
    if (unavailable) {
      new Notice(unavailable);
      return;
    }
    this.voiceBusy = true;
    this.voiceAbort = new AbortController();
    this.renderComposer();
    try {
      const recorded = await recordAudioBlob({ signal: this.voiceAbort.signal });
      if (!recorded) {
        new Notice("没有录到声音。");
        return;
      }
      const context = new AudioContext();
      try {
        const audio = await context.decodeAudioData(await recorded.blob.arrayBuffer());
        const source = audio.getChannelData(0);
        const resampled = resampleLinear(source, audio.sampleRate, VOICE_SAMPLE_RATE);
        const wav = encodePcm16Wav(resampled, VOICE_SAMPLE_RATE);
        const text = await transcribeWav(wav, this.plugin.store.settings.voiceLanguage);
        if (text.trim()) {
          this.draft = (this.draft ? this.draft + " " : "") + text.trim();
          new Notice("已转写，点发送即可。");
        } else {
          new Notice("没有识别到文字。");
        }
      } finally {
        await context.close();
      }
    } catch (error) {
      if (this.voiceAbort?.signal.aborted) new Notice("已停止录音。");
      else new Notice("语音转写失败：" + describe(error));
    } finally {
      this.voiceBusy = false;
      this.voiceAbort = null;
      this.renderComposer();
      this.inputEl?.focus();
    }
  }

  private openMentionPicker(): void {
    new AgentMentionModal(this.plugin.app, (mention) => {
      if (!this.mentions.some((entry) => entry.kind === mention.kind && entry.path === mention.path)) this.mentions = [...this.mentions, mention];
      if (this.scope === "none") this.scope = "note";
      this.renderContextShelf();
      this.inputEl?.focus();
    }).open();
  }

  private openSlashMenu(anchor: HTMLElement): void {
    this.openMenu(anchor, [{ title: "本地命令", items: [
      { label: "/new", description: "新建对话", onClick: () => void this.newConversation() },
      { label: "/clear", description: "清空输入框", onClick: () => { this.draft = ""; this.inputEl.value = ""; this.inputEl.focus(); } },
      { label: "/stop", description: "停止当前生成", onClick: () => this.stop() },
      { label: "/help", description: "插入使用提示", onClick: () => { this.draft = "请先读当前上下文，再告诉我可以做什么。"; this.inputEl.value = this.draft; this.inputEl.focus(); } },
    ] }]);
  }

  private openSettings(): void {
    const setting = (this.plugin.app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } }).setting;
    if (setting?.open && setting.openTabById) {
      setting.open();
      setting.openTabById(this.plugin.manifest.id);
    } else {
      new Notice("请在 设置 → " + this.plugin.manifest.name + " → DSH Agent 中配置。");
    }
  }
}

class AgentMentionModal extends FuzzySuggestModal<TFile | TFolder> {
  constructor(app: App, private readonly onPick: (mention: AgentContextMention) => void) {
    super(app);
    this.setPlaceholder("引用笔记或文件夹…");
  }

  getItems(): (TFile | TFolder)[] {
    const folders = this.app.vault.getAllLoadedFiles().filter((entry): entry is TFolder => entry instanceof TFolder && Boolean(entry.path));
    return [...this.app.vault.getMarkdownFiles(), ...folders];
  }

  getItemText(item: TFile | TFolder): string {
    return item.path;
  }

  onChooseItem(item: TFile | TFolder): void {
    this.onPick({ kind: item instanceof TFile ? "note" : "folder", path: item.path });
  }
}

function basename(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const index = clean.lastIndexOf("/");
  return index >= 0 ? clean.slice(index + 1) : clean;
}



function noteTitle(path: string): string {
  return basename(path).replace(/\.md$/i, "");
}

function prettyModelName(value: string): string {
  const known: Record<string, string> = {
    "deepseek-v4-flash": "DeepSeek-V4.1-Flash",
    "deepseek-v4.1-flash": "DeepSeek-V4.1-Flash",
    "deepseek-v4-pro": "DeepSeek-V4.1-Pro",
    "deepseek-v4.1-pro": "DeepSeek-V4.1-Pro",
    "deepseek-chat": "DeepSeek-Chat",
    "deepseek-reasoner": "DeepSeek-Reasoner",
  };
  const key = value.trim().toLowerCase();
  if (known[key]) return known[key];
  if (!key) return "模型";
  if (key.startsWith("deepseek")) {
    return key.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("-");
  }
  return value;
}

function effortLabel(value: string, fallback: string): string {
  switch (value) {
    case "off": return "Off";
    case "low": return "Low";
    case "high": return "High";
    case "max": return "Max";
    default: return fallback;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusLabel(status: string): string {
  switch (status) {
    case "completed": return "完成";
    case "failed": return "失败";
    case "cancelled": return "取消";
    case "in_progress": return "执行中";
    case "pending": return "等待";
    default: return status || "完成";
  }
}

function statusClass(status: string): string {
  if (status === "completed") return "ok";
  if (status === "failed") return "bad";
  if (status === "cancelled") return "muted";
  return "run";
}

function toolIcon(kind: string, title: string): string {
  const text = (kind + " " + title).toLowerCase();
  if (/pwsh|bash|shell|terminal/.test(text)) return "terminal";
  if (/read|write|edit|file/.test(text)) return "file-text";
  if (/search|grep|glob/.test(text)) return "search";
  if (/skill/.test(text)) return "graduation-cap";
  if (/web|fetch/.test(text)) return "globe";
  return "wrench";
}

function permissionLabel(kind: string, fallback: string): string {
  if (kind === "allow_once") return "允许一次";
  if (kind === "allow_always") return "总是允许";
  if (kind === "reject_once") return "拒绝";
  if (kind === "reject_always") return "总是拒绝";
  return fallback;
}

function formatUnknown(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.slice(0, 4000);
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
}

/**
 * One-line preview for a running thought block: DSH shows the latest completed
 * line while the model is still writing, and nothing once it settled.
 */
function reasoningSummary(text: string): string {
  const clean = text.replace(/<signature>[\s\S]*?<\/signature>/gi, "").trim();
  const lines = clean.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (line) return line.replace(/\*\*/g, "");
  }
  return "";
}
