import test from "node:test";
import assert from "node:assert/strict";
import { rankDocuments, rankFacts, tokenize } from "../.build/memoryRecall.js";

const NOW = Date.parse("2026-06-01T00:00:00.000Z");
const ISO_OLD = "2020-01-01T00:00:00.000Z";
const ISO_NEW = "2026-05-31T00:00:00.000Z";

function fact(id, text, overrides = {}) {
  return {
    id,
    text,
    scope: "project",
    tags: [],
    source: "",
    importance: "normal",
    createdAt: ISO_NEW,
    updatedAt: ISO_NEW,
    ...overrides,
  };
}

function document(id, overrides = {}) {
  return {
    id,
    path: "notes/" + id + ".md",
    title: id,
    description: "",
    tags: [],
    createdAt: ISO_NEW,
    updatedAt: ISO_NEW,
    ...overrides,
  };
}

test("tokenize emits Chinese bigrams and lowercase Latin words in text order", () => {
  assert.deepEqual(tokenize("深度学习 deep learning"), [
    "深度",
    "度学",
    "学习",
    "deep",
    "learning",
  ]);
  assert.deepEqual(tokenize("AI 模型"), ["ai", "模型"]);
  assert.deepEqual(tokenize("猫"), ["猫"]);
  assert.deepEqual(tokenize(""), []);
  assert.deepEqual(tokenize("！！"), []);
});

test("Chinese facts rank by lexical overlap", () => {
  const facts = [
    fact("deep", "深度学习需要大量数据和算力"),
    fact("cook", "做饭需要掌握火候和调味"),
  ];
  const hits = rankFacts(facts, "深度学习");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, "fact");
  assert.equal(hits[0].id, "deep");
  assert.ok(hits[0].score > 0);
});

test("English facts rank by lexical overlap", () => {
  const facts = [
    fact("photo", "Photosynthesis converts light energy into chemical energy"),
    fact("mito", "Mitochondria produce ATP through respiration"),
  ];
  const hits = rankFacts(facts, "photosynthesis energy");
  assert.equal(hits[0].id, "photo");
  assert.equal(hits.length, 1);
});

test("an exact phrase beats the same words apart", () => {
  const facts = [
    fact("exact", "BM25 排序把词频与逆文档频率结合。"),
    fact("bag", "排序算法有很多，BM25 只是其中一种。"),
  ];
  const hits = rankFacts(facts, "BM25 排序");
  assert.equal(hits[0].id, "exact");
  assert.equal(hits[1].id, "bag");
  assert.ok(hits[0].score > hits[1].score);
});

test("empty or punctuation-only queries return no hits", () => {
  const facts = [fact("a", "机器学习")];
  assert.deepEqual(rankFacts(facts, ""), []);
  assert.deepEqual(rankFacts(facts, "   "), []);
  assert.deepEqual(rankFacts(facts, "，。！"), []);
  assert.deepEqual(rankDocuments([document("a", { content: "机器学习" })], ""), []);
});

test("irrelevant facts are filtered by the relevance floor", () => {
  const facts = [fact("cat", "猫咪喜欢晒太阳"), fact("ml", "机器学习模型训练")];
  assert.deepEqual(rankFacts(facts, "狗狗"), []);
});

test("limit caps the number of hits", () => {
  const facts = [
    fact("a", "机器学习基础"),
    fact("b", "机器学习进阶"),
    fact("c", "机器学习应用"),
  ];
  assert.equal(rankFacts(facts, "机器学习", 2).length, 2);
  assert.equal(rankFacts(facts, "机器学习", 0).length, 0);
});

test("importance breaks ties between otherwise identical facts", () => {
  const facts = [
    fact("critical", "深度学习需要数据", {
      importance: "critical",
      updatedAt: ISO_OLD,
      createdAt: ISO_OLD,
    }),
    fact("low", "深度学习需要数据", {
      importance: "low",
      updatedAt: ISO_NEW,
      createdAt: ISO_NEW,
    }),
  ];
  const hits = rankFacts(facts, "深度学习", 5, { now: NOW });
  assert.equal(hits[0].id, "critical");
});

test("recency breaks ties between otherwise identical facts", () => {
  const facts = [
    fact("old", "间隔重复很重要", { updatedAt: ISO_OLD, createdAt: ISO_OLD }),
    fact("new", "间隔重复很重要", { updatedAt: ISO_NEW, createdAt: ISO_NEW }),
  ];
  const hits = rankFacts(facts, "间隔重复", 5, { now: NOW });
  assert.equal(hits[0].id, "new");
});

test("documents rank by title, description, tags and content", () => {
  const documents = [
    document("deep", {
      title: "深度学习笔记",
      description: "反向传播",
      tags: ["AI"],
      content: "梯度下降与优化器",
    }),
    document("cook", {
      title: "烹饪笔记",
      description: "火候与调味",
      tags: ["生活"],
      content: "炖煮时间",
    }),
  ];
  const byContent = rankDocuments(documents, "梯度下降");
  assert.equal(byContent[0].source, "document");
  assert.equal(byContent[0].id, "deep");
  assert.equal(byContent.length, 1);

  const byTag = rankDocuments(documents, "AI");
  assert.equal(byTag[0].id, "deep");

  const byTitle = rankDocuments(documents, "烹饪");
  assert.equal(byTitle[0].id, "cook");
});

test("a single Han character query still matches through the substring boost", () => {
  const facts = [fact("cat", "猫咪喜欢晒太阳"), fact("dog", "狗狗喜欢散步")];
  const hits = rankFacts(facts, "猫");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, "cat");
});
