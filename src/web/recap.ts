/**
 * The daily recap: the day's review, turned into a few sentences.
 *
 * This is the "复盘" the home page shows the first time a device connects each
 * day. It is deliberately *not* a model call: the numbers are already in the
 * review log, and a sentence built from them is both instant and honest. When a
 * person wants prose, the AI helper on the same page can polish it -- but the
 * recap itself must work with no key, no network and no quota.
 *
 * Pure: the caller supplies the reviews, the wrong list and the task counts.
 */

import type { WebRecap, WebWrongEntry } from "./protocol";

export interface RecapReview {
  cardId: string;
  deck: string;
  rating: number;
  day: string;
  reviewedAt: string;
  durationMs: number;
  stateBefore: string;
}

export interface RecapInput {
  day: string;
  now: number;
  reviews: readonly RecapReview[];
  wrong: readonly WebWrongEntry[];
  streak: number;
  tasksDone: number;
  tasksOpen: number;
}

function percent(value: number): number {
  return Math.round(value * 100);
}

/**
 * How much of one review can count as study time.
 *
 * The client starts its timer when a card renders and only stops it on the next
 * card, so a tab left open overnight used to add hours to one review (nine
 * cards once added up to 405 minutes). Five minutes is already generous for a
 * flashcard; anything longer is a page left open, not attention.
 */
export const REVIEW_ACTIVE_CAP_MS = 5 * 60_000;

function activeMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, REVIEW_ACTIVE_CAP_MS);
}

export function buildRecap(input: RecapInput): WebRecap {
  const todays = input.reviews.filter((review) => review.day === input.day);
  const unique = new Set(todays.map((review) => review.cardId));
  const correct = todays.filter((review) => review.rating >= 3).length;
  const newCards = todays.filter((review) => review.stateBefore === "new").length;
  const totalMs = todays.reduce((sum, review) => sum + activeMs(review.durationMs), 0);
  const minutes = todays.length ? Math.max(1, Math.round(totalMs / 60_000)) : 0;
  const accuracy = todays.length ? correct / todays.length : 0;

  const byDeck = new Map<string, { count: number; correct: number }>();
  for (const review of todays) {
    const bucket = byDeck.get(review.deck) ?? { count: 0, correct: 0 };
    bucket.count += 1;
    if (review.rating >= 3) bucket.correct += 1;
    byDeck.set(review.deck, bucket);
  }
  let weakestDeck: WebRecap["weakestDeck"] = null;
  const decks = [...byDeck.entries()];
  if (decks.length) {
    // A deck reviewed once is noise, not a weakness: prefer decks with at least
    // three reviews, and fall back to whatever is there on a light day.
    const eligible = decks.filter(([, bucket]) => bucket.count >= 3);
    const pool = eligible.length ? eligible : decks;
    const ranked = pool
      .map(([name, bucket]) => ({ name, accuracy: bucket.correct / bucket.count, count: bucket.count }))
      .sort((a, b) => a.accuracy - b.accuracy || b.count - a.count);
    if (ranked[0]) weakestDeck = ranked[0];
  }

  const lines: string[] = [];
  if (todays.length) {
    lines.push("今天复习了 " + todays.length + " 张，答对 " + correct + " 张（" + percent(accuracy) + "%）。");
    lines.push(
      newCards > 0
        ? "其中新卡 " + newCards + " 张，用时约 " + minutes + " 分钟。"
        : "用时约 " + minutes + " 分钟，没有新卡。",
    );
  } else {
    lines.push("今天还没有复习记录，先从到期卡片开始。");
  }
  if (weakestDeck) {
    lines.push(
      "最薄弱的是「" + weakestDeck.name + "」，正确率 " + percent(weakestDeck.accuracy) + "%（" + weakestDeck.count + " 张）。",
    );
  }
  if (input.wrong.length) {
    lines.push("错题里还有 " + input.wrong.length + " 张没稳住，复习会优先安排。");
  }
  if (input.tasksDone + input.tasksOpen > 0) {
    lines.push("任务完成 " + input.tasksDone + " 项，还有 " + input.tasksOpen + " 项待办。");
  }
  if (input.streak > 1) lines.push("已经连续复习 " + input.streak + " 天，保持住。");

  return {
    day: input.day,
    reviews: todays.length,
    uniqueCards: unique.size,
    correct,
    accuracy,
    newCards,
    minutes,
    streak: input.streak,
    tasksDone: input.tasksDone,
    tasksOpen: input.tasksOpen,
    weakestDeck,
    wrong: input.wrong.slice(0, 5),
    lines: lines.slice(0, 6),
    generatedAt: input.now,
  };
}
