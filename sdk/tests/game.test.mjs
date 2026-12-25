import test from "node:test";
import assert from "node:assert/strict";

import {
  ACHIEVEMENTS,
  accuracyOf,
  computeFacts,
  estimateScore,
  isMastered,
  masteryByDeck,
  streakDays,
  summarizeDay,
  unlockedAchievements,
} from "../.build/game.js";
import { rankForConsolidation, RANKS } from "../.build/domain.js";

const review = (over) => ({
  cardId: "c1",
  deck: "移动::企业::理念",
  day: "2026-10-22",
  reviewedAt: "2026-10-22T12:00:00.000Z",
  rating: 3,
  stability: 1,
  ...over,
});

const card = (over) => ({ id: "c1", deck: "移动::企业::理念", reps: 0, state: "new", ...over });

const MODULES = [
  { key: "qiye", name: "企业知识", weight: 10, deckPrefixes: ["移动::企业"] },
  { key: "changshi", name: "常识判断", weight: 20, deckPrefixes: ["移动::常识"] },
];

const node = (deck, status, over = {}) => ({
  deck,
  total: 10,
  sample: 10,
  stability: status === "fog" ? 0 : 10,
  availability: 0.9,
  dueCount: 0,
  status,
  fog: 0.2,
  ...over,
});

test("mastery needs two good answers in a row, or a graduated card", () => {
  assert.equal(isMastered(card({ reps: 1, correctStreak: 1 })), false);
  assert.equal(isMastered(card({ reps: 2, correctStreak: 2 })), true);
  assert.equal(isMastered(card({ reps: 5, correctStreak: 0, state: "review" })), true);
  const rows = masteryByDeck([card({ reps: 2, correctStreak: 2 }), card({ id: "c2" })]);
  assert.equal(rows[0].total, 2);
  assert.equal(rows[0].mastered, 1);
});

test("the estimate shrinks toward 50% until evidence arrives", () => {
  assert.equal(estimateScore([], MODULES), 50);
  const ten = Array.from({ length: 10 }, () => review({ rating: 3 }));
  const warm = estimateScore(ten, MODULES);
  assert.ok(warm > 50 && warm < 100);
  const many = Array.from({ length: 200 }, () => review({ rating: 3 }));
  assert.ok(estimateScore(many, MODULES) > warm);
  assert.ok(estimateScore(Array.from({ length: 200 }, () => review({ rating: 1 })), MODULES) < 50);
});

test("a day summary and the accuracy window only count live answers", () => {
  const rows = [review(), review(), review({ rating: 1 }), review({ undone: true })];
  const day = summarizeDay(rows, "2026-10-22");
  assert.equal(day.reviews, 3);
  assert.equal(day.correct, 2);
  assert.equal(accuracyOf(rows, 50).count, 3);
});

test("rank thresholds line up with the declared table", () => {
  assert.equal(rankForConsolidation(0).title, RANKS[0].title);
  assert.equal(rankForConsolidation(9.9).title, RANKS[0].title);
  assert.equal(rankForConsolidation(10).title, RANKS[1].title);
  assert.equal(rankForConsolidation(400).title, RANKS[RANKS.length - 1].title);
  assert.equal(rankForConsolidation(9999).next, null);
});

test("facts: a precise day plus a solid node earns the matching achievements", () => {
  const reviews = Array.from({ length: 10 }, (_, i) =>
    review({ cardId: "c" + i, stability: 2 + i * 0.2, rating: 3 }),
  );
  const facts = computeFacts({
    reviews,
    cards: Array.from({ length: 10 }, (_, i) => card({ id: "c" + i, reps: 3, correctStreak: 3, state: "review" })),
    nodes: [node("移动::企业::理念", "solid"), node("移动::常识::上", "fog")],
    modules: MODULES,
    today: "2026-10-22",
    dailyGoal: 20,
  });
  const unlocked = unlockedAchievements(facts);
  assert.ok(unlocked.includes("first-solid"));
  assert.ok(unlocked.includes("precise-day"));
  assert.ok(facts.consolidation > 0);
  assert.ok(facts.rankIndex >= 0);
  assert.deepEqual(unlockedAchievements(facts), unlocked, "the same facts must produce the same list");
});

test("facts: a day that misses the bar unlocks nothing precision-related", () => {
  const facts = computeFacts({
    reviews: [review({ rating: 1 }), review({ rating: 1 }), review()],
    cards: [card({ reps: 1 })],
    nodes: [node("移动::企业::理念", "exploring")],
    modules: MODULES,
    today: "2026-10-22",
    dailyGoal: 20,
  });
  const unlocked = unlockedAchievements(facts);
  assert.ok(!unlocked.includes("precise-day"));
  assert.ok(!unlocked.includes("first-solid"));
});

test("every achievement has a unique id and a real predicate", () => {
  const ids = new Set();
  for (const item of ACHIEVEMENTS) {
    assert.ok(item.id && !ids.has(item.id), "duplicate or empty id: " + item.id);
    ids.add(item.id);
    assert.ok(item.name && item.description);
    assert.equal(typeof item.test, "function");
  }
  assert.ok(ACHIEVEMENTS.length >= 8);
  const empty = computeFacts({ reviews: [], cards: [], nodes: [], modules: MODULES, today: "2026-10-22", dailyGoal: 20 });
  assert.deepEqual(unlockedAchievements(empty), []);
});

test("an empty module list keeps the 50% prior instead of reporting zero", () => {
  assert.equal(estimateScore([], []), 50);
  const one = computeFacts({ reviews: [], cards: [], nodes: [], modules: [], today: "2026-10-22", dailyGoal: 20 });
  assert.equal(one.estimate, 50);
});

test("a sibling deck is not a child of a module prefix", () => {
  // The old string-prefix test counted 移动::企业家 as 移动::企业, which is a
  // different deck. The domain layer has always treated them as siblings.
  const wrong = Array.from({ length: 100 }, (_, i) => review({ cardId: "c" + i, deck: "移动::企业家", rating: 1 }));
  assert.equal(estimateScore(wrong, MODULES), 50);
  const right = Array.from({ length: 100 }, (_, i) => review({ cardId: "c" + i, deck: "移动::企业::理念", rating: 1 }));
  assert.ok(estimateScore(right, MODULES) < 50);
});

test("a module with node ids counts edited-domain nodes as solid", () => {
  const facts = computeFacts({
    reviews: [], cards: [], nodes: [node("node-1", "solid")],
    modules: [{ key: "r", name: "区域", weight: 1, deckPrefixes: [], nodeIds: ["node-1"] }],
    today: "2026-10-22", dailyGoal: 20,
  });
  assert.equal(facts.modulesSolid, 1);
  assert.equal(facts.moduleSolid, true);
});

test("a precise streak is consecutive days, not days with a gap", () => {
  const days = ["2026-10-18", "2026-10-20", "2026-10-22"];
  const reviews = days.flatMap((day) => Array.from({ length: 5 }, (_, i) => review({ cardId: day + i, day, rating: 3 })));
  const facts = computeFacts({ reviews, cards: [], nodes: [], modules: [], today: "2026-10-22", dailyGoal: 20 });
  assert.equal(facts.preciseStreak, 1);
});
