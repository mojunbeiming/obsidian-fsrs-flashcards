import test from "node:test";
import assert from "node:assert/strict";
import {
  consolidationOf,
  fogOf,
  nodeState,
  nodeStateForDecks,
  rankForConsolidation,
  statusOf,
} from "../.build/domain.js";
import { dayOfInstant } from "../.build/clock.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-22T12:00:00.000Z");

const card = (over = {}) => ({
  id: "c1",
  deck: "A",
  stability: 10,
  intervalDays: 10,
  due: "2026-10-20",
  reps: 3,
  lapses: 0,
  state: "review",
  lastReview: "2026-10-12T12:00:00.000Z",
  ...over,
});

test("an unstudied deck is fully fogged", () => {
  const node = nodeState([card({ reps: 0, stability: 0, due: "2026-10-22" })], "A", NOW, "2026-10-22");
  assert.equal(node.status, "fog");
  assert.equal(node.sample, 0);
  assert.ok(node.fog >= 0.9);
});

test("stability drives the status thresholds", () => {
  assert.equal(statusOf(0, 0, 3, 0), "fog");
  assert.equal(statusOf(2, 0.9, 3, 5), "exploring");
  assert.equal(statusOf(10, 0.9, 2, 5), "solid");
  assert.equal(statusOf(40, 0.9, 0, 5), "autonomous");
});

test("availability is the real retrievability, not a decoration", () => {
  const fresh = nodeState([card()], "A", NOW, "2026-10-22");
  const stale = nodeState([card({ lastReview: "2026-08-01T12:00:00.000Z" })], "A", NOW, "2026-10-22");
  assert.ok(fresh.availability > 0 && fresh.availability <= 1);
  assert.ok(stale.availability < fresh.availability);
});

test("fog thins as stability grows and never disappears entirely", () => {
  assert.ok(fogOf(0) > fogOf(10));
  assert.ok(fogOf(100) >= 0.06);
});

test("the due count covers cards whose due date has arrived", () => {
  const node = nodeState(
    [card({ id: "a", due: "2026-10-22" }), card({ id: "b", due: "2026-11-30" })],
    "A",
    NOW,
    "2026-10-22",
  );
  assert.equal(node.dueCount, 1);
});

test("consolidation sums positive gains only", () => {
  const reviews = [
    { cardId: "a", stability: 2 },
    { cardId: "a", stability: 5 },
    { cardId: "b", stability: 1 },
    { cardId: "b", stability: 0.5 },
    { cardId: "c", stability: 3, undone: true },
  ];
  assert.equal(consolidationOf(reviews), 2 + 3 + 1);
});

test("ranks start at 见习 and move with consolidation", () => {
  assert.equal(rankForConsolidation(0).title, "见习");
  assert.equal(rankForConsolidation(30).title, "白银");
  const gold = rankForConsolidation(70);
  assert.equal(gold.title, "黄金");
  assert.ok(gold.progress >= 0 && gold.progress <= 1);
});

test("nodeStateForDecks matches a deck and its children by whole levels", () => {
  const cards = [
    card({ id: "a", deck: "移动::企业::理念" }),
    card({ id: "b", deck: "移动::企业家" }),
    card({ id: "c", deck: "移动::企业::品牌" }),
  ];
  const node = nodeStateForDecks(cards, ["移动::企业"], "企业", NOW, "2026-10-22");
  assert.equal(node.total, 2);
  assert.equal(node.deck, "企业");
});

test("an instant due date counts on its local civil day", () => {
  const due = "2026-10-22T20:30:00.000Z";
  const local = dayOfInstant(Date.parse(due));
  const cardUnder = card({ due, lastReview: "2026-10-12T12:00:00.000Z" });
  assert.equal(nodeStateForDecks([cardUnder], ["A"], "A", NOW, local).dueCount, 1);
  const previous = dayOfInstant(Date.parse(due) - 2 * DAY);
  assert.equal(nodeStateForDecks([cardUnder], ["A"], "A", NOW, previous).dueCount, 0);
});
