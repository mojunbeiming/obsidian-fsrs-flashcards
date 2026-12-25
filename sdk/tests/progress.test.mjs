import assert from "node:assert/strict";
import { test } from "node:test";

import { daysBetween, localDay } from "../.build/clock.js";
import {
  cumulativeConsolidation,
  milestones,
  nodeHistory,
  progressDays,
  rangeStart,
  retentionCalibration,
  timeOfDayGrid,
  workloadForecast,
} from "../.build/progress.js";

const review = (over = {}) => ({
  id: "r1",
  cardId: "c1",
  deck: "A",
  rating: 3,
  stateBefore: "review",
  stateAfter: "review",
  intervalDays: 1,
  scheduledDays: 1,
  elapsedDays: 1,
  durationMs: 4000,
  reviewedAt: "2026-03-02T12:00:00Z",
  day: "2026-03-02",
  stability: 1,
  difficulty: 5,
  ...over,
});

const card = (over = {}) => ({
  id: "c1",
  file: "notes/a.md",
  kind: "basic",
  deck: "移动::企业",
  tags: [],
  state: "review",
  due: "2026-03-03",
  learningStep: null,
  stability: 1,
  difficulty: 5,
  reps: 1,
  lapses: 0,
  intervalDays: 1,
  lastReview: null,
  suspended: false,
  ...over,
});

const domain = () => ({
  id: "d",
  name: "d",
  weights: {},
  regions: [
    { id: "企业", name: "企业", motto: "" },
    { id: "常识", name: "常识", motto: "" },
  ],
  nodes: [
    { id: "all", name: "全部", region: "企业", deckPrefixes: ["移动"] },
    { id: "enterprise", name: "企业", region: "企业", deckPrefixes: ["移动::企业"] },
    { id: "common", name: "常识", region: "常识", deckPrefixes: ["移动::常识"] },
  ],
});

const approx = (actual, expected) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  "expected " + expected + ", got " + actual,
);

test("progressDays fills the window with zero days and handles an empty log", () => {
  const rows = progressDays([], "2026-03-03", 3);
  assert.deepEqual(rows.map((row) => row.day), ["2026-03-01", "2026-03-02", "2026-03-03"]);
  for (const row of rows) {
    assert.equal(row.reviews, 0);
    assert.equal(row.accuracy, 0);
    assert.equal(row.deltaS, 0);
    assert.deepEqual(row.rating, { again: 0, hard: 0, good: 0, easy: 0 });
  }
});

