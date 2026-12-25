import assert from "node:assert/strict";
import test from "node:test";

import { buildRecap } from "../.build/web/recap.js";

const review = (overrides = {}) => ({
  cardId: "c1",
  deck: "图形推理",
  rating: 3,
  day: "2026-11-19",
  reviewedAt: "2026-11-19T10:00:00.000Z",
  durationMs: 30_000,
  stateBefore: "review",
  ...overrides,
});

const base = {
  day: "2026-11-19",
  now: 1_700_000_000_000,
  reviews: [],
  wrong: [],
  streak: 1,
  tasksDone: 0,
  tasksOpen: 0,
};

test("a day with no reviews says so instead of dividing by zero", () => {
  const recap = buildRecap(base);
  assert.equal(recap.reviews, 0);
  assert.equal(recap.accuracy, 0);
  assert.equal(recap.weakestDeck, null);
  assert.equal(recap.lines.length, 1);
  assert.match(recap.lines[0], /还没有复习/);
});

test("the numbers are the day's, not the log's", () => {
  const recap = buildRecap({
    ...base,
    reviews: [
      review(),
      review({ cardId: "c2", rating: 1 }),
      review({ cardId: "c1", rating: 4, stateBefore: "new" }),
      review({ cardId: "c3", day: "2026-11-18", rating: 1 }),
    ],
  });
  assert.equal(recap.reviews, 3, "yesterday's review is not today's");
  assert.equal(recap.uniqueCards, 2);
  assert.equal(recap.correct, 2);
  assert.equal(recap.newCards, 1);
  assert.equal(recap.accuracy, 2 / 3);
  assert.ok(recap.minutes >= 1);
});

test("a page left open does not turn into hours of study time", () => {
  const recap = buildRecap({
    ...base,
    reviews: Array.from({ length: 9 }, (_, index) =>
      review({ cardId: "c" + index, durationMs: 3.64 * 60 * 60 * 1000 }),
    ),
  });
  assert.equal(recap.minutes, 45, "nine cards, five minutes each at most");
});

test("the weakest deck needs evidence before it is called weak", () => {
  const recap = buildRecap({
    ...base,
    reviews: [
      review({ cardId: "a", deck: "速算", rating: 1 }),
      review({ cardId: "b", deck: "资料分析", rating: 3 }),
      review({ cardId: "c", deck: "资料分析", rating: 3 }),
      review({ cardId: "d", deck: "资料分析", rating: 3 }),
    ],
  });
  assert.deepEqual(recap.weakestDeck, { name: "资料分析", accuracy: 1, count: 3 }, "one bad card is not a weak deck");
});

test("a light day still names a deck, and the wrong list is capped", () => {
  const wrong = Array.from({ length: 9 }, (_, index) => ({
    cardId: "w" + index,
    deck: "数量关系",
    preview: "题",
    wrongCount: 1,
    lastRating: 1,
    lastResponse: "B",
    lastDay: "2026-11-19",
    correctStreak: 0,
  }));
  const recap = buildRecap({
    ...base,
    reviews: [review({ deck: "数量关系", rating: 1 })],
    wrong,
    tasksDone: 2,
    tasksOpen: 3,
    streak: 5,
  });
  assert.equal(recap.weakestDeck?.name, "数量关系");
  assert.equal(recap.wrong.length, 5);
  const joined = recap.lines.join(" ");
  assert.match(joined, /没稳住/);
  assert.match(joined, /任务完成 2 项/);
  assert.match(joined, /连续复习 5 天/);
  assert.ok(recap.lines.length <= 6, "the recap is a paragraph, not a report");
});
