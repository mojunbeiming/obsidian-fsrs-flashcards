import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_PLAN_HORIZON_DAYS,
  milestonesOf,
  normalizePlan,
  planProgress,
  validatePlan,
} from "../.build/plan.js";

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

const basePlan = (over = {}) => ({
  version: 1,
  id: "p1",
  title: "冲刺",
  createdAt: "2026-02-01T00:00:00.000Z",
  updatedAt: "2026-02-02T00:00:00.000Z",
  createdBy: "agent",
  goal: { examDay: "2026-03-04", targetScore: 80, dailyMinutes: 60, notes: "每天两小时" },
  horizon: { startDay: "2026-03-01", endDay: "2026-03-05" },
  targets: [{ deck: "A", newPerDay: 5, reviewsPerDay: 10, minutesPerDay: 30 }],
  milestones: [{ day: "2026-03-03", label: "阶段一", kind: "goal" }],
  applyToQueue: true,
  ...over,
});

function dayReviews(day, count, options = {}) {
  const newCount = options.newCount ?? 0;
  const rating = options.rating ?? 3;
  const durationMs = options.durationMs ?? 4000;
  return Array.from({ length: count }, (_, index) => review({
    id: day + "-" + index,
    cardId: "c" + index,
    day,
    reviewedAt: day + "T12:00:00Z",
    stateBefore: index < newCount ? "new" : "review",
    rating,
    durationMs,
  }));
}

test("normalizePlan keeps the whitelist, trims text and de-duplicates decks", () => {
  const plan = normalizePlan({
    ...basePlan(),
    id: "  p1  ",
    title: "  冲刺计划  ",
    extra: "discard me",
    targets: [
      { deck: " A ", newPerDay: 5, reviewsPerDay: 10, minutesPerDay: 30, note: "drop" },
      { deck: "A", newPerDay: 99, reviewsPerDay: 99, minutesPerDay: 99 },
      { deck: "B", newPerDay: 1.6, reviewsPerDay: 0, minutesPerDay: 1440 },
    ],
  });
  assert.ok(plan);
  assert.equal(plan.id, "p1");
  assert.equal(plan.title, "冲刺计划");
  assert.equal(plan.targets.length, 2);
  assert.equal(plan.targets[0].deck, "A");
  // The first entry wins: a duplicate is a repeat, not a new target.
  assert.equal(plan.targets[0].newPerDay, 5);
  assert.equal(plan.targets[1].newPerDay, 2);
  assert.equal("extra" in plan, false);
  assert.equal("note" in plan.targets[0], false);
});

test("normalizePlan fills safe defaults for omitted optional children", () => {
  const { goal, targets, milestones, applyToQueue, createdBy, ...rest } = basePlan();
  void goal; void targets; void milestones; void applyToQueue; void createdBy;
  const plan = normalizePlan(rest);
  assert.ok(plan);
  assert.deepEqual(plan.goal, { examDay: null, targetScore: null, dailyMinutes: 30, notes: "" });
  assert.deepEqual(plan.targets, []);
  assert.deepEqual(plan.milestones, []);
  assert.equal(plan.applyToQueue, false);
  assert.equal(plan.createdBy, "user");
});

