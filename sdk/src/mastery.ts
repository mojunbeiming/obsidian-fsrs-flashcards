/**
 * How well one knowledge point (a training group) is actually held.
 *
 * The score is the dashboard's formula, applied per node instead of globally:
 * 0.4 speed + 0.4 accuracy + 0.2 transfer. The three are kept separate in the
 * result because "slow but right" and "fast but wrong" need different work, and
 * collapsing them into one number is what makes a dashboard useless.
 *
 * Pure: cards and review entries in, a measurement out.
 */
import type { Card, ReviewEntry } from "./types";
import type { SkillNode } from "./skills";

export type MasteryLevel = "insufficient" | "novice" | "slow" | "pass" | "auto";

export interface NodeMastery {
  nodeId: string;
  label: string;
  module: string;
  /** Answers counted: not undone. Practice answers count, because they show the skill. */
  attempts: number;
  correct: number;
  accuracy: number;
  /** Median seconds per answer, over answers that carried a target. */
  medianSeconds: number | null;
  /** The median target of the same answers, in seconds. */
  medianTargetSeconds: number | null;
  /** target/actual, clamped to [0,1]. Null when no answer carried a target. */
  speedScore: number | null;
  /** Share of cards answered correctly on two or more different days. */
  transferScore: number | null;
  /** 0-100. Always present so a list can be sorted; read level for the caveat. */
  score: number;
  level: MasteryLevel;
  /** Wilson lower bound on accuracy: the honest half of a small sample. */
  confidence: number;
  overtimeRate: number;
  distinctDays: number;
  lastDay: string | null;
  /** The most common reason code, when reasons were collected. */
  topReason: string | null;
}

/** Answers longer than this are pauses, not thinking; they are not speed data. */
const MAX_SPEED_SECONDS = 180;
/** Below this, the "answer" was a reflex or a mis-click. */
const MIN_SPEED_MS = 800;
/** An answer over 1.2x its target counts as overtime, matching the plan. */
export const OVERTIME_FACTOR = 1.2;
/** Under this many answers a level is not claimed. */
export const MIN_MASTERY_SAMPLE = 5;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Wilson score lower bound, so three lucky answers do not read as mastery. */
export function wilsonLower(correct: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = correct / total;
  const denominator = 1 + (z * z) / total;
  const centre = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return clamp01((centre - margin) / denominator);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** The level a 0-100 score falls in, with the dashboard's own boundaries. */
export function levelOf(score: number): MasteryLevel {
  if (score < 40) return "novice";
  if (score < 60) return "slow";
  if (score < 80) return "pass";
  return "auto";
}

export interface MasteryOptions {
  /** Reasons keyed by review id, already resolved to the latest label. */
  reasons?: ReadonlyMap<string, string>;
  /** Answers needed before a level is claimed. Defaults to MIN_MASTERY_SAMPLE. */
  minSample?: number;
}

/**
 * Measure one node.
 *
 * Practice answers count as attempts because they show the skill; they are
 * excluded from nothing here, deliberately -- unlike retention, which is about
 * the schedule and must not be fed drills.
 */
export function nodeMastery(
  node: SkillNode,
  cardOf: (id: string) => Card | undefined,
  reviews: readonly ReviewEntry[],
  options: MasteryOptions = {},
): NodeMastery {
  const ids = new Set(node.cardIds);
  const relevant = reviews.filter((entry) => ids.has(entry.cardId) && !entry.undone);

  let correct = 0;
  const speedRatios: number[] = [];
  const actualSeconds: number[] = [];
  const targetSeconds: number[] = [];
  let timed = 0;
  let overtime = 0;
  const days = new Set<string>();
  const perCardDays = new Map<string, Set<string>>();
  const correctDays = new Map<string, Set<string>>();
  const reasonCounts = new Map<string, number>();

  for (const entry of relevant) {
    if (entry.rating >= 3) correct += 1;
    days.add(entry.day);
    if (!perCardDays.has(entry.cardId)) perCardDays.set(entry.cardId, new Set());
    (perCardDays.get(entry.cardId) as Set<string>).add(entry.day);
    if (entry.rating >= 3) {
      if (!correctDays.has(entry.cardId)) correctDays.set(entry.cardId, new Set());
      (correctDays.get(entry.cardId) as Set<string>).add(entry.day);
    }
    const target = entry.targetMs ?? (cardOf(entry.cardId)?.targetSeconds ?? 0) * 1000;
    const ms = entry.durationMs;
    if (target > 0 && ms >= MIN_SPEED_MS && ms <= MAX_SPEED_SECONDS * 1000) {
      speedRatios.push(target / ms);
      actualSeconds.push(ms / 1000);
      targetSeconds.push(target / 1000);
      timed += 1;
      if (ms > target * OVERTIME_FACTOR) overtime += 1;
    }
    const reason = options.reasons?.get(entry.id);
    if (reason) reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  }

  const attempts = relevant.length;
  const accuracy = attempts > 0 ? correct / attempts : 0;
  const speedScoreRaw = median(speedRatios);
  const speedScore = speedScoreRaw === null ? null : clamp01(speedScoreRaw);

  let transferCorrect = 0;
  let transferTotal = 0;
  for (const [cardId, daySet] of perCardDays) {
    if (daySet.size < 2) continue;
    transferTotal += 1;
    const goodDays = correctDays.get(cardId);
    if (goodDays && goodDays.size >= 2) transferCorrect += 1;
  }
  const transferScore = transferTotal > 0 ? transferCorrect / transferTotal : null;

  const confidence = wilsonLower(correct, attempts);
  const speedPart = speedScore ?? accuracy;
  const transferPart = transferScore ?? accuracy;
  const score = Math.round(100 * (0.4 * speedPart + 0.4 * accuracy + 0.2 * transferPart));

  let topReason: string | null = null;
  let topCount = 0;
  for (const [code, count] of reasonCounts) {
    if (count > topCount) {
      topReason = code;
      topCount = count;
    }
  }

  return {
    nodeId: node.id,
    label: node.label,
    module: node.module,
    attempts,
    correct,
    accuracy,
    medianSeconds: median(actualSeconds),
    medianTargetSeconds: median(targetSeconds),
    speedScore,
    transferScore,
    score,
    level: attempts < (options.minSample ?? MIN_MASTERY_SAMPLE) ? "insufficient" : levelOf(score),
    confidence,
    overtimeRate: timed > 0 ? overtime / timed : 0,
    distinctDays: days.size,
    lastDay: relevant.length > 0 ? (relevant[relevant.length - 1] as ReviewEntry).day : null,
    topReason,
  };
}

/** The label the UI prints for a level. */
export function levelLabel(level: MasteryLevel): string {
  switch (level) {
    case "insufficient":
      return "样本不足";
    case "novice":
      return "未入门";
    case "slow":
      return "会做但慢";
    case "pass":
      return "达标";
    case "auto":
      return "自动化";
  }
}
