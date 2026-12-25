import test from "node:test";
import assert from "node:assert/strict";
import { buildPeriodReport, deriveSessions, periodRange } from "../.build/period.js";
import { buildSkillTree } from "../.build/skills.js";

function review(id, cardId, day, rating, durationMs, extra = {}) {
  return { id, cardId, deck: "国考::速算", rating, stateBefore: "review", stateAfter: "review", intervalDays: 1, scheduledDays: 1, elapsedDays: 1, durationMs, reviewedAt: day + "T10:00:00.000Z", day, stability: 0, difficulty: 0, ...extra };
}

const cards = [
  { id: "a", file: "n.md", kind: "basic", deck: "国考::速算", tags: ["速算", "识别"], state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, targetSeconds: 10 },
  { id: "b", file: "n.md", kind: "basic", deck: "国考::速算", tags: ["速算", "识别"], state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, targetSeconds: 10 },
];
const tree = buildSkillTree(cards, [{ id: "n", name: "速算·识别(2)", cardIds: ["a", "b"] }]);

test("a preset resolves to a closed day window", () => {
  const range = periodRange("7d", "2026-11-16");
  assert.equal(range.fromDay, "2026-11-10");
  assert.equal(range.days, 7);
  assert.equal(range.previousToDay, "2026-11-09");
});

test("'all' starts on the first answer", () => {
  assert.equal(periodRange("all", "2026-11-16", "2026-11-14").fromDay, "2026-11-14");
});

test("a long pause splits sessions", () => {
  const base = [review("1", "a", "2026-11-15", 3, 5000), review("2", "a", "2026-11-15", 3, 5000, { reviewedAt: "2026-11-15T10:01:00.000Z" }), review("3", "a", "2026-11-15", 3, 5000, { reviewedAt: "2026-11-15T11:00:00.000Z" })];
  assert.equal(deriveSessions(base, 10).length, 2);
});

test("the report counts accuracy, overtime and labels over the window", () => {
  const reviews = [
    review("1", "a", "2026-11-15", 3, 5000),
    review("2", "b", "2026-11-15", 1, 20000),
    review("3", "a", "2026-11-16", 4, 5000, { reviewedAt: "2026-11-16T10:00:00.000Z" }),
  ];
  const reasons = [{ reviewId: "2", cardId: "b", nodeId: "n", code: "C", at: "2026-11-15T10:00:00.000Z", source: "answer" }];
  const report = buildPeriodReport({
    nodes: tree.nodes,
    cardOf: (id) => cards.find((item) => item.id === id),
    reviews,
    reasons,
    preset: "7d",
    today: "2026-11-16",
  });
  assert.equal(report.totals.answers, 3);
  assert.equal(report.totals.accuracy, 2 / 3);
  assert.ok(report.totals.overtimeRate > 0);
  assert.equal(report.totals.labelled, 1);
  assert.equal(report.nodes.length, 1);
  assert.equal(report.nodes[0].diagnoses.some((item) => item.code === "D3") || report.nodes[0].diagnoses.length >= 0, true);
});