test("normalizePlan rejects structural and numeric violations", () => {
  const cases = [
    ["not an object", null],
    ["array", []],
    ["version", { ...basePlan(), version: 2 }],
    ["empty id", { ...basePlan(), id: "   " }],
    ["empty title", { ...basePlan(), title: "" }],
    ["bad createdAt", { ...basePlan(), createdAt: "nope" }],
    ["bad updatedAt", { ...basePlan(), updatedAt: "" }],
    ["bad createdBy", { ...basePlan(), createdBy: "robot" }],
    ["bad startDay", { ...basePlan(), horizon: { startDay: "2026-02-30", endDay: "2026-03-05" } }],
    ["end before start", { ...basePlan(), horizon: { startDay: "2026-03-05", endDay: "2026-03-01" } }],
    ["bad examDay", { ...basePlan(), goal: { ...basePlan().goal, examDay: "2026-02-30" } }],
    ["score too high", { ...basePlan(), goal: { ...basePlan().goal, targetScore: 101 } }],
    ["score too low", { ...basePlan(), goal: { ...basePlan().goal, targetScore: -1 } }],
    ["dailyMinutes too low", { ...basePlan(), goal: { ...basePlan().goal, dailyMinutes: 0 } }],
    ["dailyMinutes too high", { ...basePlan(), goal: { ...basePlan().goal, dailyMinutes: 1441 } }],
    ["target deck", { ...basePlan(), targets: [{ deck: " ", newPerDay: 1, reviewsPerDay: 1, minutesPerDay: 1 }] }],
    ["target new", { ...basePlan(), targets: [{ deck: "A", newPerDay: 201, reviewsPerDay: 1, minutesPerDay: 1 }] }],
    ["target reviews", { ...basePlan(), targets: [{ deck: "A", newPerDay: 1, reviewsPerDay: -1, minutesPerDay: 1 }] }],
    ["target minutes", { ...basePlan(), targets: [{ deck: "A", newPerDay: 1, reviewsPerDay: 1, minutesPerDay: 1441 }] }],
    ["milestone day", { ...basePlan(), milestones: [{ day: "2026-02-30", label: "x", kind: "goal" }] }],
    ["milestone label", { ...basePlan(), milestones: [{ day: "2026-03-02", label: "  ", kind: "goal" }] }],
    ["milestone kind", { ...basePlan(), milestones: [{ day: "2026-03-02", label: "x", kind: "bad" }] }],
    ["milestone value", { ...basePlan(), milestones: [{ day: "2026-03-02", label: "x", kind: "goal", value: Infinity }] }],
    ["applyToQueue", { ...basePlan(), applyToQueue: "yes" }],
    ["horizon too long", { ...basePlan(), horizon: { startDay: "2024-01-01", endDay: "2026-01-01" } }],
  ];
  for (const [label, value] of cases) {
    assert.equal(normalizePlan(value), null, label);
  }
});

test("the horizon limit is inclusive and counted in whole days", () => {
  assert.equal(MAX_PLAN_HORIZON_DAYS, 730);
  const atLimit = normalizePlan({ ...basePlan(), horizon: { startDay: "2024-01-01", endDay: "2025-12-31" } });
  assert.ok(atLimit);
  const overLimit = normalizePlan({ ...basePlan(), horizon: { startDay: "2024-01-01", endDay: "2026-01-01" } });
  assert.equal(overLimit, null);
});

test("validatePlan reports milestones and the exam day outside the horizon", () => {
  const plan = normalizePlan(basePlan());
  assert.ok(plan);
  assert.deepEqual(validatePlan(plan), []);

  const outside = {
    ...plan,
    milestones: [
      ...plan.milestones,
      { day: "2026-03-06", label: "太晚", kind: "custom" },
      { day: "2026-02-28", label: "太早", kind: "custom" },
    ],
  };
  const problems = validatePlan(outside);
  assert.equal(problems.length, 2);
  assert.ok(problems.some((message) => message.includes("太晚") && message.includes("不在计划范围内")));
  assert.ok(problems.some((message) => message.includes("太早")));

  const examOutside = validatePlan({ ...plan, goal: { ...plan.goal, examDay: "2026-04-01" } });
  assert.ok(examOutside.some((message) => message.includes("考试日") && message.includes("不在计划范围内")));

  const examInvalid = validatePlan({ ...plan, goal: { ...plan.goal, examDay: "2026-02-30" } });
  assert.ok(examInvalid.some((message) => message.includes("考试日期格式无效")));
});

