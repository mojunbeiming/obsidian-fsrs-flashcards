/**
 * The bridge between an agent and this plugin's card/plan data.
 *
 * The agent owns reasoning and tools; this module owns the *contract*: the
 * context it can read, the validation a result must pass, and the paths used by
 * the no-CLI fallback. It never writes notes, and it never writes the card
 * store; the user still confirms drafts in the inbox.
 */

import { parseCardSet, type AiCard } from "./aiCards";
import { normalizeTaskPlan } from "./taskPlan";
import { joinPath } from "./pluginDir";
import type SfcFlashcards from "./main";
import type { StudioDraft } from "./studio";

export type AgentJobKind = "cards" | "plan" | "tasks";

export interface AgentJobInput {
  kind: AgentJobKind;
  instruction: string;
  sourcePaths: string[];
  deck?: string;
  tags?: string[];
  maxCards?: number;
  constraints?: {
    examDay?: string;
    dailyMinutes?: number;
    targetScore?: number;
    notes?: string;
  };
}

export interface AgentCardResult {
  cards: AiCard[];
  warnings?: string[];
}

export interface AgentIngestReport {
  staged: number;
  /** Human-readable rejection lines, kept for the older chat surface. */
  rejected: string[];
  /** Structured rejections for the plugin API. */
  rejectedDetails: { index: number; reason: string }[];
  batchId?: string;
}

export interface AgentOutboxReport {
  kind: AgentJobKind;
  ok: boolean;
  staged: number;
  rejected: string[];
  problems: string[];
  /** False when the file was kept for a retry. */
  consumed: boolean;
}

const AGENT_DIR = "agent";

export function agentDir(plugin: SfcFlashcards): string {
  return joinPath(plugin.dataDir, AGENT_DIR);
}

export function agentOutDir(plugin: SfcFlashcards): string {
  return joinPath(agentDir(plugin), "out");
}

/** A compact, stable snapshot of what the agent needs to plan or dedupe. */
export function buildContext(plugin: SfcFlashcards, input: AgentJobInput): Record<string, unknown> {
  const snapshot = plugin.game.snapshot();
  const cards = plugin.store.allCards;
  const decks = new Map<string, { deck: string; total: number; new: number; due: number }>();
  for (const card of cards) {
    const row = decks.get(card.deck) ?? { deck: card.deck, total: 0, new: 0, due: 0 };
    row.total += 1;
    if (card.state === "new") row.new += 1;
    decks.set(card.deck, row);
  }
  const existing = cards
    .filter((card) => !input.deck || card.deck === input.deck)
    .slice(0, 200)
    .map((card) => card.preview ?? "");
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    domain: snapshot.domain,
    nodes: snapshot.nodes,
    facts: snapshot.facts,
    rank: snapshot.rank,
    plan: snapshot.plan,
    decks: [...decks.values()].sort((a, b) => a.deck.localeCompare(b.deck)),
    existingPrompts: existing.filter(Boolean),
    constraints: input.constraints ?? {},
  };
}

