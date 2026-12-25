import test from "node:test";
import assert from "node:assert/strict";
import {
  METRIC_DEFS,
  METRIC_KEYS,
  conditionText,
  customIdFrom,
  customMet,
  customPointsFor,
  formatMetric,
  metricValue,
  newCustomDraft,
  normalizeCustom,
  totalPointsFor,
  validateCustom,
} from "../.build/achievementMetrics.js";
import { computeFacts, achievementPoints, totalAchievementPoints } from "../.build/game.js";

const facts = computeFacts({
  reviews: [], cards: [], nodes: [], modules: [], today: "2026-10-23", dailyGoal: 20,
});

function custom(overrides = {}) {
  return {
    id: "custom:x", name: "x", description: "", icon: "award", tier: "silver", category: "memory",
    metric: "consolidation", comparator: "gte", target: 10, enabled: true, createdAt: "",
    ...overrides,
  };
}

test("every metric has a definition and reads the facts", () => {
  for (const key of METRIC_KEYS) {
    assert.ok(METRIC_DEFS[key]);
    assert.equal(typeof metricValue(facts, key), "number");
  }
  assert.equal(metricValue({ ...facts, consolidation: 12.34 }, "consolidation"), 12.34);
  assert.equal(formatMetric("consolidation", 12.34), "12.3天");
});

test("gte and lte comparisons both work", () => {
  const high = custom({ target: 5, comparator: "gte" });
  assert.equal(customMet(high, { ...facts, consolidation: 5 }), true);
  assert.equal(customMet(high, { ...facts, consolidation: 4.9 }), false);
  const low = custom({ metric: "dueToday", comparator: "lte", target: 3 });
  assert.equal(customMet(low, { ...facts, dueToday: 3 }), true);
  assert.equal(customMet(low, { ...facts, dueToday: 4 }), false);
});

test("disabled custom achievements earn nothing", () => {
  const active = custom({ tier: "gold", target: 1 });
  const disabled = custom({ id: "custom:y", tier: "platinum", target: 1, enabled: false });
  const met = { ...facts, consolidation: 10 };
  assert.equal(customPointsFor(met, [active, disabled]), 50);
  assert.equal(totalPointsFor([active, disabled]), 50);
  assert.equal(totalPointsFor([active]), 50);
});

test("built-in points are separate from the custom total", () => {
  assert.equal(totalAchievementPoints(), 320);
  assert.equal(achievementPoints(facts), 0);
  assert.equal(customPointsFor(facts, []), 0);
});

test("validation catches bad targets and metrics", () => {
  assert.ok(validateCustom(custom({ name: "" })).length > 0);
  assert.ok(validateCustom(custom({ target: 0 })).length > 0);
  assert.ok(validateCustom(custom({ target: Number.NaN })).length > 0);
  assert.ok(validateCustom(custom({ metric: "nope" })).length > 0);
  assert.equal(validateCustom(custom()).length, 0);
});

test("ids stay unique and condition text reads like a rule", () => {
  assert.equal(customIdFrom("连续 5 天", []), "custom:连续-5-天");
  assert.equal(customIdFrom("连续 5 天", [custom({ id: "custom:连续-5-天" })]), "custom:连续-5-天-2");
  assert.equal(conditionText(custom({ target: 7 })), "累计巩固稳定度 ≥ 7.0天");
});

test("normalize trims and keeps the comparator honest", () => {
  const draft = newCustomDraft();
  const normalized = normalizeCustom({ ...custom(), name: "  x  ", description: " d ", comparator: "nope" });
  assert.equal(normalized.name, "x");
  assert.equal(normalized.comparator, "gte");
  assert.equal(typeof draft.target, "number");
});

test("prototype names are rejected instead of crashing the board", () => {
  const bad = custom({ metric: "constructor" });
  assert.ok(validateCustom(bad).includes("未知的指标"));
  assert.equal(customMet(bad, facts), false);
  assert.equal(customPointsFor(facts, [bad]), 0);
  assert.ok(conditionText(bad).includes("未知指标"));
});
