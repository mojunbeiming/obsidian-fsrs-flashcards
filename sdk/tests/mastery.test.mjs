import test from "node:test";
import assert from "node:assert/strict";
import { levelOf, nodeMastery, wilsonLower } from "../.build/mastery.js";
import { buildSkillTree } from "../.build/skills.js";

function review(id, cardId, day, rating, durationMs, extra = {}) {
  return { id, cardId, deck: "国考::速算", rating, stateBefore: "review", stateAfter: "review", intervalDays: 1, scheduledDays: 1, elapsedDays: 1, durationMs, reviewedAt: day + "T10:00:00.000Z", day, stability: 0, difficulty: 0, ...extra };
}

const cards = [
  { id: "a", file: "n.md", kind: "basic", deck: "国考::速算", tags: ["速算", "识别"], state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, targetSeconds: 10 },
  { id: "b", file: "n.md", kind: "basic", deck: "国考::速算", tags: ["速算", "识别"], state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, targetSeconds: 10 },
];
const tree = buildSkillTree(cards, [{ id: "n", name: "速算·识别(2)", cardIds: ["a", "b"] }]);
const node = tree.nodes[0];
const cardOf = (id) => cards.find((item) => item.id === id);

test("a fast, accurate node scores above a slow one", () => {
  const fast = nodeMastery(node, cardOf, [review("1", "a", "2026-11-15", 3, 6000), review("2", "b", "2026-11-15", 4, 6000)]);
  const slow = nodeMastery(node, cardOf, [review("3", "a", "2026-11-15", 3, 18000), review("4", "b", "2026-11-15", 4, 18000)]);
  assert.ok(fast.speedScore > slow.speedScore);
  assert.ok(fast.score > slow.score);
});

test("an answer past 1.2x the target is overtime", () => {
  const mastery = nodeMastery(node, cardOf, [review("1", "a", "2026-11-15", 3, 13000), review("2", "b", "2026-11-15", 3, 9000)]);
  assert.equal(mastery.overtimeRate, 0.5);
});

test("fewer than five answers claims no level", () => {
  const mastery = nodeMastery(node, cardOf, [review("1", "a", "2026-11-15", 4, 5000)]);
  assert.equal(mastery.level, "insufficient");
  assert.ok(mastery.score > 0);
});

test("undone answers do not count", () => {
  const mastery = nodeMastery(node, cardOf, [review("1", "a", "2026-11-15", 4, 5000, { undone: true })]);
  assert.equal(mastery.attempts, 0);
});

test("the level boundaries are the dashboard's", () => {
  assert.equal(levelOf(39), "novice");
  assert.equal(levelOf(40), "slow");
  assert.equal(levelOf(60), "pass");
  assert.equal(levelOf(80), "auto");
});

test("three lucky answers have a much lower confidence bound", () => {
  assert.ok(wilsonLower(3, 3) < 0.6);
  assert.ok(wilsonLower(30, 30) > 0.85);
});
