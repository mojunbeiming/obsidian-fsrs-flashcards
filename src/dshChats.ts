/**
 * Local conversation records for the DSH chat.
 *
 * DSH's ACP session list only carries session ids and working directories: it
 * has no titles and no transcript replay. The chat therefore keeps its own
 * records -- title, preview, transcript, model and reasoning -- and uses the
 * ACP session id as a pointer that can be resumed after a reload. Nothing here
 * touches Obsidian; the store receives the plugin's FsShim.
 */

import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";
import type { ChatItem, ChatUsage } from "./dsh/acpEvents";

export const CHAT_STORE_FILE = "dsh-chats.json";
const STORE_VERSION = 1;
const MAX_CONVERSATIONS = 30;
const MAX_ITEMS = 500;

export type SidebarTab = "chat" | "memory";

export interface StoredConversation {
  id: string;
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  reasoning: string;
  items: ChatItem[];
  usage: ChatUsage | null;
  /** Memory ids/sources read or written in the last turn. */
  turnMemory?: { read: string[]; written: string[] };
}

export interface ChatStoreSnapshot {
  version: number;
  activeId: string;
  sidebarCollapsed: boolean;
  sidebarTab: SidebarTab;
  conversations: StoredConversation[];
}

export interface ChatStoreLoadReport {
  corruptBackup: string;
}

let sequence = 0;
function newId(): string {
  sequence += 1;
  return "chat-" + String(Date.now()) + "-" + String(sequence);
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeConversation(raw: unknown): StoredConversation | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = asString(record.id, "");
  if (!id) return null;
  const items = Array.isArray(record.items)
    ? (record.items.filter((item) => item && typeof item === "object") as ChatItem[]).slice(-MAX_ITEMS)
    : [];
  const usage = record.usage && typeof record.usage === "object"
    ? (() => {
        const value = record.usage as { used?: unknown; size?: unknown };
        return typeof value.used === "number" && typeof value.size === "number" && value.size > 0
          ? { used: value.used, size: value.size }
          : null;
      })()
    : null;
  const createdAt = asNumber(record.createdAt, Date.now());
  return {
    id,
    sessionId: asString(record.sessionId, ""),
    title: asString(record.title, "新对话").slice(0, 80),
    createdAt,
    updatedAt: asNumber(record.updatedAt, createdAt),
    model: asString(record.model, ""),
    reasoning: asString(record.reasoning, "high"),
    items,
    usage,
    ...(record.turnMemory && typeof record.turnMemory === "object"
      ? {
          turnMemory: {
            read: Array.isArray((record.turnMemory as { read?: unknown }).read)
              ? ((record.turnMemory as { read: unknown[] }).read.filter((entry) => typeof entry === "string") as string[])
              : [],
            written: Array.isArray((record.turnMemory as { written?: unknown }).written)
              ? ((record.turnMemory as { written: unknown[] }).written.filter((entry) => typeof entry === "string") as string[])
              : [],
          },
        }
      : {}),
  };
}

export class DshChatStore {
  private snapshot: ChatStoreSnapshot = {
    version: STORE_VERSION,
    activeId: "",
    sidebarCollapsed: false,
    sidebarTab: "chat",
    conversations: [],
  };
  private readonly path: string;

  constructor(private readonly fs: FsShim, dir: string) {
    this.path = dir.replace(/[\/]+$/, "") + "/" + CHAT_STORE_FILE;
  }

  load(): ChatStoreLoadReport {
    const outcome = readSnapshot<ChatStoreSnapshot>(this.fs, this.path);
    if (outcome.kind === "ok") {
      const raw = outcome.data;
      const conversations = Array.isArray(raw.conversations)
        ? raw.conversations.map(normalizeConversation).filter((entry): entry is StoredConversation => entry !== null)
        : [];
      const activeId = conversations.some((entry) => entry.id === raw.activeId)
        ? raw.activeId
        : conversations[0]?.id ?? "";
      this.snapshot = {
        version: STORE_VERSION,
        activeId,
        sidebarCollapsed: raw.sidebarCollapsed === true,
        sidebarTab: raw.sidebarTab === "memory" ? "memory" : "chat",
        conversations: this.prune(conversations),
      };
      return { corruptBackup: "" };
    }
    if (outcome.kind === "corrupt") {
      this.snapshot = { version: STORE_VERSION, activeId: "", sidebarCollapsed: false, sidebarTab: "chat", conversations: [] };
      return { corruptBackup: outcome.backup };
    }
    this.snapshot = { version: STORE_VERSION, activeId: "", sidebarCollapsed: false, sidebarTab: "chat", conversations: [] };
    return { corruptBackup: "" };
  }

