import test from "node:test";
import assert from "node:assert/strict";
import { areaPath, dayDetail, deltaBetween, nearestIndex, niceTicks } from "../.build/chart.js";

test("niceTicks produces round, increasing ticks", () => {
  assert.deepEqual(niceTicks(7), [0, 2, 4, 6, 8]);
  assert.deepEqual(niceTicks(0), [0]);
  const ticks = niceTicks(93);
  assert.equal(ticks[0], 0);
  assert.ok(ticks[ticks.length - 1] >= 93);
  for (let index = 1; index < ticks.length; index += 1) assert.ok(ticks[index] > ticks[index - 1]);
});

test("areaPath closes the polyline to the baseline", () => {
  const path = areaPath([{ x: 0, y: 10 }, { x: 10, y: 20 }], 30);
  assert.ok(path.startsWith("M 0.0 30.0"));
  assert.ok(path.includes("L 0.0,10.0 10.0,20.0"));
  assert.ok(path.endsWith("Z"));
});

test("nearestIndex picks the closest sample", () => {
  assert.equal(nearestIndex([0, 10, 20], 11), 1);
  assert.equal(nearestIndex([0, 10, 20], 99), 2);
  assert.equal(nearestIndex([], 5), -1);
});

test("dayDetail counts only live reviews and distinct cards", () => {
  const detail = dayDetail([
    { day: "2026-10-23", cardId: "a", rating: 4 },
    { day: "2026-10-23", cardId: "a", rating: 3 },
    { day: "2026-10-23", cardId: "b", rating: 1 },
    { day: "2026-10-23", cardId: "c", rating: 5, undone: true },
    { day: "2026-10-22", cardId: "d", rating: 3 },
  ], "2026-10-23");
  assert.equal(detail.reviews, 3);
  assert.equal(detail.correct, 2);
  assert.equal(detail.cards, 2);
  assert.ok(Math.abs(detail.accuracy - 2 / 3) < 1e-9);
});

test("deltaBetween is null without a previous window", () => {
  assert.equal(deltaBetween(5, null), null);
  assert.equal(deltaBetween(5, 2), 3);
});

test("niceTicks refuses a step that would never advance", () => {
  assert.deepEqual(niceTicks(Number.MIN_VALUE), [0]);
});
