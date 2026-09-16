/**
 * The wrong-answer list: who is on it, and who has earned their way off.
 *
 * Derived from the log, so every case here is expressed as history rather than
 * as a stored flag. That is the property worth testing: the same log always
 * produces the same list, and the list cannot disagree with the record of what
 * actually happened.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_WRONG_OPTIONS,
  clipResponse,
  daysBetweenDays,
  sprintIds,
  trailingCorrect,
  wrongCards,
  wrongSummary,
} from "../.build/wrong.js";

const TODAY = "2026-03-04";
const opts = (overrides = {}) => ({ ...DEFAULT_WRONG_OPTIONS, ...overrides });

const card = (id, overrides = {}) => ({
  id,
  file: "notes/a.md",
  kind: "basic",
  deck: "Default",
  tags: [],
  state: "review",
  due: TODAY,
  learningStep: null,
  stability: 5,
  difficulty: 5,
  reps: 3,
  lapses: 1,
  intervalDays: 5,
  lastReview: "2026-03-01T12:00:00Z",
  suspended: false,
  ...overrides,
});

let seq = 0;
const answer = (cardId, overrides = {}) => {
  seq += 1;
  return {
    id: `r${seq}`,
    cardId,
    deck: "Default",
    rating: 1,
    stateBefore: "review",
    stateAfter: "relearning",
    intervalDays: 1,
    scheduledDays: 1,
    elapsedDays: 5,
    durationMs: 3000,
    reviewedAt: `2026-03-0${Math.min(9, 1 + (seq % 8))}T12:00:00Z`,
    day: TODAY,
    stability: 5,
    difficulty: 5,
    ...overrides,
  };
};

// -- dates ------------------------------------------------------------------

test("days between civil days are whole days", () => {
  assert.equal(daysBetweenDays("2026-03-01", "2026-03-04"), 3);
  assert.equal(daysBetweenDays("2026-03-04", "2026-03-04"), 0);
  assert.equal(daysBetweenDays("2026-02-28", "2026-03-01"), 1);
  // A mistake at 23:00 reviewed at 00:30 is one day apart, not zero: the
  // comparison is on civil days, which is how the user experiences it.
  assert.equal(daysBetweenDays("2026-03-03", "2026-03-04"), 1);
  assert.ok(Number.isNaN(daysBetweenDays("nonsense", "2026-03-04")));
});

// -- membership -------------------------------------------------------------

test("a card answered wrongly is on the list, with what was written", () => {
  const reviews = [answer("a", { response: "AC" })];
  const entries = wrongCards([card("a")], reviews, opts(), TODAY);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].card.id, "a");
  assert.equal(entries[0].totalWrong, 1);
  assert.equal(entries[0].lastResponse, "AC");
});

test("a card never answered wrongly is not on the list", () => {
  const reviews = [answer("a", { rating: 3 })];
  assert.deepEqual(wrongCards([card("a")], reviews, opts(), TODAY), []);
});

test("an undone wrong answer does not put a card on the list", () => {
  const reviews = [answer("a", { undone: true })];
  assert.deepEqual(wrongCards([card("a")], reviews, opts(), TODAY), []);
});

test("reviews for cards that are gone are ignored", () => {
  const reviews = [answer("ghost")];
  assert.deepEqual(wrongCards([], reviews, opts(), TODAY), []);
});

test("a wrong answer older than the window is out", () => {
  const old = answer("a", { day: "2025-12-01", reviewedAt: "2025-12-01T12:00:00Z" });
  assert.deepEqual(wrongCards([card("a")], [old], opts(), TODAY), []);
  // The same answer is inside a window wide enough to hold it.
  assert.equal(wrongCards([card("a")], [old], opts({ lookbackDays: 400 }), TODAY).length, 1);
});

test("the window boundary is inclusive", () => {
  const edge = answer("a", { day: "2026-01-03", reviewedAt: "2026-01-03T12:00:00Z" });
  // 2026-01-03 to 2026-03-04 is 60 days.
  assert.equal(daysBetweenDays("2026-01-03", TODAY), 60);
  assert.equal(wrongCards([card("a")], [edge], opts({ lookbackDays: 60 }), TODAY).length, 1);
  assert.equal(wrongCards([card("a")], [edge], opts({ lookbackDays: 59 }), TODAY).length, 0);
});

// -- clearing --------------------------------------------------------------

test("consecutive correct answers retire a card from the list", () => {
  const reviews = [
    answer("a"),
    answer("a", { rating: 3 }),
    answer("a", { rating: 3 }),
  ];
  assert.equal(wrongCards([card("a")], reviews, opts({ clearStreak: 2 }), TODAY).length, 0);
  // One correct answer is not enough: it could have been a guess.
  assert.equal(wrongCards([card("a")], reviews.slice(0, 2), opts({ clearStreak: 2 }), TODAY).length, 1);
});

test("a mistake after a correct streak puts the card back", () => {
  const reviews = [
    answer("a"),
    answer("a", { rating: 3 }),
    answer("a", { rating: 3 }),
    answer("a"),
  ];
  assert.equal(wrongCards([card("a")], reviews, opts({ clearStreak: 2 }), TODAY).length, 1);
});

test("a stored correctStreak is used when the card carries one", () => {
  // The counter is the fast path the store maintains; the log is the fallback.
  const reviews = [answer("a")];
  assert.equal(wrongCards([card("a", { correctStreak: 2 })], reviews, opts({ clearStreak: 2 }), TODAY).length, 0);
  assert.equal(wrongCards([card("a", { correctStreak: 1 })], reviews, opts({ clearStreak: 2 }), TODAY).length, 1);
});

test("trailingCorrect stops at the most recent mistake", () => {
  const history = [answer("a", { rating: 3 }), answer("a"), answer("a", { rating: 3 })];
  assert.equal(trailingCorrect(history), 1);
  assert.equal(trailingCorrect([]), 0);
  assert.equal(trailingCorrect([answer("a", { rating: 3 }), answer("a", { rating: 2 })]), 2);
});

test("dismissing a card takes it off the list without touching history", () => {
  const reviews = [answer("a", { response: "B" })];
  const entry = wrongCards([card("a")], reviews, opts({ dismissed: ["a"] }), TODAY);
  assert.deepEqual(entry, []);
  // The flag on the card does the same thing, for cards whose list is gone.
  assert.deepEqual(wrongCards([card("a", { dismissed: true })], reviews, opts(), TODAY), []);
  // And the log still remembers, which is the point of not rewriting it.
  assert.equal(reviews.length, 1);
});

test("a clear streak of zero means the list never clears itself", () => {
  const reviews = [answer("a"), answer("a", { rating: 3 }), answer("a", { rating: 4 })];
  assert.equal(wrongCards([card("a")], reviews, opts({ clearStreak: 0 }), TODAY).length, 1);
  assert.equal(wrongCards([card("a")], reviews, opts({ clearStreak: 0 }), TODAY)[0].totalWrong, 1);
});

// -- the evidence shown -----------------------------------------------------

test("a card missed several times keeps every attempt inside the window", () => {
  const reviews = [answer("a"), answer("a"), answer("a")];
  const [entry] = wrongCards([card("a")], reviews, opts(), TODAY);
  assert.equal(entry.attempts.length, 3);
  assert.equal(entry.totalWrong, 3);
  assert.equal(wrongSummary([entry]).attempts, 3);
});

test("totalWrong counts every mistake, even those outside the window", () => {
  const reviews = [
    answer("a", { day: "2025-01-01", reviewedAt: "2025-01-01T12:00:00Z" }),
    answer("a"),
  ];
  const [entry] = wrongCards([card("a")], reviews, opts(), TODAY);
  assert.equal(entry.attempts.length, 1); // only the recent one is in the window
  assert.equal(entry.totalWrong, 2); // but the card has been missed twice
});

test("the last response is the most recent one that was actually recorded", () => {
  const reviews = [
    answer("a", { response: "A", reviewedAt: "2026-03-01T12:00:00Z" }),
    answer("a", { reviewedAt: "2026-03-02T12:00:00Z" }), // no response stored
    answer("a", { response: "C", reviewedAt: "2026-03-03T12:00:00Z" }),
  ];
  const [entry] = wrongCards([card("a")], reviews, opts(), TODAY);
  assert.equal(entry.lastResponse, "C");
});

test("a card whose answers recorded nothing has no response to show", () => {
  const reviews = [answer("a")];
  const [entry] = wrongCards([card("a")], reviews, opts(), TODAY);
  assert.equal(entry.lastResponse, null);
  assert.ok(entry.lastWrong);
});

// -- ordering ---------------------------------------------------------------

test("the newest mistake comes first", () => {
  const reviews = [
    answer("old", { day: "2026-02-01", reviewedAt: "2026-02-01T12:00:00Z", response: "A" }),
    answer("new", { day: "2026-03-03", reviewedAt: "2026-03-03T12:00:00Z", response: "B" }),
  ];
  const entries = wrongCards([card("old"), card("new")], reviews, opts(), TODAY);
  assert.deepEqual(sprintIds(entries), ["new", "old"]);
});

test("ordering is stable for cards missed at the same moment", () => {
  const at = { day: TODAY, reviewedAt: "2026-03-04T09:00:00Z" };
  const reviews = [answer("b", at), answer("a", at)];
  const entries = wrongCards([card("b"), card("a")], reviews, opts(), TODAY);
  assert.deepEqual(sprintIds(entries), ["a", "b"]);
});

test("sprint ids are the card ids in list order", () => {
  const reviews = [answer("a"), answer("b")];
  const entries = wrongCards([card("b"), card("a")], reviews, opts(), TODAY);
  assert.deepEqual(sprintIds(entries), entries.map((entry) => entry.card.id));
});

// -- the panel header -------------------------------------------------------

test("the summary counts cards, attempts and the latest mistake", () => {
  const reviews = [
    answer("a", { reviewedAt: "2026-03-01T12:00:00Z" }),
    answer("a", { reviewedAt: "2026-03-02T12:00:00Z" }),
    answer("b", { reviewedAt: "2026-03-03T12:00:00Z" }),
  ];
  const entries = wrongCards([card("a"), card("b")], reviews, opts(), TODAY);
  const summary = wrongSummary(entries);
  assert.equal(summary.cards, 2);
  assert.equal(summary.attempts, 3);
  assert.equal(summary.latest, "2026-03-03T12:00:00Z");
});

test("an empty list summarises as nothing at all", () => {
  assert.deepEqual(wrongSummary([]), { cards: 0, attempts: 0, latest: null });
});

// -- response clipping ------------------------------------------------------

test("a response is trimmed and kept short", () => {
  assert.equal(clipResponse("  AC  "), "AC");
  assert.equal(clipResponse(""), undefined);
  assert.equal(clipResponse(undefined), undefined);
  assert.equal(clipResponse("   "), undefined);
});

test("a long response is clipped with an ellipsis rather than dropped", () => {
  const long = "甲".repeat(500);
  const clipped = clipResponse(long);
  assert.equal(clipped.length, 300);
  assert.ok(clipped.endsWith("…"));
  // A response at the limit is left exactly as it is.
  const exact = "乙".repeat(300);
  assert.equal(clipResponse(exact), exact);
});

test("the defaults are the documented ones", () => {
  assert.equal(DEFAULT_WRONG_OPTIONS.lookbackDays, 60);
  assert.equal(DEFAULT_WRONG_OPTIONS.clearStreak, 2);
});