  save(): void {
    this.snapshot.version = STORE_VERSION;
    this.snapshot.conversations = this.prune(this.snapshot.conversations);
    try {
      writeSnapshot(this.fs, this.path, this.snapshot);
    } catch {
      // The view reports a Notice on load; a transient save failure must not
      // break a live turn. The next mutation retries.
    }
  }

  get activeId(): string {
    return this.snapshot.activeId;
  }
  set activeId(id: string) {
    this.snapshot.activeId = id;
  }
  get sidebarCollapsed(): boolean {
    return this.snapshot.sidebarCollapsed;
  }
  set sidebarCollapsed(value: boolean) {
    this.snapshot.sidebarCollapsed = value;
    this.save();
  }
  get sidebarTab(): SidebarTab {
    return this.snapshot.sidebarTab;
  }
  set sidebarTab(value: SidebarTab) {
    this.snapshot.sidebarTab = value;
    this.save();
  }
  get conversations(): readonly StoredConversation[] {
    return this.snapshot.conversations;
  }

  active(): StoredConversation | null {
    return this.snapshot.conversations.find((entry) => entry.id === this.snapshot.activeId) ?? null;
  }

  create(input: { sessionId?: string; model?: string; reasoning?: string; title?: string } = {}): StoredConversation {
    const now = Date.now();
    const conversation: StoredConversation = {
      id: newId(),
      sessionId: input.sessionId ?? "",
      title: input.title?.trim() || "新对话",
      createdAt: now,
      updatedAt: now,
      model: input.model ?? "",
      reasoning: input.reasoning ?? "high",
      items: [],
      usage: null,
    };
    this.snapshot.conversations.unshift(conversation);
    this.snapshot.activeId = conversation.id;
    this.save();
    return conversation;
  }

  update(id: string, patch: Partial<Pick<StoredConversation, "sessionId" | "title" | "model" | "reasoning" | "items" | "usage" | "turnMemory" | "updatedAt">>): void {
    const conversation = this.snapshot.conversations.find((entry) => entry.id === id);
    if (!conversation) return;
    if (patch.sessionId !== undefined) conversation.sessionId = patch.sessionId;
    if (patch.title !== undefined) conversation.title = patch.title.trim().slice(0, 80) || "新对话";
    if (patch.model !== undefined) conversation.model = patch.model;
    if (patch.reasoning !== undefined) conversation.reasoning = patch.reasoning;
    if (patch.items !== undefined) conversation.items = patch.items.slice(-MAX_ITEMS);
    if (patch.usage !== undefined) conversation.usage = patch.usage ? { ...patch.usage } : null;
    if (patch.turnMemory !== undefined) conversation.turnMemory = patch.turnMemory;
    conversation.updatedAt = patch.updatedAt ?? Date.now();
    this.save();
  }

  remove(id: string): void {
    this.snapshot.conversations = this.snapshot.conversations.filter((entry) => entry.id !== id);
    if (this.snapshot.activeId === id) this.snapshot.activeId = this.snapshot.conversations[0]?.id ?? "";
    this.save();
  }

  sorted(): StoredConversation[] {
    return [...this.snapshot.conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  search(query: string): StoredConversation[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return this.sorted();
    return this.sorted().filter((entry) => {
      if (entry.title.toLowerCase().includes(needle)) return true;
      return previewOf(entry).toLowerCase().includes(needle);
    });
  }

  /** Derive a human title from the first user message. */
  static titleFrom(items: readonly ChatItem[]): string {
    const user = items.find((item) => item.kind === "user");
    if (!user || user.kind !== "user") return "新对话";
    return user.text.replace(/\s+/g, " ").trim().slice(0, 24) || "新对话";
  }

  private prune(conversations: StoredConversation[]): StoredConversation[] {
    const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
    const keep = sorted.slice(0, MAX_CONVERSATIONS);
    return keep.map((entry) => ({ ...entry, items: entry.items.slice(-MAX_ITEMS) }));
  }
}

/** A one-line preview for the conversation sidebar. */
export function previewOf(conversation: StoredConversation): string {
  for (let index = conversation.items.length - 1; index >= 0; index -= 1) {
    const item = conversation.items[index];
    if (item.kind === "assistant" && item.text.trim()) return item.text.replace(/\s+/g, " ").trim().slice(0, 80);
    if (item.kind === "user" && item.text.trim()) return item.text.replace(/\s+/g, " ").trim().slice(0, 80);
  }
  return "还没有消息";
}

/** A short time label for the sidebar. */
export function timeLabel(at: number, now = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  if (sameDay) return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  return String(date.getMonth() + 1) + "/" + String(date.getDate());
}
