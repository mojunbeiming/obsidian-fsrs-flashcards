import assert from "node:assert/strict";
import { test } from "node:test";
import { activityByDay, heatLevel, heatValues, overviewStats, recentTrend } from "../.build/overview.js";

const entry = (over = {}) => ({
  id: over.id ?? `r-${Math.random()}`,
  cardId: over.cardId ?? "c1",
  deck: "D",
  rating: over.rating ?? 3,
  stateBefore: "review",
  stateAfter: "review",
  intervalDays: 1,
  scheduledDays: 1,
  elapsedDays: 1,
  durationMs: over.durationMs ?? 60000,
  reviewedAt: `${over.day ?? "2026-03-05"}T10:00:00.000Z`,
  day: over.day ?? "2026-03-05",
  stability: 1,
  difficulty: 1,
  ...(over.undone ? { undone: true } : {}),
  ...(over.practice ? { practice: true } : {}),
});

const card = (id, over = {}) => ({
  id, file: "n.md", kind: "basic", deck: "D", tags: [], state: over.state ?? "review",
  due: over.due ?? "2026-03-05", learningStep: null, stability: 1, difficulty: 1,
  reps: 1, lapses: 0, intervalDays: 1, lastReview: null, suspended: false, ...over,
});

test("activity counts distinct cards, not raw answers", () => {
  const activity = activityByDay([entry({ cardId: "a" }), entry({ cardId: "a" }), entry({ cardId: "b", rating: 1 })]);
  const day = activity.get("2026-03-05");
  assert.equal(day.cards, 2);
  assert.equal(day.reviews, 3);
  assert.equal(day.again, 1);
  assert.equal(day.correct, 2);
  assert.equal(day.minutes, 3);
});

test("undone entries are ignored and practice is included by default", () => {
  const activity = activityByDay([
    entry({ cardId: "a", undone: true }),
    entry({ cardId: "b", practice: true }),
  ]);
  assert.deepEqual([...activity.keys()], ["2026-03-05"]);
  assert.equal(activity.get("2026-03-05").cards, 1);
  const withoutPractice = activityByDay([entry({ cardId: "b", practice: true })], { includePractice: false });
  assert.equal(withoutPractice.size, 0);
});

test("overview stats read the queue and the activity", () => {
  const activity = activityByDay([entry({ cardId: "a" }), entry({ cardId: "b", day: "2026-03-04" })]);
  const queue = { order: [], counts: { new: 1, learning: 2, review: 3, total: 6 }, limits: { new: 20, review: 200 }, progress: { reviewsDone: 0, newDone: 0 }, remaining: { new: 1, review: 3 } };
  const stats = overviewStats({
    cards: [card("a"), card("b", { suspended: true }), card("c", { due: "2099-01-01" })],
    activity,
    today: "2026-03-05",
    queue,
    now: Date.parse("2026-03-05T12:00:00Z"),
    listCount: 2,
  });
  assert.equal(stats.total, 3);
  assert.equal(stats.dueToday, 6);
  assert.equal(stats.dueAll, 1);
  assert.equal(stats.reviewedToday, 1);
  assert.equal(stats.last7, 2);
  assert.equal(stats.listCount, 2);
  assert.equal(stats.learning, 0);
});

test("heat level is monotone and falls back for thin data", () => {
  const thin = heatLevel([1, 2, 3]);
  assert.equal(thin(0), 0);
  assert.equal(thin(1), 1);
  assert.equal(thin(20), 4);
  const rich = heatLevel([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const values = [0, 1, 3, 5, 8, 10].map(rich);
  for (let index = 1; index < values.length; index += 1) assert.ok(values[index] >= values[index - 1]);
});

test("heat values and recent trend feed the grid", () => {
  const activity = activityByDay([entry({ cardId: "a" }), entry({ cardId: "b", day: "2026-03-03" })]);
  const { values, details } = heatValues(activity);
  assert.equal(values["2026-03-05"], 1);
  assert.ok(details["2026-03-03"].includes("1 张卡"));
  const trend = recentTrend(activity, "2026-03-05", 3);
  assert.deepEqual(trend.map((point) => point.cards), [1, 0, 1]);
});