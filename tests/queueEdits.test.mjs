import assert from "node:assert/strict";
import { test } from "node:test";
import { addToToday, applyQueueEdits, emptyEdits, normalizeEdits, removeFromToday, resetToday, setTodayOrder } from "../.build/queueEdits.js";

const card = (id, extra = {}) => ({ id, suspended: false, orphaned: false, buriedDay: null, ...extra });

test("edits from another day are discarded", () => {
  assert.deepEqual(normalizeEdits({ day: "2026-01-01", added: ["a"], removed: [] }, "2026-03-05"), emptyEdits("2026-03-05"));
  assert.deepEqual(normalizeEdits(null, "2026-03-05"), emptyEdits("2026-03-05"));
});

test("removed hides a base card, added brings it back", () => {
  const base = ["a", "b"];
  const cards = [card("a"), card("b"), card("c")];
  let edits = emptyEdits("2026-03-05");
  edits = removeFromToday(edits, "a");
  assert.deepEqual(applyQueueEdits(base, edits, cards, "2026-03-05"), ["b"]);
  edits = addToToday(edits, "a");
  assert.deepEqual(edits.removed.includes("a"), false);
  assert.deepEqual(applyQueueEdits(base, edits, cards, "2026-03-05"), ["a", "b"]);
  edits = addToToday(edits, "c");
  assert.deepEqual(applyQueueEdits(base, edits, cards, "2026-03-05"), ["a", "b", "c"]);
});

test("unavailable cards are filtered even when added by hand", () => {
  const cards = [card("a"), card("b", { suspended: true }), card("c", { buriedDay: "2026-03-05" })];
  let edits = emptyEdits("2026-03-05");
  edits = addToToday(addToToday(addToToday(edits, "a"), "b"), "c");
  assert.deepEqual(applyQueueEdits([], edits, cards, "2026-03-05"), ["a"]);
});

test("manual order wins, and newly due cards append at the end", () => {
  const cards = [card("a"), card("b"), card("c"), card("d")];
  let edits = emptyEdits("2026-03-05");
  edits = setTodayOrder(edits, ["c", "a"]);
  edits = addToToday(edits, "d");
  assert.deepEqual(applyQueueEdits(["a", "b"], edits, cards, "2026-03-05"), ["c", "a", "b", "d"]);
});

test("reset clears the day's edits", () => {
  let edits = addToToday(emptyEdits("2026-03-05"), "a");
  edits = removeFromToday(edits, "b");
  assert.deepEqual(resetToday(edits), emptyEdits("2026-03-05"));
});