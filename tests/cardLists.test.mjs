import assert from "node:assert/strict";
import { test } from "node:test";
import { addCards, cardListQueue, moveCard, newCardList, normalizeListName, pruneList, removeCards } from "../.build/cardLists.js";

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