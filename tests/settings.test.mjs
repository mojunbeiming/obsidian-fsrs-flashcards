/**
 * Settings loading.
 *
 * `mergeSettings` is the boundary between a settings file written by some other
 * version and the code that reads it. Everything here is about that boundary
 * failing safely: a missing key must fall back, a key of the wrong type must
 * fall back, and a key that no longer exists must not sneak into the object just
 * because the file still has it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SETTINGS, mergeSettings } from "../.build/settings.js";

test("a missing settings object yields the defaults", () => {
  assert.deepEqual(mergeSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings("nonsense"), DEFAULT_SETTINGS);
});

test("a key of the wrong type falls back to its default", () => {
  // A settings file is JSON a user can edit. `newPerDay: "20"` must not reach
  // the queue as a string, and `learningSteps: 5` must not reach the scheduler
  // as a number where a list belongs.
  const merged = mergeSettings({ newPerDay: "20", learningSteps: 5, desiredRetention: null });
  assert.equal(merged.newPerDay, DEFAULT_SETTINGS.newPerDay);
  assert.deepEqual(merged.learningSteps, DEFAULT_SETTINGS.learningSteps);
  assert.equal(merged.desiredRetention, DEFAULT_SETTINGS.desiredRetention);
});

test("a stored value of the right type is kept", () => {
  const merged = mergeSettings({ newPerDay: 7, learningSteps: [3, 30], statusBar: false });
  assert.equal(merged.newPerDay, 7);
  assert.deepEqual(merged.learningSteps, [3, 30]);
  assert.equal(merged.statusBar, false);
});

test("an array setting is copied rather than aliased", () => {
  // The returned object is the live settings object. If it shared an array with
  // the caller's input, a later `push` on one would silently edit the other.
  const steps = [1, 10];
  const merged = mergeSettings({ learningSteps: steps });
  merged.learningSteps.push(99);
  assert.deepEqual(steps, [1, 10]);
});

test("keys that no longer exist are dropped rather than carried along", () => {
  // `markerPrefix`, `scanDebounceMs` and `showStreakStrip` were removed in
  // v0.2.2: the first two were tuning knobs nobody could choose a value for, and
  // the third was a switch with no decision behind it. An old file still has
  // them, and they must not reappear in the runtime object -- a key that is
  // present but read by nothing is how the next reader concludes it matters.
  const merged = mergeSettings({
    markerPrefix: "xx-",
    scanDebounceMs: 50,
    showStreakStrip: false,
  });
  assert.equal("markerPrefix" in merged, false);
  assert.equal("scanDebounceMs" in merged, false);
  assert.equal("showStreakStrip" in merged, false);
});

test("the legacy reader's options survive, because they still do something", () => {
  // These five only take effect with `legacySyntax` on, but with it on they
  // drive the reader -- so they are hidden in the interface rather than deleted
  // from the model. Dropping them here would make an old vault's cards
  // unreadable with no way to say why.
  const merged = mergeSettings({
    legacySyntax: true,
    cardMarker: "||",
    clozeEnabled: false,
    noteTags: ["fc"],
    folders: ["学习"],
    folderDecks: [{ folder: "学习", deck: "学习" }],
  });
  assert.equal(merged.cardMarker, "||");
  assert.equal(merged.clozeEnabled, false);
  assert.deepEqual(merged.noteTags, ["fc"]);
  assert.deepEqual(merged.folders, ["学习"]);
  assert.deepEqual(merged.folderDecks, [{ folder: "学习", deck: "学习" }]);
});

test("the status bar defaults to on", () => {
  // It is the one entry point that is always visible, so the default has to be
  // "shown": a feature nobody can find is a feature nobody has.
  assert.equal(DEFAULT_SETTINGS.statusBar, true);
  assert.equal(mergeSettings({}).statusBar, true);
});

test("the tree order defaults to cards first", () => {
  assert.equal(DEFAULT_SETTINGS.treeDeckOrder, "cards-first");
});
test("partial-credit ratios default to the documented table", () => {
  const settings = mergeSettings({});
  assert.equal(settings.blankEasyRatio, 1);
  assert.equal(settings.blankGoodRatio, 0.75);
  assert.equal(settings.blankHardRatio, 0.4);
  assert.equal(settings.shortEasyRatio, 1);
  assert.equal(settings.shortGoodRatio, 0.75);
  assert.equal(settings.shortHardRatio, 0.4);
  assert.equal(settings.shortRequiredPointFloor, 0);
});

test("crossed ratio boundaries fall back to the defaults as a unit", () => {
  const easyBelowGood = mergeSettings({ blankEasyRatio: 0.2, blankGoodRatio: 0.8, blankHardRatio: 0.5 });
  assert.equal(easyBelowGood.blankEasyRatio, 1);
  assert.equal(easyBelowGood.blankGoodRatio, 0.75);
  assert.equal(easyBelowGood.blankHardRatio, 0.4);
  const goodBelowHard = mergeSettings({ shortEasyRatio: 1, shortGoodRatio: 0.2, shortHardRatio: 0.5 });
  assert.equal(goodBelowHard.shortGoodRatio, 0.75);
  assert.equal(goodBelowHard.shortHardRatio, 0.4);
  // Out-of-range values are not ratios at all.
  const outOfRange = mergeSettings({ blankEasyRatio: 2 });
  assert.equal(outOfRange.blankEasyRatio, 1);
});

test("the required-point floor is clamped to 0..1", () => {
  assert.equal(mergeSettings({ shortRequiredPointFloor: 0.5 }).shortRequiredPointFloor, 0.5);
  assert.equal(mergeSettings({ shortRequiredPointFloor: 9 }).shortRequiredPointFloor, 0);
  assert.equal(mergeSettings({ shortRequiredPointFloor: -1 }).shortRequiredPointFloor, 0);
  assert.equal(mergeSettings({ shortRequiredPointFloor: "half" }).shortRequiredPointFloor, 0);
});