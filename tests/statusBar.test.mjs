/**
 * The status bar label.
 *
 * Small, but it is on screen all day: the wording rules (no "卡片 0", a queue
 * count rather than a total) are the kind of thing that gets "tidied" into
 * something worse by a later edit, so they are pinned here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { dueLabel, dueTooltip, studiedLabel } from "../.build/statusBar.js";
import { buildQueue } from "../sdk/.build/queue.js";

const TODAY = "2026-03-04";
const NOW = Date.UTC(2026, 2, 4, 12, 0, 0);
const card = (id, overrides = {}) => ({
  id,
  file: "notes/a.md",
  kind: "basic",
  deck: "Default",
  tags: [],
  state: "new",
  due: TODAY,
  learningStep: null,
  stability: 0,
  difficulty: 0,
  reps: 0,
  lapses: 0,
  intervalDays: 0,
  lastReview: null,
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
    rating: 3,
    stateBefore: "new",
    stateAfter: "learning",
    intervalDays: 1,
    scheduledDays: 0,
    elapsedDays: 0,
    durationMs: 2000,
    reviewedAt: "2026-03-04T12:00:00Z",
    day: TODAY,
    stability: 1,
    difficulty: 5,
    ...overrides,
  };
};

test("a count is appended to the label", () => {
  assert.equal(dueLabel(1), "卡片 1");
  assert.equal(dueLabel(12), "卡片 12");
  assert.equal(dueLabel(999), "卡片 999");
});

test("nothing due is a word, not a zero", () => {
  // A status bar repeating "0" all day is a status bar the eye learns to skip,
  // which costs the one moment it has something to say.
  assert.equal(dueLabel(0), "卡片");
  assert.equal(dueLabel(-3), "卡片");
});

test("a nonsense count degrades to the bare label", () => {
  // The count comes from a queue build over live data; if it is ever NaN or
  // Infinity the status bar must not print "卡片 NaN".
  assert.equal(dueLabel(Number.NaN), "卡片");
  assert.equal(dueLabel(Number.POSITIVE_INFINITY), "卡片");
});

test("a fractional count is floored rather than printed raw", () => {
  assert.equal(dueLabel(2.7), "卡片 2");
});

test("the tooltip explains both states and says what a click does", () => {
  assert.ok(dueTooltip(3).includes("3"));
  assert.ok(dueTooltip(3).includes("卡片中心"));
  assert.ok(dueTooltip(0).includes("卡片中心"));
  assert.ok(!dueTooltip(0).includes("0 张"));
  for (const text of [dueLabel(0), dueLabel(3), dueTooltip(0), dueTooltip(3)]) {
    assert.ok(/[\u4e00-\u9fff]/.test(text), `expected Chinese: ${text}`);
  }
});
// -- the count the status bar shows -----------------------------------------

test("the label tracks the queue, so the two can never disagree", () => {
  // The count comes from the same `buildQueue` call the review pane makes. This
  // is an integration check rather than a unit one on purpose: a cheaper
  // approximation would be easy to write and would eventually disagree with what
  // opening the pane shows, which is how a status bar becomes a number the user
  // learns to ignore.
  const cards = [card("a"), card("b"), card("c")];
  const plan = buildQueue({
    cards,
    reviews: [],
    options: { day: TODAY, now: NOW, answeredToday: [] },
  });
  assert.equal(dueLabel(plan.counts.total), "卡片 3");
});

test("a spent quota reads as nothing due rather than as a negative", () => {
  // `counts.total` is what the limits still admit, so a spent day can leave it
  // at zero while cards exist. The label must say "卡片", and the clamp in the
  // plugin is what keeps a negative out of it.
  const cards = [card("a"), card("b")];
  const reviews = [
    answer("a", { stateBefore: "new", day: TODAY }),
    answer("b", { stateBefore: "new", day: TODAY }),
  ];
  const plan = buildQueue({
    cards,
    reviews,
    options: { day: TODAY, now: NOW, newLimit: 2, reviewLimit: 10, answeredToday: [] },
  });
  assert.equal(dueLabel(Math.max(0, plan.counts.total)), "卡片");
});
// -- the "already studied" marker -------------------------------------------

test("a card with no reps has no marker at all", () => {
  // Not "已学 0 次": a marker that contradicts itself is worse than no marker.
  assert.equal(studiedLabel(0), null);
  assert.equal(studiedLabel(-1), null);
  assert.equal(studiedLabel(Number.NaN), null);
});

test("a studied card says how many times", () => {
  assert.equal(studiedLabel(1), "已学 1 次");
  assert.equal(studiedLabel(12), "已学 12 次");
  assert.equal(studiedLabel(2.7), "已学 2 次");
});

test("the marker is a different question from the scheduler state", () => {
  // `review` with zero reps is reachable: a card migrated from v0.1 keeps its
  // schedule but has never been answered here. The marker must follow the reps,
  // not the state, or the library would claim it has been studied.
  const migrated = card("m", { state: "review", reps: 0 });
  assert.equal(studiedLabel(migrated.reps), null);
  const studiedOnce = card("s", { state: "learning", reps: 1 });
  assert.equal(studiedLabel(studiedOnce.reps), "已学 1 次");
});