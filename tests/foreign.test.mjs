import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCards, stripForeignIds } from "../.build/cards.js";
import { isQuestionLine, hasFlashcardTag, stripLabel, stripListMarkers } from "../.build/foreign.js";

const parse = (text, overrides = {}) => parseCards(text, { path: "notes/a.md", ...overrides });

// The formats below come from a real vault managed by Obsidian_to_Anki. Measured
// there: the metadata line alone produced 766 phantom cards out of 1,125 "found",
// while these four shapes hold ~7,000 of the real ones.

// --- the metadata line is not a card ----------------------------------------

test("a TARGET DECK line is metadata, not a card", () => {
  // Its deck path is `A::B::C`, so it contains the answer marker. Every file in
  // a managed vault starts with one, which is one phantom card per note.
  const text = "TARGET DECK: 考研政治::笔记::马原::第4章\n";
  assert.deepEqual(parse(text), []);
});

test("a TARGET DECK line does not stop the real cards after it", () => {
  const text = [
    "TARGET DECK: 考研英语::词根词缀",
    "",
    "字母I源于元音互换 #flashcard",
    "A为字母序列第一位",
    "<!--ID: 1760766203517-->",
  ].join("\n");
  const cards = parse(text);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "字母I源于元音互换");
  assert.equal(cards[0].back, "A为字母序列第一位");
});

// --- the anchor ---------------------------------------------------------------

test("an <!--ID: n--> line anchors the card above it", () => {
  // Preferred over a content hash because the other plugin keeps it fixed for the
  // card's whole life, so the schedule survives an edit.
  const text = "手工检索的优点是什么？::直观性强\n<!--ID: 1759713782121-->";
  const cards = parse(text);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].block, "ID-1759713782121");
  assert.match(cards[0].id, /ID-1759713782121/);
});

test("the anchor survives editing the card's text", () => {
  const before = parse("Q: 什么是X？::X是一种东西\n<!--ID: 111-->")[0];
  const after = parse("Q: 什么是X？::X是一种完全不同的东西\n<!--ID: 111-->")[0];
  assert.equal(before.id, after.id, "an edit must not create a new card");
});

test("an anchor line never becomes a card of its own", () => {
  const cards = parse("<!--ID: 1759713782121-->");
  assert.deepEqual(cards, []);
});

test("anchor markers are stripped from the text a reader sees", () => {
  const cards = parse("Q: 手工检索的优点是什么？::**直观性强**\n<!--ID: 5-->");
  assert.equal(cards[0].back, "**直观性强**");
  assert.ok(!cards[0].back.includes("<!--"));
  assert.ok(!cards[0].front.includes("<!--"));
  assert.equal(stripForeignIds("a <!--ID: 1--> b"), "a  b");
});

test("foreignIds: false turns the whole convention off", () => {
  // Escape hatch for a vault that legitimately has `TARGET DECK:` as content.
  const text = "TARGET DECK: a::b";
  assert.equal(parse(text, { foreignIds: false }).length, 1);
});

// --- Q: / A: -----------------------------------------------------------------

test("a Q:/A: pair becomes one card", () => {
  const cards = parse(["Q: 信息检索系统包括哪些子系统？", "A: 信息选择、信息索引、词表管理", "<!--ID: 1759712729567-->"].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "信息检索系统包括哪些子系统？");
  assert.equal(cards[0].back, "信息选择、信息索引、词表管理");
  assert.equal(cards[0].block, "ID-1759712729567");
});

test("a Q: with no A: is not a card", () => {
  // An unfinished note, not a card with an empty back.
  assert.deepEqual(parse("Q: 我还在写这个问题\n<!--ID: 1-->"), []);
});

test("isQuestionLine and stripLabel behave at the edges", () => {
  assert.equal(isQuestionLine("Q: x", true), true);
  assert.equal(isQuestionLine("Q:", true), false);
  assert.equal(isQuestionLine("  q: x", true), false, "the marker is uppercase");
  assert.equal(isQuestionLine("Q: x", false), false);
  assert.equal(stripLabel("Q: what is it"), "what is it");
  assert.equal(stripLabel("A:  an answer  "), "an answer");
});

