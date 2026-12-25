import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addCards,
  cardListQueue,
  duplicateCardList,
  moveCard,
  moveCardTo,
  newCardList,
  normalizeListName,
  pruneList,
  removeCards,
  reorderManual,
} from "../.build/cardLists.js";

const card = (id, due = "2026-01-01", extra = {}) => ({
  id, file: "n.md", kind: "basic", deck: "D", tags: [], state: "review", due,
  learningStep: null, stability: 1, difficulty: 1, reps: 1, lapses: 0,
  intervalDays: 1, lastReview: null, suspended: false, ...extra,
});

test("a new list starts empty with a normalized name", () => {
  const list = newCardList("  我的   列表  ", "2026-03-05");
  assert.equal(list.name, "我的 列表");
  assert.deepEqual(list.cardIds, []);
  assert.equal(newCardList("   ", "2026-03-05").name, "未命名卡列表");
  assert.ok(list.id.startsWith("cl-"));
  assert.equal(normalizeListName("a\n b"), "a b");
});

test("cards are added once and removed without touching the rest", () => {
  let list = newCardList("L", "d");
  list = addCards(list, ["a", "b", "a", ""], "d2");
  assert.deepEqual(list.cardIds, ["a", "b"]);
  list = removeCards(list, ["a"], "d3");
  assert.deepEqual(list.cardIds, ["b"]);
});

test("moveCard reorders and clamps invalid indexes", () => {
  let list = addCards(newCardList("L", "d"), ["a", "b", "c"], "d");
  list = moveCard(list, 0, 2, "d");
  assert.deepEqual(list.cardIds, ["b", "c", "a"]);
  const same = moveCard(list, 9, 0, "d");
  assert.deepEqual(same.cardIds, ["b", "c", "a"]);
});

test("pruneList drops unknown ids only", () => {
  const list = addCards(newCardList("L", "d"), ["a", "b"], "d");
  const { list: pruned, removed } = pruneList(list, new Set(["b"]));
  assert.deepEqual(pruned.cardIds, ["b"]);
  assert.deepEqual(removed, ["a"]);
});

test("list queues respect scope, order and eligibility", () => {
  const cards = [
    card("a", "2026-01-01"),
    card("b", "2099-01-01"),
    card("c", "2026-01-02", { suspended: true }),
    card("d", "2026-01-03", { buriedDay: "2026-03-05" }),
  ];
  const base = addCards(newCardList("L", "d"), ["a", "b", "c", "d"], "d");
  assert.deepEqual(cardListQueue(base, cards, { day: "2026-03-05", now: Date.parse("2026-03-05T12:00:00Z") }), ["a", "b"]);
  assert.deepEqual(
    cardListQueue({ ...base, scope: "due" }, cards, { day: "2026-03-05", now: Date.parse("2026-03-05T12:00:00Z") }),
    ["a"],
  );
  assert.deepEqual(
    cardListQueue({ ...base, order: "due", scope: "all" }, cards, { day: "2026-03-05", now: Date.parse("2026-03-05T12:00:00Z") }),
    ["a", "b"],
  );
  const randomOne = cardListQueue({ ...base, order: "random" }, cards, { day: "2026-03-05", now: 0, salt: 1 });
  const randomTwo = cardListQueue({ ...base, order: "random" }, cards, { day: "2026-03-05", now: 0, salt: 1 });
  assert.deepEqual(randomOne, randomTwo);
});
test("moveCardTo moves by id and clamps the target index", () => {
  const list = { ...newCardList("x", "2026-10-22"), cardIds: ["a", "b", "c", "d"] };
  assert.deepEqual(moveCardTo(list, "a", 2, "now").cardIds, ["b", "c", "a", "d"]);
  assert.deepEqual(moveCardTo(list, "d", 0, "now").cardIds, ["d", "a", "b", "c"]);
  assert.deepEqual(moveCardTo(list, "b", 99, "now").cardIds, ["a", "c", "d", "b"]);
  assert.deepEqual(moveCardTo(list, "missing", 1, "now").cardIds, ["a", "b", "c", "d"]);
  assert.equal(moveCardTo(list, "a", 1, "now").updatedAt, "now");
});

test("a manual drag switches a due/random list back to manual order", () => {
  const list = { ...newCardList("x", "2026-10-22"), order: "random" };
  assert.equal(reorderManual(list, "now").order, "manual");
  assert.equal(reorderManual(list, "now").updatedAt, "now");
  assert.equal(reorderManual({ ...list, order: "manual" }, "now").order, "manual");
});

test("duplicating copies cards and practice, with a new id", () => {
  const list = { ...newCardList("x", "2026-10-22"), cardIds: ["a", "b"], practice: true, order: "due" };
  const copy = duplicateCardList(list, "副本", "now");
  assert.notEqual(copy.id, list.id);
  assert.deepEqual(copy.cardIds, ["a", "b"]);
  assert.equal(copy.practice, true);
  assert.equal(copy.order, "manual");
  assert.equal(copy.name, "副本");
  assert.equal(copy.pinned, false);
});
