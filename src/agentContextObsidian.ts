/**
 * Reads the Obsidian-side context for a turn.
 *
 * Kept separate from `agentContext.ts` so the formatting and truncation rules
 * stay pure and testable. This module is the only place that touches the active
 * editor, the vault name and the pending selection handed over by the editor
 * menu.
 */

import { MarkdownView, type App } from "obsidian";
import type { AgentContext, AgentContextMention, AgentContextScope } from "./agentContext";
import { normalizeMentions, normalizeSelection } from "./agentContext";
import { AGENT_API_VERSION } from "./agentGuide";

export interface PendingAgentSelection {
  file: string;
  quote: string;
}

export interface ReadAgentContextOptions {
  scope: AgentContextScope;
  mentions: AgentContextMention[];
  cli: string;
  /** A selection captured while the editor still had focus. */
  pending?: PendingAgentSelection | null;
  /** Test hook; defaults to the current API version. */
  apiVersion?: number;
}

/** The parent folder of a vault path, or "" at the root. */
export function folderOf(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const index = clean.lastIndexOf("/");
  return index > 0 ? clean.slice(0, index) : "";
}

/** Read the current note/selection/folder plus the caller-supplied mentions. */
export function readAgentContext(app: App, options: ReadAgentContextOptions): AgentContext {
  const activeFile = app.workspace.getActiveFile();
  const pending = options.pending ?? null;
  const off = options.scope === "none";
  const activeNote = off ? "" : pending?.file || activeFile?.path || "";
  const liveSelection = off ? "" : app.workspace.getActiveViewOfType(MarkdownView)?.editor?.getSelection() ?? "";
  const selection = off ? "" : normalizeSelection(pending?.quote ?? liveSelection);
  return {
    version: options.apiVersion ?? AGENT_API_VERSION,
    vault: app.vault.getName(),
    scope: options.scope,
    activeNote,
    selection,
    folder: activeNote ? folderOf(activeNote) : "",
    mentions: normalizeMentions(options.mentions),
    cli: options.cli.trim() || "obsidian",
  };
}
