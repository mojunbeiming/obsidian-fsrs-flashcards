/**
 * The ACP session-update reducer.
 *
 * ACP streams committed assistant text, reasoning, tool lifecycle and context
 * usage. This module turns that stream into the list of things a chat renders;
 * it is deliberately free of DOM and Obsidian so the shapes can be tested from
 * fixtures. Unknown update kinds are ignored rather than throwing: a newer DSH
 * may add one, and a chat that dies because of an unknown notification is worse
 * than one that does not draw it.
 */

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface AcpToolCallSnapshot {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
}

export interface AcpPermissionRequest {
  sessionId?: string;
  toolCall?: AcpToolCallSnapshot;
  options?: AcpPermissionOption[];
}

export type AcpPermissionAnswer =
  | { outcome: { outcome: "selected"; optionId: string } }
  | { outcome: { outcome: "cancelled" } };

export type ChatItem =
  | { kind: "user"; id: string; text: string; at: number }
  | { kind: "assistant"; id: string; messageId: string; text: string; at: number }
  | { kind: "thought"; id: string; messageId: string; text: string; at: number }
  | {
      kind: "tool";
      id: string;
      callId: string;
      title: string;
      toolKind: string;
      status: string;
      input: unknown;
      output: string;
      error: string;
      at: number;
      endedAt: number | null;
    }
  | {
      kind: "permission";
      id: string;
      requestId: number | string;
      toolCall: AcpToolCallSnapshot | null;
      options: AcpPermissionOption[];
      status: "pending" | "allowed" | "denied" | "cancelled";
      at: number;
    }
  | { kind: "error"; id: string; text: string; at: number }
  | { kind: "system"; id: string; text: string; at: number; action?: "drafts" | "tasks" | "memory" };

export interface ChatUsage {
  used: number;
  size: number;
}

export interface ChatState {
  items: ChatItem[];
  usage: ChatUsage | null;
}

export type ChatStateSnapshot = ChatState;

function isChatItem(value: unknown): value is ChatItem {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.kind === "string" && typeof record.id === "string" && typeof record.at === "number";
}

let counter = 0;
function nextId(prefix: string): string {
  counter += 1;
  return prefix + "-" + String(Date.now()) + "-" + String(counter);
}

