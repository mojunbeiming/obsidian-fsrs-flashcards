import test from "node:test";
import assert from "node:assert/strict";
import { cardStatus, daysUntil, dueLabel, filterCards, sortCards, statusCounts, deckOptions, tagOptions } from "../.build/cardQuery.js";

const DAY = "2026-10-22";
function card(overrides = {}) {
  return {
    id: "c1", file: "a.md", kind: "basic", deck: "移动::企业::理念", tags: ["企业", "理念"],
    state: "review", due: "2026-10-24", learningStep: null, stability: 5, difficulty: 5,
    reps: 2, lapses: 0, intervalDays: 2, lastReview: "2026-10-20", suspended: false,
    questionKind: "recall", preview: "企业战略的定义", content: { kind: "recall", promptSource: "inline", promptInline: "企业战略的定义", answer: "..." },
    ...overrides,
  };
}

test("status labels cover every card state", () => {
  assert.equal(cardStatus(card({ state: "new", due: "2026-10-22" }), DAY).label, "新卡");
  assert.equal(cardStatus(card({ state: "learning" }), DAY).label, "学习中");
  assert.equal(cardStatus(card({ state: "relearning" }), DAY).label, "重学");
  assert.equal(cardStatus(card({}), DAY).label, "复习");
  assert.equal(cardStatus(card({ suspended: true }), DAY).label, "暂停");
  assert.equal(cardStatus(card({ orphaned: true }), DAY).label, "失效");
});

test("due labels are relative and honest about overdue", () => {
  assert.equal(dueLabel(card({ due: "2026-10-20" }), DAY), "逾期 2 天");
  assert.equal(dueLabel(card({ due: "2026-10-22" }), DAY), "今天到期");
  assert.equal(dueLabel(card({ due: "2026-10-23" }), DAY), "明天到期");
  assert.equal(dueLabel(card({ due: "2026-10-29" }), DAY), "7 天后");
  assert.equal(dueLabel(card({ state: "new" }), DAY), "未开始");
  assert.equal(daysUntil(card({ due: "2026-10-19" }), DAY), -3);
});

test("filters combine deck, tag, status and text", () => {
  const cards = [
    card({ id: "a", deck: "移动::企业::理念", preview: "战略定义" }),
    card({
      id: "b", deck: "移动::常识::上", preview: "常识判断", tags: ["常识"], state: "new", due: "2026-10-22",
      content: { kind: "recall", promptSource: "inline", promptInline: "常识判断", answer: "..." },
    }),
    card({ id: "c", deck: "移动::企业::战略", preview: "战略选择", suspended: true }),
  ];
  assert.deepEqual(filterCards(cards, { deck: "移动::企业::理念" }, DAY).map((c) => c.id), ["a"]);
  assert.deepEqual(filterCards(cards, { tag: "常识" }, DAY).map((c) => c.id), ["b"]);
  assert.deepEqual(filterCards(cards, { status: "new" }, DAY).map((c) => c.id), ["b"]);
  assert.deepEqual(filterCards(cards, { query: "战略" }, DAY).map((c) => c.id), ["a", "c"]);
  assert.deepEqual(filterCards(cards, { status: "all", query: "战略", exclude: new Set(["a"]) }, DAY).map((c) => c.id), ["c"]);
});

test("status counts and option lists come from the cards", () => {
  const cards = [card({}), card({ state: "new" }), card({ suspended: true })];
  const counts = statusCounts(cards, DAY);
  assert.equal(counts.review, 1);
  assert.equal(counts.new, 1);
  assert.equal(counts.suspended, 1);
  assert.deepEqual(deckOptions(cards), ["移动::企业::理念"]);
  assert.deepEqual([...tagOptions(cards)].sort(), ["企业", "理念"].sort());
});

test("sorting by due pushes new cards last", () => {
  const cards = [
    card({ id: "new", state: "new", due: "2026-10-22" }),
    card({ id: "late", due: "2026-10-30" }),
    card({ id: "soon", due: "2026-10-23" }),
  ];
  assert.deepEqual(sortCards(cards, "due", DAY).map((c) => c.id), ["soon", "late", "new"]);
});
