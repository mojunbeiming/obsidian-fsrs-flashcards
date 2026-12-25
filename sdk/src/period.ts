/**
 * One review period, summarised for the diagnosis and review pages.
 *
 * Calendar arithmetic here is deliberately string-based on civil days, matching
 * the rest of the plugin: the review log already stores the civil day, and
 * turning days into timestamps is how "yesterday" starts depending on the hour.
 *
 * Pure: days, cards, reviews and labels in, a report out.
 */
import type { Card, ReviewEntry } from "./types";
import type { SkillNode } from "./skills";
import { nodeMastery, type MasteryLevel, type NodeMastery } from "./mastery";
import type { ReasonEntry, ReasonCount } from "./reasons";
import { codePerReview, tallyReasons } from "./reasons";
import { diagnoseNode, globalHabit, topGaps, type Diagnosis, type GapRow } from "./diagnose";

export type PeriodPreset = "7d" | "14d" | "30d" | "all";

/** How many days a preset covers; "all" is resolved from the first answer. */
export function presetDays(preset: PeriodPreset): number | null {
  switch (preset) {
    case "7d":
      return 7;
    case "14d":
      return 14;
    case "30d":
      return 30;
    case "all":
      return null;
  }
}

function parseDay(day: string): number {
  const ms = Date.parse(day + "T00:00:00Z");
  return Number.isFinite(ms) ? ms : Date.now();
}

export function shiftDay(day: string, delta: number): string {
  const ms = parseDay(day) + delta * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.max(1, Math.round((parseDay(to) - parseDay(from)) / 86400000) + 1);
}

export interface PeriodRange {
  fromDay: string;
  toDay: string;
  days: number;
  /** The equally long window immediately before, for the delta column. */
  previousFromDay: string;
  previousToDay: string;
}

/** Resolve a preset against today; "all" starts on the first answer present. */
export function periodRange(
  preset: PeriodPreset,
  today: string,
  firstAnswerDay?: string | null,
): PeriodRange {
  const fixed = presetDays(preset);
  const fromDay =
    fixed !== null
      ? shiftDay(today, -(fixed - 1))
      : firstAnswerDay && firstAnswerDay < today
        ? firstAnswerDay
        : today;
  const days = daysBetween(fromDay, today);
  return {
    fromDay,
    toDay: today,
    days,
    previousFromDay: shiftDay(fromDay, -days),
    previousToDay: shiftDay(fromDay, -1),
  };
}

export interface SessionBlock {
  listId: string | null;
  label: string;
  from: string;
  to: string;
  answers: number;
  cards: number;
  minutes: number;
  accuracy: number;
}

/**
 * A training session is the same list answered without a long pause.
 *
 * Sessions are derived rather than logged: a log of a thing the app can already
 * infer is a second truth that drifts. Ten minutes of silence ends a block,
 * which matches how the training plan's groups are actually done.
 */
export function deriveSessions(
  reviews: readonly ReviewEntry[],
  gapMinutes = 10,
): SessionBlock[] {
  const sorted = [...reviews].sort((a, b) => a.reviewedAt.localeCompare(b.reviewedAt));
  const gap = gapMinutes * 60000;
  const blocks: SessionBlock[] = [];
  let current: SessionBlock | null = null;
  let lastMs = 0;
  const cardIds = new Set<string>();
  let correct = 0;

  const flush = () => {
    if (current) blocks.push({ ...current, cards: cardIds.size, accuracy: current.answers > 0 ? correct / current.answers : 0 });
    current = null;
    cardIds.clear();
    correct = 0;
  };

  for (const entry of sorted) {
    if (entry.undone) continue;
    const ms = Date.parse(entry.reviewedAt);
    const listId = entry.listId && entry.listId.length > 0 ? entry.listId : null;
    if (!current || listId !== current.listId || ms - lastMs > gap) {
      flush();
      current = {
        listId,
        label: listId ?? "到期复习",
        from: entry.reviewedAt,
        to: entry.reviewedAt,
        answers: 0,
        cards: 0,
        minutes: 0,
        accuracy: 0,
      };
    }
    current.answers += 1;
    current.to = entry.reviewedAt;
    if (entry.rating >= 3) correct += 1;
    cardIds.add(entry.cardId);
    lastMs = ms;
  }
  flush();

  for (const block of blocks) {
    const span = Date.parse(block.to) - Date.parse(block.from);
    block.minutes = Math.max(0, Math.round(span / 60000));
  }
  return blocks;
}

export interface PeriodNode {
  nodeId: string;
  label: string;
  module: string;
  score: number;
  level: MasteryLevel;
  /** Score change against the previous equal window; null without a baseline. */
  delta: number | null;
  attempts: number;
  accuracy: number;
  overtimeRate: number;
  topReason: string | null;
  diagnoses: Diagnosis[];
}

export interface PeriodTotals {
  answers: number;
  cards: number;
  activeDays: number;
  minutes: number;
  accuracy: number;
  overtimeRate: number;
  labelled: number;
  wrong: number;
  reasonCoverage: number;
}

export interface PeriodReport {
  preset: PeriodPreset;
  range: PeriodRange;
  totals: PeriodTotals;
  nodes: PeriodNode[];
  sessions: SessionBlock[];
  reasons: ReasonCount[];
  weakest: GapRow[];
  habit: Diagnosis | null;
  /** Nodes that had at least one answer in this window. */
  measuredNodes: number;
}