// --- #flashcard --------------------------------------------------------------

test("a #flashcard tag takes the answer from the following line", () => {
  // The common shape, and the one the first implementation missed: it looked
  // only for a bullet list, so a plain answer line parsed to nothing.
  const cards = parse(["字母I源于元音互换 #flashcard", "A为字母序列第一位，代表“一”", "<!--ID: 1760766203517-->"].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "字母I源于元音互换");
  assert.equal(cards[0].back, "A为字母序列第一位，代表“一”");
});

test("a #flashcard tag followed by a bullet list keeps the list", () => {
  const cards = parse([
    "词表管理子系统的主要功能是什么？ #flashcard",
    "- **管理维护**系统中已有的词表",
    "- 与**索引等子系统**相连接",
    "<!--ID: 1760712729571-->",
  ].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "词表管理子系统的主要功能是什么？");
  assert.equal(cards[0].back, "**管理维护**系统中已有的词表\n与**索引等子系统**相连接");
});

test("the #flashcard tag itself is not left in the question", () => {
  const cards = parse("问什么 #flashcard\n答什么\n<!--ID: 1-->");
  assert.equal(cards[0].front, "问什么");
  assert.ok(!cards[0].front.includes("#flashcard"));
});

// --- heading-led ------------------------------------------------------------

test("a heading followed by a body and an anchor becomes a card", () => {
  // The dominant convention in a real vault (2,400+ occurrences).
  const cards = parse([
    "### 资本主义的本质目的是什么？",
    "**榨取工人所创造的剩余价值**。",
    "<!--ID: 1762359953553-->",
  ].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "资本主义的本质目的是什么？");
  assert.equal(cards[0].back, "**榨取工人所创造的剩余价值**。");
});

test("a heading-led card keeps a multi-line answer", () => {
  const cards = parse([
    "### 剩余价值理论围绕哪五个问题展开？",
    "1. **剩余价值生产的前提**",
    "2. **剩余价值的生产过程**",
    "<!--ID: 1-->",
  ].join("\n"));
  assert.equal(cards[0].back.split("\n").length, 2);
});

test("a heading with no anchor is an ordinary heading, not a card", () => {
  // The safety property: a vault full of headings produces nothing unless the
  // other plugin is managing them, because only it writes the anchors.
  const cards = parse(["# 标题", "", "## 另一个标题", "", "正文内容"].join("\n"));
  assert.deepEqual(cards, []);
});

test("a heading does not steal the next heading's anchor", () => {
  const cards = parse([
    "### 第一个问题",
    "答案一",
    "<!--ID: 1-->",
    "### 第二个问题",
    "答案二",
    "<!--ID: 2-->",
  ].join("\n"));
  assert.equal(cards.length, 2);
  assert.equal(cards[0].front, "第一个问题");
  assert.equal(cards[0].back, "答案一");
  assert.equal(cards[1].front, "第二个问题");
  assert.equal(cards[1].back, "答案二");
});

test("heading cards do not swallow the section that follows them", () => {
  const cards = parse([
    "### 问题一",
    "答案一",
    "<!--ID: 1-->",
    "",
    "这段散文不属于任何卡片，也不该出现在答案里。",
  ].join("\n"));
  assert.equal(cards.length, 1);
  assert.ok(!cards[0].back.includes("散文"));
});

// --- helpers ------------------------------------------------------------------

test("stripListMarkers removes list and quote markers only", () => {
  assert.equal(stripListMarkers("- item"), "item");
  assert.equal(stripListMarkers("* item"), "item");
  assert.equal(stripListMarkers("1. item"), "item");
  assert.equal(stripListMarkers("2) item"), "item");
  assert.equal(stripListMarkers("> quoted"), "quoted");
  assert.equal(stripListMarkers("plain"), "plain");
});

test("hasFlashcardTag needs a word boundary", () => {
  assert.equal(hasFlashcardTag("q #flashcard"), true);
  assert.equal(hasFlashcardTag("#flashcard"), true);
  assert.equal(hasFlashcardTag("#flashcards/日语"), false, "a different tag");
  assert.equal(hasFlashcardTag("no tag here"), false);
});