/**
 * The vault context a DSH turn starts from.
 *
 * A chat opened over a note should not need the user to explain which note,
 * which selection or which folder they mean. The view reads that state once,
 * sends it as a compact block, and the agent can still use the Obsidian CLI for
 * anything wider. This module is pure so the block can be asserted without an
 * Obsidian runtime.
 */

export type AgentContextScope = "note" | "selection" | "folder" | "vault" | "none";

export interface AgentContextMention {
  kind: "note" | "folder";
  path: string;
}

export interface AgentContextDomain {
  version?: number;
  domain?: unknown;
  nodes?: unknown;
  facts?: unknown;
  rank?: unknown;
  plan?: unknown;
  decks?: unknown;
  existingPrompts?: unknown;
  constraints?: unknown;
}

export interface AgentContext {
  version: number;
  vault: string;
  scope: AgentContextScope;
  activeNote: string;
  selection: string;
  folder: string;
  mentions: AgentContextMention[];
  cli: string;
  domain?: unknown;
}

/** Selections are a hint, not a transcript; longer text is read by the agent. */
export const CONTEXT_SELECTION_LIMIT = 4000;

/** Trim, normalise line endings, and bound a selection for the prompt block. */
export function normalizeSelection(value: string | null | undefined): string {
  if (!value) return "";
  const text = value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
  if (text.length <= CONTEXT_SELECTION_LIMIT) return text;
  return text.slice(0, CONTEXT_SELECTION_LIMIT) + "\n…（选区已截断）";
}

/** Keep only the fields a prompt should see; path values are one line each. */
export function normalizeMentions(value: unknown): AgentContextMention[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: AgentContextMention[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as { kind?: unknown; path?: unknown };
    const kind = raw.kind === "folder" ? "folder" : raw.kind === "note" ? "note" : null;
    const path = typeof raw.path === "string" ? raw.path.replace(/\r?\n/g, " ").trim() : "";
    if (!kind || !path) continue;
    const key = kind + "\0" + path;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, path });
  }
  return out.slice(0, 24);
}

/**
 * The block prepended to a turn.
 *
 * It is deliberately terse: the agent has tools and can read a note itself. The
 * block only removes the "which note?" round trip, and says where to look when
 * the user said "this folder" or "the whole vault".
 */
export function formatAgentContext(context: AgentContext): string {
  const lines: string[] = ["[Vault context]"];
  lines.push("vault: " + (context.vault || "(unknown)"));
  lines.push("scope: " + context.scope);
  if (context.activeNote) lines.push("active note: " + context.activeNote);
  if (context.folder) lines.push("folder: " + context.folder);
  if (context.cli) lines.push("obsidian cli: " + context.cli);
  if (context.mentions.length) {
    lines.push("mentioned:");
    for (const mention of context.mentions) lines.push("- " + mention.kind + ": " + mention.path);
  }
  if (context.selection) {
    lines.push("selection:");
    lines.push("<<<");
    lines.push(context.selection);
    lines.push(">>>");
  }
  return lines.join("\n");
}

/** True when the context carries anything beyond the vault name. */
export function contextHasMaterial(context: AgentContext): boolean {
  return Boolean(context.activeNote || context.selection || context.folder || context.mentions.length);
}
