import test from "node:test";
import assert from "node:assert/strict";
import {
  forecastDue,
  heatmapWeeks,
  radarGeometry,
  stabilityHistogram,
} from "../.build/chart.js";
import {
  ACHIEVEMENTS,
  achievementPoints,
  computeFacts,
  totalAchievementPoints,
} from "../.build/game.js";

test("radar geometry puts a full value at the top and scales the polygon", () => {
  const geometry = radarGeometry([
    { label: "a", value: 1 },
    { label: "b", value: 0.5 },
    { label: "c", value: 0 },
    { label: "d", value: 1 },
  ], 100, 100, 50);
  assert.equal(geometry.axes.length, 4);
  assert.equal(geometry.rings.length, 4);
  assert.equal(geometry.polygon.split(" ").length, 4);
  assert.ok(Math.abs(geometry.points[0].x - 100) < 0.01);
  assert.ok(Math.abs(geometry.points[0].y - 50) < 0.01);
  assert.ok(Math.abs(geometry.points[2].x - 100) < 0.01);
  assert.ok(Math.abs(geometry.points[2].y - 100) < 0.01);
});

test("a histogram buckets cards by stability and keeps empty buckets", () => {
  const rows = stabilityHistogram([
    { stability: 0.5 }, { stability: 2 }, { stability: 2.5 }, { stability: 10 }, { stability: 40 },
  ]);
  assert.deepEqual(rows.map((row) => row.count), [1, 2, 0, 1, 0, 1]);
  assert.equal(rows.length, 6);
});

test("forecast counts overdue cards today and ignores the far future", () => {
  const today = "2026-10-22";
  const points = forecastDue([
    { due: "2026-10-20" },
    { due: "2026-10-22" },
    { due: "2026-10-24" },
    { due: "2026-11-05" },
    { due: "2026-10-23", suspended: true },
  ], today, 7);
  assert.equal(points.length, 7);
  assert.equal(points[0].count, 2);
  assert.equal(points[2].count, 1);
  assert.equal(points.reduce((sum, point) => sum + point.count, 0), 3);
});

test("the heatmap always covers eight aligned weeks", () => {
  const today = "2026-10-22";
  const reviews = [
    { day: today }, { day: today }, { day: today },
    { day: "2026-10-21" }, { day: "2026-10-20" },
    { day: "2026-10-22", undone: true },
  ];
  const weeks = heatmapWeeks(reviews, today, 8);
  assert.equal(weeks.length, 8);
  assert.ok(weeks.every((week) => week.length === 7));
  const cells = weeks.flat();
  assert.equal(cells.length, 56);
  assert.equal(cells.find((cell) => cell.day === today)?.count, 3);
  assert.equal(cells.find((cell) => cell.day === today)?.level, 1);
  assert.equal(cells.find((cell) => cell.day === "2026-10-21")?.count, 1);
});

test("every achievement carries an icon, a tier and a progress reading", () => {
  assert.equal(ACHIEVEMENTS.length, 8);
  for (const item of ACHIEVEMENTS) {
    assert.ok(item.icon.length > 0, item.id);
    assert.ok(["bronze", "silver", "gold", "platinum"].includes(item.tier), item.id);
    assert.ok(item.progress, item.id);
  }
  assert.equal(totalAchievementPoints(), 320);
});

test("achievement progress reports current against target", () => {
  const base = computeFacts({ reviews: [], cards: [], nodes: [], modules: [], today: "2026-10-22", dailyGoal: 20 });
  assert.equal(achievementPoints(base), 0);
  assert.equal(base.modulesTotal, 0);
  assert.equal(base.cardsTotal, 0);
  const first = ACHIEVEMENTS.find((item) => item.id === "first-solid");
  assert.deepEqual(first.progress({ ...base, nodesSolid: 1 }), { current: 1, target: 1 });
  const gain = ACHIEVEMENTS.find((item) => item.id === "day-gain");
  assert.deepEqual(gain.progress({ ...base, bestDayGain: 4.5 }), { current: 4.5, target: 10 });
  const module = ACHIEVEMENTS.find((item) => item.id === "module-solid");
  assert.deepEqual(module.progress({ ...base, modulesSolid: 2, modulesTotal: 5 }), { current: 2, target: 5 });
});
