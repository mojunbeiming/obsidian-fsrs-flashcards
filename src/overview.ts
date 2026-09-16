/**
 * The home dashboard's numbers, as pure functions.
 *
 * `heat.ts` already owns the calendar grid; this module only turns the review
 * log into per-day activity and an overview. Nothing here touches Obsidian.
 */
import type { Card, ReviewEntry } from "../sdk/src/types";
import type { QueuePlan } from "../sdk/src/queue";
import { isDue } from "../sdk/src/queue";
import { addDays } from "../sdk/src/clock";
import { buildWeekGrid, buildYearGrid, streakFrom, type HeatGrid } from "../sdk/src/heat";

export interface DayActivity {
  day: string;
  cards: number;
  reviews: number;
  correct: number;
  again: number;
  minutes: number;
}

export interface OverviewStats {
  total: number;
  dueToday: number;
  dueAll: number;
  newCount: number;
  learning: number;
  review: number;
  suspended: number;
  orphaned: number;
  reviewedToday: number;
  streak: number;
  last7: number;
  last30: number;
  againRate30: number;
  minutesToday: number;
  listCount: number;
}

export function activityByDay(
  reviews: readonly ReviewEntry[],
  options: { includePractice?: boolean } = {},
): Map<string, DayActivity> {
  const includePractice = options.includePractice !== false;
  const raw = new Map<string, { cards: Set<string>; reviews: number; correct: number; again: number; minutes: number }>();
  for (const entry of reviews) {
    if (!entry || entry.undone) continue;
    if (!includePractice && entry.practice) continue;
    const day = entry.day;
    if (!day) continue;
    let bucket = raw.get(day);
    if (!bucket) {
      bucket = { cards: new Set(), reviews: 0, correct: 0, again: 0, minutes: 0 };
      raw.set(day, bucket);
    }
    bucket.cards.add(entry.cardId);
    bucket.reviews += 1;
    if (entry.rating === 1) bucket.again += 1;
    else bucket.correct += 1;
    bucket.minutes += Math.max(0, entry.durationMs || 0) / 60000;
  }
  const out = new Map<string, DayActivity>();
  for (const [day, bucket] of raw) {
    out.set(day, {
      day,
      cards: bucket.cards.size,
      reviews: bucket.reviews,
      correct: bucket.correct,
      again: bucket.again,
      minutes: Math.round(bucket.minutes),
    });
  }
  return out;
}

export function overviewStats(input: {
  cards: readonly Card[];
  activity: Map<string, DayActivity>;
  today: string;
  queue: QueuePlan;
  now: number;
  listCount: number;
}): OverviewStats {
  const { cards, activity, today, queue, now } = input;
  const activeDays = [...activity.keys()].sort();
  const window = (days: number): number => {
    let sum = 0;
    for (let index = 0; index < days; index += 1) {
      sum += activity.get(addDays(today, -index))?.cards ?? 0;
    }
    return sum;
  };
  const last30Days = Array.from({ length: 30 }, (_value, index) => addDays(today, -index));
  let reviews30 = 0;
  let again30 = 0;
  for (const day of last30Days) {
    const item = activity.get(day);
    if (!item) continue;
    reviews30 += item.reviews;
    again30 += item.again;
  }
  const todayActivity = activity.get(today);
  return {
    total: cards.length,
    dueToday: queue.counts.total,
    dueAll: cards.filter((card) => !card.suspended && !card.orphaned && isDue(card, now)).length,
    newCount: cards.filter((card) => card.state === "new" && !card.suspended && !card.orphaned).length,
    learning: cards.filter((card) => card.state === "learning" || card.state === "relearning").length,
    review: cards.filter((card) => card.state === "review").length,
    suspended: cards.filter((card) => card.suspended).length,
    orphaned: cards.filter((card) => card.orphaned).length,
    reviewedToday: todayActivity?.cards ?? 0,
    streak: streakFrom(activeDays, today).current,
    last7: window(7),
    last30: window(30),
    againRate30: reviews30 ? again30 / reviews30 : 0,
    minutesToday: todayActivity?.minutes ?? 0,
    listCount: input.listCount,
  };
}

export function heatValues(activity: Map<string, DayActivity>): {
  values: Record<string, number>;
  details: Record<string, string>;
} {
  const values: Record<string, number> = {};
  const details: Record<string, string> = {};
  for (const [day, item] of activity) {
    values[day] = item.cards;
    details[day] =
      `${day}  ${item.cards} 张卡  ${item.reviews} 次作答` +
      (item.again ? `  重来 ${item.again} 次` : "") +
      (item.minutes ? `  ${item.minutes} 分钟` : "");
  }
  return { values, details };
}

/** Quantile levels over the non-zero days; fixed thresholds when data is thin. */
export function heatLevel(values: number[]): (value: number) => number {
  const positive = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (positive.length < 4) {
    return (value) => (value <= 0 ? 0 : value <= 2 ? 1 : value <= 5 ? 2 : value <= 10 ? 3 : 4);
  }
  const q = (p: number) => positive[Math.min(positive.length - 1, Math.floor(p * positive.length))] ?? 0;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  return (value) => (value <= 0 ? 0 : value <= q1 ? 1 : value <= q2 ? 2 : value <= q3 ? 3 : 4);
}

export function weekGrid(activity: Map<string, DayActivity>, today: string, weeks: number): HeatGrid {
  const { values, details } = heatValues(activity);
  return buildWeekGrid(values, today, weeks, details, heatLevel(Object.values(values)));
}

export function yearGrid(activity: Map<string, DayActivity>, year: number, today: string): HeatGrid {
  const { values, details } = heatValues(activity);
  return buildYearGrid(values, year, today, details, heatLevel(Object.values(values)));
}

export interface TrendPoint {
  day: string;
  cards: number;
}

export function recentTrend(activity: Map<string, DayActivity>, today: string, days: number): TrendPoint[] {
  const out: TrendPoint[] = [];
  for (let index = days - 1; index >= 0; index -= 1) {
    const day = addDays(today, -index);
    out.push({ day, cards: activity.get(day)?.cards ?? 0 });
  }
  return out;
}