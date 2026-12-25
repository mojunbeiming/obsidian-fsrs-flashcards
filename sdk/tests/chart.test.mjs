import test from "node:test";
import assert from "node:assert/strict";
import { dayOfInstant } from "../.build/clock.js";
import {
  clusterDots,
  dayLabel,
  daySeries,
  dueDayKey,
  logScale,
  ringDash,
  shiftDay,
  stackedWidths,
  statusBuckets,
  terrainSplit,
} from "../.build/chart.js";

const node = (over) => ({
  deck: "A", total: 10, sample: 5, stability: 3, availability: 0.9, dueCount: 0, status: "exploring", fog: 0.2, ...over,
});

const review = (over) => ({
  cardId: "c1", deck: "A", day: "2026-10-22", reviewedAt: "2026-10-22T12:00:00.000Z",
  rating: 3, stability: 2, ...over,
});

test("log scale pins the origin and the max, and never leaves 0..1", () => {
  assert.equal(logScale(0), 0);
  assert.equal(logScale(40), 1);
  assert.ok(logScale(7) > 0 && logScale(7) < 1);
  assert.equal(logScale(-5), 0);
  assert.equal(logScale(400), 1);
});

test("nodes without history are counted, not spread", () => {
  const split = terrainSplit([node({ deck: "A" }), node({ deck: "B", sample: 0, stability: 0, status: "fog" })]);
  assert.equal(split.live.length, 1);
  assert.equal(split.live[0].key, "A");
  assert.equal(split.unexplored, 1);
});

test("an all-zero domain has no live points", () => {
  const split = terrainSplit([node({ sample: 0, stability: 0 }), node({ deck: "B", sample: 0, stability: 0 })]);
  assert.deepEqual(split.live, []);
  assert.equal(split.unexplored, 2);
});

test("cluster dots follow the grid deterministically", () => {
  assert.deepEqual(clusterDots(3, 2, 10), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]);
  assert.deepEqual(clusterDots(0), []);
});

test("day series covers the window, in order, ending today", () => {
  const series = daySeries([review()], "2026-10-22", 14);
  assert.equal(series.length, 14);
  assert.equal(series[13].day, "2026-10-22");
  assert.equal(series[13].reviews, 1);
  assert.equal(series[13].deltaS, 2);
  assert.equal(series[0].day, "2026-10-09");
});

test("a lapse never subtracts from the day's consolidation", () => {
  const series = daySeries([
    review({ stability: 5 }),
    review({ day: "2026-10-22", stability: 1 }),
  ], "2026-10-22", 3);
  assert.equal(series[2].deltaS, 5);
  assert.equal(series[2].reviews, 2);
  assert.equal(series[2].correct, 2);
});

test("ignored answers stay out of the day totals", () => {
  const series = daySeries([
    review({ undone: true }),
    review({ practice: true }),
    review(),
  ], "2026-10-22", 2);
  assert.equal(series[1].reviews, 1);
});

test("status buckets count every node exactly once", () => {
  const buckets = statusBuckets([
    node({ status: "fog" }), node({ status: "solid" }), node({ status: "solid" }), node({ status: "autonomous" }),
  ]);
  assert.deepEqual(buckets, { fog: 1, exploring: 0, solid: 2, autonomous: 1 });
  const total = Object.values(buckets).reduce((sum, value) => sum + value, 0);
  assert.equal(total, 4);
});

test("ring dash clamps and always closes the circle", () => {
  const full = ringDash(2, 100);
  assert.equal(full.dash, 100);
  assert.equal(full.gap, 0);
  const none = ringDash(-1, 100);
  assert.equal(none.dash, 0);
  assert.equal(none.gap, 100);
  const half = ringDash(0.5, 100);
  assert.equal(half.dash + half.gap, 100);
});

test("stacked widths normalize, and an empty bucket gets zero width", () => {
  assert.deepEqual(stackedWidths([1, 1, 2]), [0.25, 0.25, 0.5]);
  assert.deepEqual(stackedWidths([0, 0]), [0, 0]);
});

test("day labels are compact when asked", () => {
  assert.equal(dayLabel("2026-10-22", false), "10-22");
  assert.equal(dayLabel("2026-10-22", true), "22");
  assert.equal(shiftDay("2026-10-22", -13), "2026-10-09");
});

test("an instant due date becomes the local civil day", () => {
  const due = "2026-10-22T20:30:00.000Z";
  assert.equal(dueDayKey(due), dayOfInstant(Date.parse(due)));
  assert.equal(dueDayKey("2026-10-22"), "2026-10-22");
  assert.equal(dueDayKey(""), null);
});

test("an unknown node status is fog, not NaN", () => {
  const buckets = statusBuckets([node({ status: "constructor" }), node({ status: "solid" })]);
  assert.deepEqual(buckets, { fog: 1, exploring: 0, solid: 1, autonomous: 0 });
});
