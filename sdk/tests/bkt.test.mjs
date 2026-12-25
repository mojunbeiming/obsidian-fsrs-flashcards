import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BKT, flowAdjustment, flowTier, masteryOf, updateMastery } from "../.build/bkt.js";

test("a correct answer raises mastery but never past certainty", () => {
  const next = updateMastery(0.2, true);
  assert.ok(next > 0.2 && next < 1);
});

test("a wrong answer lowers the posterior", () => {
  assert.ok(updateMastery(0.8, false) < 0.8);
});

test("replaying a streak of correct answers converges upward", () => {
  const ratings = Array.from({ length: 20 }, () => ({ rating: 4 }));
  const mastery = masteryOf(ratings);
  assert.ok(mastery > DEFAULT_BKT.pInit + 0.4);
  const bad = Array.from({ length: 20 }, () => ({ rating: 1 }));
  assert.ok(masteryOf(bad) < mastery);
});

test("ignored answers do not move mastery", () => {
  assert.equal(masteryOf([{ rating: 4, undone: true }, { rating: 1, practice: true }]), DEFAULT_BKT.pInit);
});

test("the flow tier follows the accuracy band and needs a sample", () => {
  assert.equal(flowTier(0.5, 5), "channel");
  assert.equal(flowTier(0.5, 20), "anxious");
  assert.equal(flowTier(0.75, 20), "channel");
  assert.equal(flowTier(0.95, 20), "bored");
});

test("an anxious tier lowers the challenge instead of pushing harder", () => {
  const anxious = flowAdjustment("anxious", 0.6);
  const bored = flowAdjustment("bored", 0.95);
  assert.ok(anxious.newLimitScale < 1);
  assert.ok(anxious.challengeRetention < bored.challengeRetention);
  assert.ok(bored.newLimitScale > 1);
  assert.ok(anxious.reason.includes("60%"));
});