export interface PeriodInput {
  nodes: readonly SkillNode[];
  cardOf: (id: string) => Card | undefined;
  reviews: readonly ReviewEntry[];
  reasons: readonly ReasonEntry[];
  preset: PeriodPreset;
  today: string;
  firstAnswerDay?: string | null;
  /** Answers needed before a node claims a level. */
  minSample?: number;
}

function within(entry: ReviewEntry, from: string, to: string): boolean {
  return entry.day >= from && entry.day <= to;
}

/** Build the whole report in one pass over the period's answers. */
export function buildPeriodReport(input: PeriodInput): PeriodReport {
  const range = periodRange(input.preset, input.today, input.firstAnswerDay ?? null);
  const inRange = input.reviews.filter((entry) => !entry.undone && within(entry, range.fromDay, range.toDay));
  const reasonById = codePerReview(input.reasons);
  const reasonsInRange = input.reasons.filter((entry) => {
    const day = entry.at.slice(0, 10);
    return day >= range.fromDay && day <= range.toDay;
  });
  const reasonsBefore = input.reasons.filter((entry) => {
    const day = entry.at.slice(0, 10);
    return day >= range.previousFromDay && day <= range.previousToDay;
  });

  const moduleAnswers = new Map<string, { correct: number; total: number }>();
  const nodeModule = new Map<string, string>();
  for (const node of input.nodes) nodeModule.set(node.id, node.module);
  const cardNode = new Map<string, string>();
  for (const node of input.nodes) for (const id of node.cardIds) cardNode.set(id, node.id);
  for (const entry of inRange) {
    const nodeId = cardNode.get(entry.cardId);
    if (!nodeId) continue;
    const module = nodeModule.get(nodeId) ?? "";
    const row = moduleAnswers.get(module) ?? { correct: 0, total: 0 };
    row.total += 1;
    if (entry.rating >= 3) row.correct += 1;
    moduleAnswers.set(module, row);
  }

  const nodes: PeriodNode[] = [];
  const diagnoses: Diagnosis[] = [];
  for (const node of input.nodes) {
    const current = input.reviews.filter((entry) => node.cardIds.includes(entry.cardId));
    const currentInRange = current.filter((entry) => !entry.undone && within(entry, range.fromDay, range.toDay));
    if (currentInRange.length === 0) continue;
    const mastery = nodeMastery(node, input.cardOf, current, { reasons: reasonById, minSample: input.minSample });
    const previousMastery = nodeMastery(
      node,
      input.cardOf,
      current.filter((entry) => !entry.undone && within(entry, range.previousFromDay, range.previousToDay)),
      { reasons: reasonById, minSample: input.minSample },
    );
    const moduleRow = moduleAnswers.get(node.module);
    const moduleAccuracy = moduleRow && moduleRow.total > 0 ? moduleRow.correct / moduleRow.total : mastery.accuracy;
    const nodeReasons = reasonsInRange.filter((entry) => entry.nodeId === node.id);
    const beforeReasons = reasonsBefore.filter((entry) => entry.nodeId === node.id);
    const found = diagnoseNode(mastery, nodeReasons, {
      moduleAccuracy,
      previousReasons: beforeReasons.length >= 3 ? beforeReasons : undefined,
    });
    diagnoses.push(...found);
    nodes.push({
      nodeId: node.id,
      label: node.label,
      module: node.module,
      score: mastery.score,
      level: mastery.level,
      delta: previousMastery.attempts >= 5 ? mastery.score - previousMastery.score : null,
      attempts: mastery.attempts,
      accuracy: mastery.accuracy,
      overtimeRate: mastery.overtimeRate,
      topReason: mastery.topReason,
      diagnoses: found,
    });
  }

  const measured = new Map<string, NodeMastery>();
  for (const node of input.nodes) {
    const current = input.reviews.filter((entry) => node.cardIds.includes(entry.cardId));
    measured.set(node.id, nodeMastery(node, input.cardOf, current, { reasons: reasonById, minSample: input.minSample }));
  }

  let correct = 0;
  let timed = 0;
  let overtime = 0;
  let minutes = 0;
  let wrong = 0;
  const days = new Set<string>();
  const cards = new Set<string>();
  for (const entry of inRange) {
    if (entry.rating >= 3) correct += 1;
    else wrong += 1;
    days.add(entry.day);
    cards.add(entry.cardId);
    const target = entry.targetMs ?? (input.cardOf(entry.cardId)?.targetSeconds ?? 0) * 1000;
    if (target > 0) {
      timed += 1;
      if (entry.durationMs > target * 1.2) overtime += 1;
    }
    if (Number.isFinite(entry.durationMs)) minutes += entry.durationMs / 60000;
  }

  const totals: PeriodTotals = {
    answers: inRange.length,
    cards: cards.size,
    activeDays: days.size,
    minutes: Math.round(minutes),
    accuracy: inRange.length > 0 ? correct / inRange.length : 0,
    overtimeRate: timed > 0 ? overtime / timed : 0,
    labelled: reasonsInRange.length,
    wrong,
    reasonCoverage: wrong > 0 ? Math.min(1, reasonsInRange.length / wrong) : 0,
  };

  const habit = globalHabit([...measured.values()], reasonsInRange);

  return {
    preset: input.preset,
    range,
    totals,
    nodes: nodes.sort((a, b) => a.score - b.score || b.attempts - a.attempts),
    sessions: deriveSessions(inRange),
    reasons: tallyReasons(reasonsInRange),
    weakest: topGaps([...measured.values()], diagnoses, 5),
    habit,
    measuredNodes: nodes.length,
  };
}