export function readAgentResult(plugin: SfcFlashcards, path: string): unknown {
  const text = plugin.dataFs.readFile(path);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Turn an agent result into staged drafts.
 *
 * Validation is the studio's own: a card that would be unanswerable is refused
 * here, not discovered in the review queue later. Valid cards still wait for the
 * user in the inbox; this function never writes the card store.
 */
export function ingestPlanResult(plugin: SfcFlashcards, result: unknown): { ok: boolean; problems: string[] } {
  const problems = plugin.plans.save(result);
  return { ok: problems.length === 0, problems };
}

export function ingestCardResult(
  plugin: SfcFlashcards,
  result: unknown,
  meta: { deck: string; tags: string[]; sourcePaths: string[]; instruction: string },
): AgentIngestReport {
  const parsed = parseCardSet(JSON.stringify(result), { maxCards: 50 });
  const cards: StudioDraft[] = [];
  const rejected: string[] = [];
  const rejectedDetails: { index: number; reason: string }[] = [];
  for (const candidate of parsed.candidates) {
    if (candidate.problems.length) {
      const reason = candidate.problems.join("；");
      rejected.push("第 " + candidate.index + " 张：" + reason);
      rejectedDetails.push({ index: candidate.index, reason });
      continue;
    }
    // The extractor has no opinion about the deck; the batch does.
    candidate.draft.deck = meta.deck || candidate.draft.deck;
    candidate.draft.tags = meta.tags.length ? [...meta.tags] : candidate.draft.tags;
    cards.push(candidate.draft);
  }
  for (const entry of parsed.rejected) {
    rejected.push("第 " + entry.index + " 张：" + entry.reason);
    rejectedDetails.push({ index: entry.index, reason: entry.reason });
  }
  let batchId: string | undefined;
  if (cards.length) {
    const batch = plugin.agentDrafts.stage({
      deck: meta.deck,
      tags: meta.tags,
      sourcePaths: meta.sourcePaths,
      instruction: meta.instruction,
      cards,
    });
    batchId = batch.id;
  }
  return { staged: cards.length, rejected, rejectedDetails, ...(batchId ? { batchId } : {}) };
}

/**
 * Import the no-CLI fallback file the skill writes to `agent/out/latest.json`.
 *
 * The agent cannot call `window.sfcFlashcards` without the Obsidian CLI, so the
 * skill falls back to a plain JSON file. The file is consumed only when it was
 * fully usable; a rejected card keeps it around so the user can inspect it.
 */
export function importLatestAgentResult(plugin: SfcFlashcards): AgentOutboxReport | null {
  const path = joinPath(agentOutDir(plugin), "latest.json");
  const result = readAgentResult(plugin, path);
  if (!result || typeof result !== "object") return null;
  const record = result as Record<string, unknown>;
  const kind: AgentJobKind = record.kind === "plan" ? "plan" : record.kind === "tasks" ? "tasks" : "cards";
  const problems: string[] = [];
  let rejected: string[] = [];
  let staged = 0;
  if (kind === "plan") {
    const plan = record.plan !== undefined ? record.plan : record;
    const report = ingestPlanResult(plugin, plan);
    problems.push(...report.problems);
    staged = report.ok ? 1 : 0;
  } else if (kind === "tasks") {
    const plan = normalizeTaskPlan(record.items ?? record.tasks ?? record.plan ?? record, {
      maxItems: plugin.store.settings.taskPlanMaxItems,
    });
    const batch = plan.items.length
      ? plugin.taskDrafts.stage({
          title: plan.title || (typeof record.title === "string" ? record.title : ""),
          instruction: typeof record.instruction === "string" ? record.instruction : "",
          items: plan.items,
        })
      : null;
    staged = batch ? plan.items.length : 0;
    rejected = plan.rejected.map((entry) => entry.reason);
    if (plan.rejected.length) problems.push(...plan.rejected.map((entry) => entry.reason));
    if (!plan.items.length) problems.push("latest.json 里没有可用的任务。");
  } else {
    const cards = Array.isArray(record.cards) ? record.cards : [];
    if (!cards.length) problems.push("latest.json 里没有 cards。");
    const report = ingestCardResult(
      plugin,
      { cards },
      {
        deck: typeof record.deck === "string" ? record.deck : "",
        tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [],
        sourcePaths: Array.isArray(record.sourcePaths)
          ? record.sourcePaths.filter((entry): entry is string => typeof entry === "string")
          : [],
        instruction: typeof record.instruction === "string" && record.instruction.trim() ? record.instruction : "Agent 导入",
      },
    );
    staged = report.staged;
    rejected = report.rejected;
    if (report.rejectedDetails.length) problems.push(...report.rejectedDetails.map((entry) => entry.reason));
  }
  const consumed = problems.length === 0;
  if (consumed) plugin.dataFs.remove(path);
  return { kind, ok: consumed, staged, rejected, problems, consumed };
}
