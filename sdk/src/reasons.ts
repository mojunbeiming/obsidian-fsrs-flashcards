/**
 * Why an answer was wrong, in one small vocabulary.
 *
 * The codes are the dashboard's own (K 知识缺口 / M 方法选错 / C 计算错 /
 * R 读题错 / T 超时), kept stable because they are compared across weeks. A
 * label is stored as a one-line JSON record next to the review id, never on the
 * card: a card's reason changes with the attempt, and history is append-only.
 *
 * Pure: values in, values out.
 */

export type ReasonCode = "K" | "M" | "C" | "R" | "T";

/** The second level, offered only when it helps the fix. */
export type ReasonSub = "K1" | "K2" | "M1" | "M2" | "C1" | "C2" | "R1" | "R2";

export interface ReasonEntry {
  /** The review this explains. Last record per review wins. */
  reviewId: string;
  cardId: string;
  /** The knowledge node at the moment of labelling; a snapshot on purpose. */
  nodeId?: string;
  code: ReasonCode;
  sub?: ReasonSub;
  /** ISO-8601 UTC instant of the label. */
  at: string;
  /** "answer" when collected on the answer screen, "backfill" when later. */
  source: "answer" | "backfill";
}

export const REASON_CODES: readonly ReasonCode[] = ["K", "M", "C", "R", "T"] as const;

export const REASON_LABEL: Record<ReasonCode, string> = {
  K: "知识缺口",
  M: "方法选错",
  C: "计算错",
  R: "读题错",
  T: "超时",
};

/** One line that says what to do about it. */
export const REASON_ADVICE: Record<ReasonCode, string> = {
  K: "回到概念/规律本身：补一张卡，再重读一遍对应小节。",
  M: "先判断考什么再动笔：把这类题的识别标志写在卡正面。",
  C: "把这一步拆成两步写下来，并换更稳的算法。",
  R: "圈出问法与条件再选：错一次就抄一遍题干。",
  T: "这类题先求准再求快，然后按目标时间做基础组。",
};

export const REASON_SUB_LABEL: Record<ReasonSub, string> = {
  K1: "没学过",
  K2: "记混了",
  M1: "没看出考什么",
  M2: "选错招",
  C1: "口算错",
  C2: "步骤漏",
  R1: "看错问法",
  R2: "漏条件",
};

export const REASON_SUBS: Record<ReasonCode, readonly ReasonSub[]> = {
  K: ["K1", "K2"],
  M: ["M1", "M2"],
  C: ["C1", "C2"],
  R: ["R1", "R2"],
  T: [],
};

export function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === "string" && (REASON_CODES as readonly string[]).includes(value);
}

/** The label in force for each review: the last record written wins. */
export function latestPerReview(entries: readonly ReasonEntry[]): Map<string, ReasonEntry> {
  const map = new Map<string, ReasonEntry>();
  for (const entry of entries) map.set(entry.reviewId, entry);
  return map;
}

/** The main code per review, the shape mastery and diagnosis consume. */
export function codePerReview(entries: readonly ReasonEntry[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const [reviewId, entry] of latestPerReview(entries)) map.set(reviewId, entry.code);
  return map;
}

export interface ReasonCount {
  code: ReasonCode;
  count: number;
  share: number;
}

/** Counts by main code, highest first, shares against the labelled total. */
export function tallyReasons(entries: readonly ReasonEntry[], subs = false): ReasonCount[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = subs && entry.sub ? entry.sub : entry.code;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  return [...counts.entries()]
    .map(([code, count]) => ({ code: code as ReasonCode, count, share: total > 0 ? count / total : 0 }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}