/** Text carried by an ACP content block, or by a list of them. */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(contentText).join("");
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if ("content" in record) return contentText(record.content);
  }
  return "";
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export class ChatTranscript {
  private state: ChatState = { items: [], usage: null };

  get items(): readonly ChatItem[] {
    return this.state.items;
  }

  get usage(): ChatUsage | null {
    return this.state.usage;
  }

  reset(): void {
    this.state = { items: [], usage: null };
  }

  /** A serialisable snapshot for the conversation store. */
  toJSON(): ChatStateSnapshot {
    return { items: this.state.items.slice(), usage: this.state.usage ? { ...this.state.usage } : null };
  }

  /** Restore a snapshot, marking interrupted work as cancelled. */
  load(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== "object") {
      this.reset();
      return;
    }
    const record = snapshot as { items?: unknown; usage?: unknown };
    const items = Array.isArray(record.items) ? record.items.filter(isChatItem) : [];
    for (const item of items) {
      if (item.kind === "permission" && item.status === "pending") item.status = "cancelled";
      if (item.kind === "tool" && (item.status === "pending" || item.status === "in_progress")) {
        item.status = "cancelled";
        item.endedAt = item.endedAt ?? Date.now();
      }
    }
    let usage: ChatUsage | null = null;
    if (record.usage && typeof record.usage === "object") {
      const u = record.usage as { used?: unknown; size?: unknown };
      if (typeof u.used === "number" && typeof u.size === "number" && u.size > 0) usage = { used: u.used, size: u.size };
    }
    this.state = { items, usage };
  }

  addUser(text: string): string {
    const item: ChatItem = { kind: "user", id: nextId("u"), text, at: Date.now() };
    this.state.items.push(item);
    return item.id;
  }

  addError(text: string): string {
    const item: ChatItem = { kind: "error", id: nextId("e"), text, at: Date.now() };
    this.state.items.push(item);
    return item.id;
  }

  /** A local status line with an optional follow-up action. */
  addSystem(text: string, action?: "drafts" | "tasks" | "memory"): string {
    const item: ChatItem = { kind: "system", id: nextId("s"), text, at: Date.now(), ...(action ? { action } : {}) };
    this.state.items.push(item);
    return item.id;
  }

  addPermission(request: AcpPermissionRequest): string {
    const item: ChatItem = {
      kind: "permission",
      id: nextId("p"),
      requestId: 0,
      toolCall: request.toolCall ?? null,
      options: Array.isArray(request.options) ? request.options.filter(isOption) : [],
      status: "pending",
      at: Date.now(),
    };
    this.state.items.push(item);
    return item.id;
  }

  /** Attach the JSON-RPC request id so the pane can answer it. */
  setPermissionRequestId(itemId: string, requestId: number | string): void {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (item && item.kind === "permission") item.requestId = requestId;
  }

  answerPermission(itemId: string, status: "allowed" | "denied" | "cancelled"): void {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (item && item.kind === "permission") item.status = status;
  }

  /** Apply one `session/update` payload. */
  apply(update: unknown): void {
    if (!update || typeof update !== "object") return;
    const record = update as Record<string, unknown>;
    const type = stringOf(record.sessionUpdate);
    switch (type) {
      case "agent_message_chunk":
        this.appendText("assistant", stringOf(record.messageId), contentText(record.content));
        return;
      case "agent_thought_chunk":
        this.appendText("thought", stringOf(record.messageId), contentText(record.content));
        return;
      case "tool_call":
        this.upsertTool(record);
        return;
      case "tool_call_update":
        this.updateTool(record);
        return;
      case "usage_update": {
        const used = Number(record.used);
        const size = Number(record.size);
        if (Number.isFinite(used) && Number.isFinite(size) && size > 0) {
          this.state.usage = { used, size };
        }
        return;
      }
      default:
        return;
    }
  }

  private appendText(kind: "assistant" | "thought", messageId: string, text: string): void {
    if (!text) return;
    const id = messageId || "anonymous";
    for (let index = this.state.items.length - 1; index >= 0; index -= 1) {
      const item = this.state.items[index];
      if (item.kind === kind && item.messageId === id) {
        item.text += text;
        return;
      }
    }
    this.state.items.push({
      kind,
      id: nextId(kind === "assistant" ? "a" : "t"),
      messageId: id,
      text,
      at: Date.now(),
    } as ChatItem);
  }

  private upsertTool(record: Record<string, unknown>): void {
    const callId = stringOf(record.toolCallId);
    if (!callId) return;
    const existing = this.tool(callId);
    if (existing) {
      this.mergeTool(existing, record);
      return;
    }
    this.state.items.push({
      kind: "tool",
      id: nextId("tool"),
      callId,
      title: stringOf(record.title) || stringOf(record.kind) || "工具",
      toolKind: stringOf(record.kind),
      status: stringOf(record.status) || "pending",
      input: record.rawInput,
      output: contentText(record.content),
      error: stringOf(record.error),
      at: Date.now(),
      endedAt: null,
    });
  }

  private updateTool(record: Record<string, unknown>): void {
    const callId = stringOf(record.toolCallId);
    if (!callId) return;
    const existing = this.tool(callId);
    if (!existing) {
      this.upsertTool(record);
      return;
    }
    this.mergeTool(existing, record);
  }

  private mergeTool(
    item: Extract<ChatItem, { kind: "tool" }>,
    record: Record<string, unknown>,
  ): void {
    const title = stringOf(record.title);
    if (title) item.title = title;
    const kind = stringOf(record.kind);
    if (kind) item.toolKind = kind;
    const status = stringOf(record.status);
    if (status) {
      item.status = status;
      if (status !== "pending" && status !== "in_progress") item.endedAt = Date.now();
    }
    if ("rawInput" in record) item.input = record.rawInput;
    const output = contentText(record.content) || stringOf(record.rawOutput);
    if (output) item.output = output;
    const error = stringOf(record.error);
    if (error) item.error = error;
  }

  private tool(callId: string): Extract<ChatItem, { kind: "tool" }> | null {
    for (const item of this.state.items) {
      if (item.kind === "tool" && item.callId === callId) return item;
    }
    return null;
  }
}

function isOption(value: unknown): value is AcpPermissionOption {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.optionId === "string" && typeof record.name === "string";
}