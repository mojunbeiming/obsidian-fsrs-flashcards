import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseNode, globalHabit, topGaps } from "../.build/diagnose.js";
import { nodeMastery } from "../.build/mastery.js";
import { buildSkillTree } from "../.build/skills.js";

function review(id, cardId, day, rating, durationMs, extra = {}) {
  return { id, cardId, deck: "国考::速算", rating, stateBefore: "review", stateAfter: "review", intervalDays: 1, scheduledDays: 1, elapsedDays: 1, durationMs, reviewedAt: day + "T10:00:00.000Z", day, stability: 0, difficulty: 0, ...extra };
}

function card(id, target, group = "识别") {
  return { id, file: "n.md", kind: "basic", deck: "国考::速算", tags: ["速算", group], state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, targetSeconds: target };
}

const cards = [card("a", 10), card("b", 10)];
const tree = buildSkillTree(cards, [{ id: "n", name: "速算·识别(2)", cardIds: ["a", "b"] }]);
const node = tree.nodes[0];
const cardOf = (id) => cards.find((item) => item.id === id);

function label(reviewId, code) {
  return { reviewId, cardId: "a", nodeId: node.id, code, at: "2026-11-15T10:00:00.000Z", source: "answer" };
}

test("a wrong, knowledge-holed node is diagnosed as a gap", () => {
  const reviews = [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 1, 5000));
  const mastery = nodeMastery(node, cardOf, reviews);
  const found = diagnoseNode(mastery, reviews.map((r) => label(r.id, "K")), { moduleAccuracy: 0.85 });
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "D1");
  assert.ok(found[0].detail.includes("知识缺口"));
});

test("method errors are called out, not knowledge gaps", () => {
  const reviews = [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 1, 5000));
  const mastery = nodeMastery(node, cardOf, reviews);
  const found = diagnoseNode(mastery, reviews.map((r) => label(r.id, "M")), { moduleAccuracy: 0.85 });
  assert.deepEqual(found.map((item) => item.code), ["D2"]);
});

test("accurate but always overtime is a speed problem", () => {
  const reviews = [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 4, 20000));
  const mastery = nodeMastery(node, cardOf, reviews);
  const found = diagnoseNode(mastery, [], { moduleAccuracy: 0.85 });
  assert.deepEqual(found.map((item) => item.code), ["D3"]);
});

test("a small sample produces no diagnosis at all", () => {
  const reviews = [review("1", "a", "2026-11-15", 1, 5000)];
  const mastery = nodeMastery(node, cardOf, reviews);
  assert.deepEqual(diagnoseNode(mastery, [label("1", "K")], { moduleAccuracy: 0.9 }), []);
});

test("a widening reason is flagged against the previous window", () => {
  const reviews = [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 3, 5000));
  const mastery = nodeMastery(node, cardOf, reviews);
  const found = diagnoseNode(mastery, [label("1", "R"), label("2", "R"), label("3", "R")], {
    moduleAccuracy: 0.85,
    previousReasons: [label("x", "K"), label("y", "K"), label("z", "K")],
  });
  assert.ok(found.some((item) => item.code === "D4"));
});

test("one habit across unrelated skills is a global diagnosis", () => {
  const flat = [
    { ...nodeMastery(node, cardOf, [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 3, 10000))), nodeId: "x", module: "A" },
    { ...nodeMastery(node, cardOf, [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 3, 10000))), nodeId: "y", module: "B" },
    { ...nodeMastery(node, cardOf, [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 3, 10000))), nodeId: "z", module: "C" },
  ];
  assert.equal(globalHabit(flat, [label("1", "R"), label("2", "R")]).code, "G1");
});

test("top gaps favour a weaker node with a real sample", () => {
  const weak = nodeMastery(node, cardOf, [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 1, 9000)));
  const strong = { ...nodeMastery(node, cardOf, [1, 2, 3, 4, 5, 6].map((n) => review(String(n), n % 2 ? "a" : "b", "2026-11-15", 4, 9000))), nodeId: "s", label: "strong" };
  const weakRow = { ...weak, nodeId: "w", label: "weak" };
  const rows = topGaps([strong, weakRow], []);
  assert.equal(rows[0].nodeId, "w");
});