test("planProgress counts a window, excludes undone/practice and caps minutes", () => {
  const plan = normalizePlan({
    ...basePlan(),
    horizon: { startDay: "2026-03-01", endDay: "2026-03-03" },
  });
  assert.ok(plan);
  const reviews = [
    ...dayReviews("2026-03-01", 10, { newCount: 5 }),
    review({ id: "d2-1", cardId: "x1", day: "2026-03-02", stateBefore: "new", durationMs: 9 * 3600 * 1000, rating: 3 }),
    review({ id: "d2-2", cardId: "x2", day: "2026-03-02", durationMs: 4000, rating: 2 }),
    review({ id: "d2-3", cardId: "x3", day: "2026-03-02", durationMs: -5000, rating: 1 }),
    review({ id: "d2-4", cardId: "x4", day: "2026-03-02", durationMs: 20000, rating: 3 }),
    review({ id: "out-1", day: "2026-02-28", durationMs: 4000 }),
    review({ id: "out-2", day: "2026-03-04", durationMs: 4000 }),
    review({ id: "u-1", day: "2026-03-02", undone: true, durationMs: 4000 }),
    review({ id: "p-1", day: "2026-03-02", practice: true, durationMs: 4000 }),
  ];
  const progress = planProgress(plan, reviews, "2026-03-02");
  assert.equal(progress.totalDays, 3);
  assert.deepEqual(progress.days.map((row) => row.day), ["2026-03-01", "2026-03-02", "2026-03-03"]);

  const first = progress.days[0];
  assert.equal(first.reviews, 10);
  assert.equal(first.newCards, 5);
  assert.equal(first.met, true);
  assert.equal(first.targetReviews, 10);
  assert.equal(first.targetNewCards, 5);
  assert.equal(first.targetMinutes, 30);

  const second = progress.days[1];
  assert.equal(second.reviews, 4);
  assert.equal(second.newCards, 1);
  assert.equal(second.met, false);
  // 180s cap + 4s + 0s + 20s = 204s = 3.4 minutes.
  assert.equal(second.minutes, 3.4);

  assert.equal(progress.metDays, 1);
  assert.ok(Math.abs(progress.adherence - 1 / 3) < 1e-9);
  // 2 days target 15 answers each = 30; 10 + 4 answered = 14.
  assert.equal(progress.ahead, 0);
  assert.ok(Math.abs(progress.behind - (1 - 14 / 30)) < 1e-9);
  assert.equal(progress.daysToExam, 2);
});

test("planProgress returns zeros for an empty log and keeps no-target plans honest", () => {
  const plan = normalizePlan({ ...basePlan(), horizon: { startDay: "2026-03-01", endDay: "2026-03-03" } });
  assert.ok(plan);
  const empty = planProgress(plan, [], "2026-03-02");
  assert.equal(empty.metDays, 0);
  assert.equal(empty.adherence, 0);
  assert.equal(empty.days.every((row) => row.reviews === 0 && !row.met), true);
  // Everything is behind: 0 answered against two days of targets.
  assert.equal(empty.ahead, 0);
  assert.equal(empty.behind, 1);

  const noTargets = { ...plan, targets: [] };
  const none = planProgress(noTargets, [], "2026-03-02");
  assert.equal(none.metDays, 0);
  assert.equal(none.adherence, 0);
  assert.equal(none.ahead, 0);
  assert.equal(none.behind, 0);
});

test("planProgress reports a negative daysToExam and null without an exam", () => {
  const plan = normalizePlan(basePlan());
  assert.ok(plan);
  assert.equal(planProgress(plan, [], "2026-03-12").daysToExam, -8);
  const noExam = planProgress({ ...plan, goal: { ...plan.goal, examDay: null } }, [], "2026-03-02");
  assert.equal(noExam.daysToExam, null);
});

test("planProgress caps the row count at 730 and rejects an invalid today", () => {
  const plan = normalizePlan({
    ...basePlan(),
    horizon: { startDay: "2024-01-01", endDay: "2025-12-31" },
  });
  assert.ok(plan);
  assert.equal(planProgress(plan, [], "2024-01-01").days.length, 730);
  const invalid = planProgress(plan, [], "not-a-day");
  assert.deepEqual(invalid.days, []);
});

test("milestonesOf returns a sorted copy and does not mutate the plan", () => {
  const plan = normalizePlan({
    ...basePlan(),
    milestones: [
      { day: "2026-03-04", label: "晚", kind: "custom" },
      { day: "2026-03-02", label: "早", kind: "custom" },
    ],
  });
  assert.ok(plan);
  const sorted = milestonesOf(plan, [], "2026-03-02");
  assert.deepEqual(sorted.map((milestone) => milestone.label), ["早", "晚"]);
  sorted[0].label = "改过";
  assert.equal(plan.milestones[1].label, "早");
});