test("progressDays respects the window, excludes undone/practice and counts buckets", () => {
  const rows = progressDays([
    review({ id: "old", cardId: "a", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 10 }),
    review({ id: "new-1", cardId: "a", day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", stability: 15, rating: 3 }),
    review({ id: "lapse", cardId: "a", day: "2026-03-02", reviewedAt: "2026-03-02T13:00:00Z", stability: 12, rating: 1, durationMs: 4000 }),
    review({ id: "b-1", cardId: "b", day: "2026-03-03", reviewedAt: "2026-03-03T09:00:00Z", stability: 4, stateBefore: "new", rating: 3, durationMs: 20000 }),
    review({ id: "undone", cardId: "c", day: "2026-03-03", reviewedAt: "2026-03-03T10:00:00Z", stability: 100, undone: true }),
    review({ id: "practice", cardId: "d", day: "2026-03-03", reviewedAt: "2026-03-03T11:00:00Z", stability: 100, practice: true }),
    review({ id: "future", cardId: "e", day: "2026-03-04", reviewedAt: "2026-03-04T12:00:00Z", stability: 50 }),
  ], "2026-03-03", 2);

  assert.deepEqual(rows.map((row) => row.day), ["2026-03-02", "2026-03-03"]);
  const first = rows[0];
  assert.equal(first.reviews, 2);
  assert.equal(first.correct, 1);
  assert.equal(first.accuracy, 0.5);
  assert.equal(first.lapses, 1);
  assert.equal(first.newCards, 0);
  // 10 -> 15 gives +5 back; 15 -> 12 is a lapse and never subtracts.
  assert.equal(first.deltaS, 5);
  assert.deepEqual(first.rating, { again: 1, hard: 0, good: 1, easy: 0 });
  // 4s + 4s = 8s, rounded to one decimal of a minute.
  assert.equal(first.minutes, 0.1);

  const second = rows[1];
  assert.equal(second.reviews, 1);
  assert.equal(second.newCards, 1);
  assert.equal(second.deltaS, 4);
  assert.equal(second.rating.good, 1);
  assert.equal(second.minutes, 0.3);
});

test("progressDays clamps the window length and never throws on a bad today", () => {
  assert.deepEqual(progressDays([], "2026-03-03", 0).map((row) => row.day), ["2026-03-03"]);
  assert.deepEqual(progressDays([], "not-a-day", 7), []);
  assert.equal(progressDays([], "2026-03-03", 5000).length, 3650);
});

test("cumulativeConsolidation starts from the pre-window baseline and never subtracts", () => {
  const rows = cumulativeConsolidation([
    review({ id: "before", cardId: "a", day: "2026-02-25", reviewedAt: "2026-02-25T12:00:00Z", stability: 5 }),
    review({ id: "d1", cardId: "a", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 11 }),
    review({ id: "d2", cardId: "b", day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", stability: 4 }),
    review({ id: "lapse", cardId: "a", day: "2026-03-03", reviewedAt: "2026-03-03T10:00:00Z", stability: 8 }),
    review({ id: "d3", cardId: "b", day: "2026-03-03", reviewedAt: "2026-03-03T11:00:00Z", stability: 20 }),
  ], "2026-03-03", 3);

  assert.deepEqual(rows.map((row) => row.day), ["2026-03-01", "2026-03-02", "2026-03-03"]);
  assert.deepEqual(rows.map((row) => row.consolidated), [11, 15, 31]);
  assert.deepEqual(rows.map((row) => row.rankIndex), [1, 1, 2]);
  assert.deepEqual(rows.map((row) => row.rank), ["青铜", "青铜", "白银"]);
  const empty = cumulativeConsolidation([], "2026-03-03", 3);
  assert.deepEqual(empty.map((row) => row.consolidated), [0, 0, 0]);
  assert.deepEqual(empty.map((row) => row.rankIndex), [0, 0, 0]);
});

test("retentionCalibration replays the previous stability and keeps empty buckets", () => {
  const rows = retentionCalibration([
    review({ id: "a0", cardId: "a", stateBefore: "new", elapsedDays: 0, stability: 2, day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", rating: 3 }),
    review({ id: "a1", cardId: "a", stateBefore: "review", elapsedDays: 10, stability: 2.5, day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", rating: 3 }),
    review({ id: "a2", cardId: "a", stateBefore: "review", elapsedDays: 2, stability: 3, day: "2026-03-03", reviewedAt: "2026-03-03T12:00:00Z", rating: 1 }),
    review({ id: "b0", cardId: "b", stateBefore: "new", elapsedDays: 0, stability: 1, day: "2026-03-04", reviewedAt: "2026-03-04T12:00:00Z", rating: 3 }),
    review({ id: "b1", cardId: "b", stateBefore: "review", elapsedDays: 1, stability: 1.2, day: "2026-03-05", reviewedAt: "2026-03-05T12:00:00Z", rating: 3 }),
    review({ id: "b2", cardId: "b", stateBefore: "review", elapsedDays: 0, stability: 1.3, day: "2026-03-06", reviewedAt: "2026-03-06T12:00:00Z", rating: 2 }),
    review({ id: "b3", cardId: "b", stateBefore: "review", elapsedDays: 5, stability: 1.4, day: "2026-03-07", reviewedAt: "2026-03-07T12:00:00Z", rating: 4 }),
    review({ id: "c0", cardId: "c", stateBefore: "review", elapsedDays: 5, stability: 2, day: "2026-03-08", reviewedAt: "2026-03-08T12:00:00Z", rating: 1 }),
    review({ id: "c1", cardId: "c", stateBefore: "review", elapsedDays: 3, stability: 2.2, day: "2026-03-09", reviewedAt: "2026-03-09T12:00:00Z", rating: 1 }),
    review({ id: "undone", cardId: "d", stateBefore: "review", elapsedDays: 5, stability: 100, day: "2026-03-10", reviewedAt: "2026-03-10T12:00:00Z", undone: true }),
    review({ id: "practice", cardId: "e", stateBefore: "review", elapsedDays: 5, stability: 100, day: "2026-03-11", reviewedAt: "2026-03-11T12:00:00Z", practice: true }),
  ]);

  assert.deepEqual(rows.map((row) => row.label), ["0-60%", "60-70%", "70-80%", "80-90%", "90-100%"]);
  assert.deepEqual(rows.map((row) => row.samples), [0, 1, 1, 1, 2]);
  assert.deepEqual(rows.map((row) => row.observed), [0, 1, 1, 0, 0.5]);
  assert.equal(rows[0].predicted, 0.3);
  assert.ok(rows[1].predicted >= 0.6 && rows[1].predicted < 0.7);
  assert.ok(rows[2].predicted >= 0.7 && rows[2].predicted < 0.8);
  assert.ok(rows[3].predicted >= 0.8 && rows[3].predicted < 0.9);
  assert.ok(rows[4].predicted >= 0.9 && rows[4].predicted <= 1);
});

test("retentionCalibration returns five empty buckets for an empty log", () => {
  const rows = retentionCalibration([]);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((row) => row.samples), [0, 0, 0, 0, 0]);
  assert.deepEqual(rows.map((row) => row.observed), [0, 0, 0, 0, 0]);
  approx(rows[0].predicted, 0.3);
  approx(rows[1].predicted, 0.65);
  approx(rows[2].predicted, 0.75);
  approx(rows[3].predicted, 0.85);
  approx(rows[4].predicted, 0.95);
});

test("nodeHistory assigns each card to the longest prefix and carries snapshots forward", () => {
  const spec = domain();
  const cards = [
    card({ id: "c1", deck: "移动::企业::理念" }),
    card({ id: "c2", deck: "移动::企业::战略" }),
    card({ id: "c3", deck: "移动::常识::上" }),
    card({ id: "c4", deck: "移动::品牌" }),
    card({ id: "c5", deck: "其他::无主" }),
  ];
  const rows = nodeHistory(spec, [
    review({ id: "c1-1", cardId: "c1", deck: "移动::企业::理念", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 4 }),
    review({ id: "c2-1", cardId: "c2", deck: "移动::企业::战略", day: "2026-03-01", reviewedAt: "2026-03-01T13:00:00Z", stability: 8 }),
    review({ id: "c3-1", cardId: "c3", deck: "移动::常识::上", day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", stability: 3 }),
    review({ id: "c4-1", cardId: "c4", deck: "移动::品牌", day: "2026-03-02", reviewedAt: "2026-03-02T13:00:00Z", stability: 5 }),
    review({ id: "c5-1", cardId: "c5", deck: "其他::无主", day: "2026-03-02", reviewedAt: "2026-03-02T14:00:00Z", stability: 9 }),
    review({ id: "late", cardId: "c1", deck: "移动::企业::理念", day: "2026-03-04", reviewedAt: "2026-03-04T12:00:00Z", stability: 99 }),
  ], cards, "2026-03-03", 3);

  assert.deepEqual(Object.keys(rows).sort(), ["all", "common", "enterprise"]);
  assert.deepEqual(rows.enterprise, [
    { day: "2026-03-01", stability: 6, sample: 2 },
    { day: "2026-03-02", stability: 6, sample: 2 },
    { day: "2026-03-03", stability: 6, sample: 2 },
  ]);
  assert.deepEqual(rows.common, [
    { day: "2026-03-01", stability: 0, sample: 0 },
    { day: "2026-03-02", stability: 3, sample: 1 },
    { day: "2026-03-03", stability: 3, sample: 1 },
  ]);
  // "移动::品牌" only matches the parent node, not 移动::企业; a child card is
  // never double-counted in the parent either.
  assert.deepEqual(rows.all, [
    { day: "2026-03-01", stability: 0, sample: 0 },
    { day: "2026-03-02", stability: 5, sample: 1 },
    { day: "2026-03-03", stability: 5, sample: 1 },
  ]);
});

test("nodeHistory returns zeroed histories for an empty log", () => {
  const rows = nodeHistory(domain(), [], [], "2026-03-03", 2);
  for (const key of Object.keys(rows)) {
    assert.deepEqual(rows[key], [
      { day: "2026-03-02", stability: 0, sample: 0 },
      { day: "2026-03-03", stability: 0, sample: 0 },
    ]);
  }
});

test("workloadForecast folds overdue cards into day0 and falls back to 未分组", () => {
  const rows = workloadForecast([
    card({ id: "overdue", deck: "移动::企业::理念", due: "2026-02-28" }),
    card({ id: "today", deck: "移动::常识::上", due: "2026-03-03" }),
    card({ id: "tomorrow", deck: "外部::牌组", due: "2026-03-04" }),
    card({ id: "later", deck: "移动::品牌", due: "2026-03-05" }),
    card({ id: "suspended", deck: "移动::企业", due: "2026-03-03", suspended: true }),
    card({ id: "outside", deck: "移动::企业", due: "2026-03-20" }),
    card({
      id: "instant",
      deck: "移动::企业",
      due: new Date(2026, 2, 4, 12, 0, 0).toISOString(),
    }),
  ], domain(), "2026-03-03", 3);

  assert.deepEqual(rows.map((row) => row.day), ["2026-03-03", "2026-03-04", "2026-03-05"]);
  assert.deepEqual(rows.map((row) => row.total), [2, 2, 1]);
  assert.deepEqual(rows[0].byRegion, { 企业: 1, 常识: 1 });
  assert.deepEqual(rows[1].byRegion, { 未分组: 1, 企业: 1 });
  assert.deepEqual(rows[2].byRegion, { 企业: 1 });
});

test("workloadForecast returns zeroed days for empty or invalid input", () => {
  const rows = workloadForecast([], domain(), "2026-03-03", 2);
  assert.deepEqual(rows.map((row) => row.total), [0, 0]);
  assert.deepEqual(rows.map((row) => row.byRegion), [{}, {}]);
  assert.deepEqual(workloadForecast([], domain(), "bad", 2), []);
  assert.equal(workloadForecast([], domain(), "2026-03-03", 0).length, 1);
});

function localMoment(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function localReview(id, moment, over = {}) {
  return review({
    id,
    day: localDay(moment),
    reviewedAt: moment.toISOString(),
    ...over,
  });
}

test("timeOfDayGrid uses local hours and skips undone/practice", () => {
  const mondayMorning = localMoment(2026, 3, 2, 8, 30);
  const mondayNight = localMoment(2026, 3, 2, 23, 10);
  const tuesdayMidnight = localMoment(2026, 3, 3, 0, 5);
  const tuesdayAfternoon = localMoment(2026, 3, 3, 13, 0);
  const beforeWindow = localMoment(2026, 3, 1, 10, 0);
  const afterWindow = localMoment(2026, 3, 4, 10, 0);

  const grid = timeOfDayGrid([
    localReview("m1", mondayMorning),
    localReview("m2", mondayNight),
    localReview("t1", tuesdayMidnight),
    localReview("t2", tuesdayAfternoon),
    localReview("old", beforeWindow),
    localReview("future", afterWindow),
    localReview("undone", mondayMorning, { undone: true }),
    localReview("practice", tuesdayAfternoon, { practice: true }),
  ], "2026-03-03", 2);

  assert.equal(grid.length, 42);
  const cell = (moment) => grid.find((item) => item.dayOfWeek === moment.getDay() && item.bucket === Math.floor(moment.getHours() / 4));
  assert.equal(cell(mondayMorning).count, 1);
  assert.equal(cell(mondayNight).count, 1);
  assert.equal(cell(tuesdayMidnight).count, 1);
  assert.equal(cell(tuesdayAfternoon).count, 1);
  assert.equal(grid.reduce((sum, item) => sum + item.count, 0), 4);
});

test("timeOfDayGrid still returns the full 7x6 grid for an empty log", () => {
  const grid = timeOfDayGrid([], "2026-03-03", 2);
  assert.equal(grid.length, 42);
  assert.equal(grid.every((item) => item.count === 0), true);
  assert.equal(new Set(grid.map((item) => item.dayOfWeek + ":" + item.bucket)).size, 42);
});

test("milestones reports each rank crossing once, in day order", () => {
  const rows = milestones([
    review({ id: "a1", cardId: "a", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 12 }),
    review({ id: "a2", cardId: "a", day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", stability: 35 }),
    review({ id: "a3", cardId: "a", day: "2026-03-03", reviewedAt: "2026-03-03T12:00:00Z", stability: 80 }),
    review({ id: "a4", cardId: "a", day: "2026-03-03", reviewedAt: "2026-03-03T13:00:00Z", stability: 85 }),
    review({ id: "b1", cardId: "b", day: "2026-03-03", reviewedAt: "2026-03-03T14:00:00Z", stability: 5 }),
  ], "2026-03-03", 3);

  assert.deepEqual(rows, [
    { day: "2026-03-01", label: "青铜", kind: "rank" },
    { day: "2026-03-02", label: "白银", kind: "rank" },
    { day: "2026-03-03", label: "黄金", kind: "rank" },
  ]);
});

test("milestones does not replay ranks already held before the window", () => {
  const rows = milestones([
    review({ id: "c0", cardId: "c", day: "2026-02-28", reviewedAt: "2026-02-28T12:00:00Z", stability: 100 }),
    review({ id: "c1", cardId: "c", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 150 }),
  ], "2026-03-03", 3);

  assert.deepEqual(rows, [{ day: "2026-03-01", label: "铂金", kind: "rank" }]);
});

test("a single day that crosses several ranks records each rank once", () => {
  const rows = milestones([
    review({ id: "d1", cardId: "d", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 150 }),
    review({ id: "d2", cardId: "d", day: "2026-03-02", reviewedAt: "2026-03-02T12:00:00Z", stability: 151 }),
  ], "2026-03-03", 3);

  assert.deepEqual(rows.map((row) => row.label), ["青铜", "白银", "黄金", "铂金"]);
  assert.equal(rows.every((row) => row.day === "2026-03-01"), true);
  assert.equal(new Set(rows.map((row) => row.label)).size, rows.length);
});

test("milestones ignores empty logs and undone answers", () => {
  assert.deepEqual(milestones([], "2026-03-03", 3), []);
  assert.deepEqual(milestones([
    review({ id: "u", cardId: "u", day: "2026-03-01", reviewedAt: "2026-03-01T12:00:00Z", stability: 1000, undone: true }),
    review({ id: "p", cardId: "p", day: "2026-03-01", reviewedAt: "2026-03-01T13:00:00Z", stability: 1000, practice: true }),
  ], "2026-03-03", 3), []);
});

test("rangeStart shifts by days-1 and clamps the window length", () => {
  assert.equal(rangeStart("2026-03-10", 7), "2026-03-04");
  assert.equal(rangeStart("2026-03-10", 1), "2026-03-10");
  assert.equal(rangeStart("2026-03-10", 0), "2026-03-10");
  assert.equal(rangeStart("2026-03-10", -5), "2026-03-10");
  assert.equal(daysBetween(rangeStart("2026-03-10", 5000), "2026-03-10"), 3649);
  assert.equal(rangeStart("not-a-day", 7), "not-a-day");
  approx(daysBetween(rangeStart("2026-03-10", 2.9), "2026-03-10"), 1);
});
