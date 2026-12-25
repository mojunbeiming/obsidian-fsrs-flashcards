import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import {
  DEFAULT_MEMORY_LIMITS,
  MemoryStore,
  findDuplicate,
  normalizeMemoryText,
} from "../.build/memoryStore.js";
import {
  MEMORY_PROMPT_HEADER,
  MEMORY_PROMPT_NOTICE,
  formatMemoryBlock,
} from "../.build/memoryPrompt.js";

const FIXED_NOW = Date.parse("2026-06-01T00:00:00.000Z");
const fixedNow = () => FIXED_NOW;

function makeStore(fs = memoryFs(), options = {}) {
  const store = new MemoryStore(fs, "/plugin/memory", { now: fixedNow, ...options });
  store.load();
  return store;
}

test("runtime memory, facts, documents and candidates survive a reload", () => {
  const fs = memoryFs();
  const store = makeStore(fs);
  assert.equal(store.setRuntime("user", "偏好：中文").ok, true);
  assert.equal(store.setRuntime("memory", "项目：闪卡").ok, true);
  const fact = store.addFact({
    text: "用户喜欢中文界面",
    scope: "user",
    tags: ["偏好"],
    source: "chat",
    importance: "critical",
  });
  assert.equal(fact.ok, true);
  const document = store.addDocument({
    path: "notes/学习.md",
    title: "学习笔记",
    description: "关于间隔重复",
    tags: ["笔记"],
  });
  assert.equal(document.ok, true);
  const candidate = store.stageCandidate({ text: "每周复习一次", scope: "fact" });
  assert.equal(candidate.ok, true);

  const again = makeStore(fs);
  assert.deepEqual(again.runtime(), { user: "偏好：中文", memory: "项目：闪卡" });
  assert.equal(again.listFacts().length, 1);
  assert.equal(again.listFacts()[0].text, "用户喜欢中文界面");
  assert.equal(again.listFacts()[0].importance, "critical");
  assert.equal(again.snapshot().documents.length, 1);
  assert.equal(again.snapshot().documents[0].title, "学习笔记");
  assert.equal(again.snapshot().candidates.length, 1);
  assert.equal(again.snapshot().candidates[0].status, "pending");
});

test("runtime files are plain Markdown on disk", () => {
  const fs = memoryFs();
  const store = makeStore(fs);
  store.setRuntime("user", "第一行\n第二行");
  assert.equal(fs.readFile("/plugin/memory/USER.md"), "第一行\n第二行");
  store.setRuntime("memory", "# 项目\n- 记忆");
  assert.equal(fs.readFile("/plugin/memory/MEMORY.md"), "# 项目\n- 记忆");
});

test("a corrupt JSON snapshot is backed up and loads as empty", () => {
  const fs = memoryFs();
  fs.writeFile("/plugin/memory/facts.json", "{ this is not json");
  fs.writeFile("/plugin/memory/documents.json", "[]]");
  const store = makeStore(fs);
  assert.deepEqual(store.listFacts(), []);
  assert.deepEqual(store.snapshot().documents, []);
  assert.ok(store.corruptBackup);
  assert.ok(store.corruptBackup.includes("facts.json.corrupt-"));
  assert.equal(store.corruptBackups.length, 2);
  assert.ok([...fs.files.keys()].some((path) => path.includes("facts.json.corrupt-")));
  assert.ok([...fs.files.keys()].some((path) => path.includes("documents.json.corrupt-")));
});

test("runtime limits reject an oversized write and keep the old value", () => {
  const fs = memoryFs();
  const store = makeStore(fs, { limits: { userChars: 5, memoryChars: 6 } });
  const tooLong = store.setRuntime("user", "123456");
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, "limit");
  assert.equal(store.runtime().user, "");
  assert.equal(store.setRuntime("user", "12345").ok, true);
  assert.equal(store.setRuntime("user", "1234567").code, "limit");
  assert.equal(store.runtime().user, "12345");
  assert.equal(store.setRuntime("memory", "1234567").code, "limit");
  assert.equal(store.runtime().memory, "");
  assert.equal(DEFAULT_MEMORY_LIMITS.userChars, 4000);
  assert.equal(DEFAULT_MEMORY_LIMITS.memoryChars, 8000);
  const defaults = makeStore();
  assert.equal(defaults.setRuntime("user", "x".repeat(4001)).code, "limit");
  assert.equal(defaults.setRuntime("memory", "x".repeat(8001)).code, "limit");
});

test("setting the same runtime text is a no-op and records no revision", () => {
  const fs = memoryFs();
  const store = makeStore(fs, { historyLimit: 2 });
  const first = store.setRuntime("user", "a");
  assert.equal(first.ok, true);
  assert.equal(first.changed, true);
  assert.ok(first.revision);
  const same = store.setRuntime("user", "a");
  assert.equal(same.ok, true);
  assert.equal(same.changed, false);
  assert.equal(same.revision, null);
  store.setRuntime("user", "b");
  store.setRuntime("user", "c");
  assert.equal(store.history().length, 2);
  assert.equal(store.history()[0].user, "c");
  assert.equal(store.history()[1].user, "b");
  const reloaded = makeStore(fs, { historyLimit: 2 });
  assert.equal(reloaded.history().length, 2);
  assert.equal(reloaded.history()[0].user, "c");
});

test("fact CRUD and archive respect capacity without deleting data", () => {
  const fs = memoryFs();
  const store = makeStore(fs, { limits: { maxFacts: 2 } });
  const first = store.addFact({ text: "机器学习需要数据", scope: "project" });
  assert.equal(first.ok, true);
  const second = store.addFact({
    text: "间隔重复有助于长期记忆",
    scope: "project",
    importance: "critical",
  });
  assert.equal(second.ok, true);
  const third = store.addFact({ text: "第三条事实", scope: "project" });
  assert.equal(third.ok, false);
  assert.equal(third.code, "limit");
  assert.equal(store.listFacts().length, 2);

  assert.equal(store.archiveFact(first.fact.id), true);
  assert.equal(store.listFacts().length, 1);
  assert.equal(store.listArchivedFacts().length, 1);
  assert.equal(store.listArchivedFacts()[0].text, "机器学习需要数据");

  const fourth = store.addFact({ text: "第三条事实", scope: "project" });
  assert.equal(fourth.ok, true);
  assert.equal(store.listFacts().length, 2);

  const updated = store.updateFact(second.fact.id, {
    text: "间隔重复与主动回忆",
    importance: "low",
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.fact.importance, "low");
  assert.equal(updated.fact.createdAt, second.fact.createdAt);
  assert.equal(store.listFacts("主动回忆").length, 1);
  assert.equal(store.listFacts("主动回忆")[0].id, second.fact.id);
  assert.equal(store.listFacts("数据").length, 0);

  assert.equal(store.removeFact(fourth.fact.id), true);
  assert.equal(store.listFacts().length, 1);

  const reloaded = makeStore(fs, { limits: { maxFacts: 2 } });
  assert.equal(reloaded.listArchivedFacts().length, 1);
  assert.equal(reloaded.listFacts().length, 1);
  assert.equal(reloaded.listFacts()[0].text, "间隔重复与主动回忆");
});

test("listFacts filters by text and tags", () => {
  const store = makeStore();
  store.addFact({ text: "深度学习需要数据", tags: ["AI"], scope: "project" });
  store.addFact({ text: "做饭需要火候", tags: ["生活"], scope: "project" });
  assert.equal(store.listFacts("数据").length, 1);
  assert.equal(store.listFacts("AI").length, 1);
  assert.equal(store.listFacts("生活").length, 1);
  assert.equal(store.listFacts("不存在").length, 0);
  assert.equal(store.listFacts().length, 2);
});

test("documents are unique by normalised path and can be removed", () => {
  const fs = memoryFs();
  const store = makeStore(fs);
  const document = store.addDocument({ path: "notes/学习.md" });
  assert.equal(document.ok, true);
  assert.equal(document.document.title, "学习");
  const duplicate = store.addDocument({ path: "notes/学习.md" });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "duplicate");
  assert.equal(duplicate.duplicate.kind, "exact");
  const second = store.addDocument({ path: "notes\\other.md", title: "其他" });
  assert.equal(second.ok, true);
  assert.equal(store.snapshot().documents.length, 2);
  assert.equal(store.removeDocument(document.document.id), true);
  assert.equal(store.snapshot().documents.length, 1);
  assert.equal(store.removeDocument("missing"), false);
  const reloaded = makeStore(fs);
  assert.equal(reloaded.snapshot().documents.length, 1);
});

test("candidate approval writes a fact and returns a receipt", () => {
  const fs = memoryFs();
  const store = makeStore(fs);
  const staged = store.stageCandidate({
    text: "事实候选内容",
    scope: "fact",
    tags: ["候选"],
    source: "chat",
  });
  assert.equal(staged.ok, true);
  const approved = store.approveCandidate(staged.candidate.id);
  assert.equal(approved.ok, true);
  assert.equal(approved.receipt.candidateId, staged.candidate.id);
  assert.equal(approved.receipt.target, "fact");
  assert.equal(approved.receipt.appended, false);
  assert.equal(approved.receipt.factId, approved.fact.id);
  assert.equal(approved.candidate.status, "saved");
  assert.ok(store.listFacts().some((fact) => fact.text === "事实候选内容"));

  const again = store.approveCandidate(staged.candidate.id);
  assert.equal(again.ok, false);
  assert.equal(again.code, "state");

  const reloaded = makeStore(fs);
  assert.equal(reloaded.snapshot().candidates[0].status, "saved");
  assert.equal(reloaded.listFacts().length, 1);
});

test("candidate approval appends to runtime memory and reports counts", () => {
  const fs = memoryFs();
  const store = makeStore(fs);
  const userCandidate = store.stageCandidate({ text: "偏好：中文", scope: "user" });
  const userApproval = store.approveCandidate(userCandidate.candidate.id);
  assert.equal(userApproval.ok, true);
  assert.equal(userApproval.receipt.target, "user");
  assert.equal(userApproval.receipt.appended, true);
  assert.equal(userApproval.receipt.factId, null);
  assert.equal(userApproval.receipt.charsBefore, 0);
  assert.equal(userApproval.receipt.charsAfter, "- 偏好：中文".length);
  assert.equal(store.runtime().user, "- 偏好：中文");

  const projectCandidate = store.stageCandidate({ text: "项目：闪卡", scope: "project" });
  const projectApproval = store.approveCandidate(projectCandidate.candidate.id);
  assert.equal(projectApproval.ok, true);
  assert.equal(projectApproval.receipt.target, "memory");
  assert.equal(projectApproval.receipt.appended, true);
  assert.equal(store.runtime().memory, "- 项目：闪卡");
});

test("candidates can be discarded exactly once", () => {
  const store = makeStore();
  const staged = store.stageCandidate({ text: "待处理候选", scope: "fact" });
  assert.equal(staged.ok, true);
  assert.equal(store.discardCandidate(staged.candidate.id), true);
  assert.equal(store.discardCandidate(staged.candidate.id), false);
  const candidate = store.snapshot().candidates.find((entry) => entry.id === staged.candidate.id);
  assert.equal(candidate.status, "discarded");
});

test("secrets are rejected by every write path", () => {
  const store = makeStore();
  const openaiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
  const add = store.addFact({ text: "key is " + openaiKey });
  assert.equal(add.ok, false);
  assert.equal(add.code, "secret");
  assert.ok(add.findings.length > 0);

  const stage = store.stageCandidate({ text: "token: abcdefghijkl" });
  assert.equal(stage.code, "secret");

  const runtime = store.setRuntime("user", "password: hunter2pass");
  assert.equal(runtime.code, "secret");
  assert.equal(store.runtime().user, "");

  const safe = store.addFact({ text: "普通安全内容" });
  assert.equal(safe.ok, true);
  const update = store.updateFact(safe.fact.id, { text: "api_key=" + openaiKey });
  assert.equal(update.code, "secret");
  assert.equal(store.listFacts()[0].text, "普通安全内容");
});

test("exact and near duplicates are reported, never merged silently", () => {
  const store = makeStore();
  const original = store.addFact({
    text: "Use spaced repetition for long term memory retention daily",
    scope: "fact",
  });
  assert.equal(original.ok, true);
  const exact = store.addFact({
    text: "  use   SPACED repetition for long term memory retention daily  ",
    scope: "fact",
  });
  assert.equal(exact.ok, false);
  assert.equal(exact.code, "duplicate");
  assert.equal(exact.duplicate.kind, "exact");

  const nearText = "Use spaced repetition for long term memory retention weekly";
  const near = store.addFact({ text: nearText, scope: "fact" });
  assert.equal(near.ok, false);
  assert.equal(near.duplicate.kind, "near");
  assert.ok(near.duplicate.similarity >= 0.8);

  const forced = store.addFact({ text: nearText, scope: "fact", allowDuplicate: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.duplicate.kind, "near");
  assert.equal(store.listFacts().length, 2);

  const otherScope = store.addFact({
    text: "Use spaced repetition for long term memory retention daily",
    scope: "project",
  });
  assert.equal(otherScope.ok, true);
  assert.equal(store.listFacts().length, 3);
});

test("findDuplicate is exported for callers that decide on their own", () => {
  const duplicate = findDuplicate("Hello World", [
    { id: "a", text: "hello   world" },
    { id: "b", text: "something unrelated" },
  ]);
  assert.deepEqual(duplicate, { id: "a", kind: "exact", similarity: 1 });
  assert.equal(findDuplicate("", []), null);
  assert.equal(normalizeMemoryText("  a\r\nb  "), "a\nb");
});

test("candidate staging refuses duplicates in facts and pending candidates", () => {
  const store = makeStore();
  store.addFact({ text: "已有的事实", scope: "fact" });
  const againstFact = store.stageCandidate({ text: "已有的事实", scope: "fact" });
  assert.equal(againstFact.ok, false);
  assert.equal(againstFact.duplicate.kind, "exact");

  const first = store.stageCandidate({ text: "新的候选", scope: "fact" });
  assert.equal(first.ok, true);
  const againstCandidate = store.stageCandidate({ text: "新的候选", scope: "fact" });
  assert.equal(againstCandidate.ok, false);
  assert.equal(againstCandidate.duplicate.id, first.candidate.id);
});

test("capacity reports characters, bytes and collection counts", () => {
  const store = makeStore();
  store.setRuntime("user", "你好");
  store.setRuntime("memory", "abc");
  store.addFact({ text: "事实", scope: "project" });
  store.addDocument({ path: "notes/a.md" });
  store.stageCandidate({ text: "候选", scope: "fact" });
  const capacity = store.capacity();
  assert.equal(capacity.user.chars, 2);
  assert.equal(capacity.user.bytes, 6);
  assert.equal(capacity.user.limit, 4000);
  assert.equal(capacity.memory.chars, 3);
  assert.equal(capacity.memory.bytes, 3);
  assert.ok(capacity.memory.ratio > 0);
  assert.equal(capacity.facts.count, 1);
  assert.equal(capacity.documents.count, 1);
  assert.equal(capacity.candidates.count, 1);
  assert.ok(capacity.totalBytes > 0);
  assert.deepEqual(store.snapshot().capacity, capacity);
});

test("formatMemoryBlock returns an empty string when there is nothing to show", () => {
  assert.equal(formatMemoryBlock(), "");
  assert.equal(formatMemoryBlock({ user: "   ", memory: "\n", facts: [], documents: [] }), "");
});

test("formatMemoryBlock carries the header, the data-not-instruction notice and provenance", () => {
  const fact = {
    id: "f1",
    text: "用户喜欢中文",
    scope: "user",
    tags: ["偏好"],
    source: "chat",
    importance: "critical",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const document = {
    id: "d1",
    path: "notes/学习.md",
    title: "学习笔记",
    description: "间隔重复",
    tags: ["笔记"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const block = formatMemoryBlock({
    user: "中文优先",
    memory: "项目：闪卡",
    facts: [fact],
    documents: [document],
  });
  assert.ok(block.startsWith(MEMORY_PROMPT_HEADER));
  assert.ok(block.includes(MEMORY_PROMPT_NOTICE));
  assert.ok(block.includes("USER.md"));
  assert.ok(block.includes("MEMORY.md"));
  assert.ok(block.includes("facts.json"));
  assert.ok(block.includes("documents.json"));
  assert.ok(block.includes("[fact:f1]"));
  assert.ok(block.includes("来源：chat"));
  assert.ok(block.includes("notes/学习.md"));
  assert.ok(block.includes("学习笔记"));
});

test("formatMemoryBlock omits sections that have no content", () => {
  const block = formatMemoryBlock({ user: "中文优先" });
  assert.ok(block.includes("USER.md"));
  assert.equal(block.includes("MEMORY.md"), false);
  assert.equal(block.includes("facts.json"), false);
  assert.equal(block.includes("documents.json"), false);
});

test("formatMemoryBlock truncates runtime sections and honours the total budget", () => {
  const block = formatMemoryBlock({
    user: "a".repeat(100),
    memory: "b".repeat(100),
    maxUserChars: 20,
    maxMemoryChars: 30,
  });
  assert.ok(block.includes("已截断"));
  const userLine = block.split("\n").find((line) => line.startsWith("aaaa"));
  const memoryLine = block.split("\n").find((line) => line.startsWith("bbbb"));
  assert.ok(userLine.length <= 20);
  assert.ok(memoryLine.length <= 30);

  const capped = formatMemoryBlock({ user: "x".repeat(500), maxChars: 60 });
  assert.ok(capped.length <= 60);
  assert.ok(capped.includes("已截断"));
});

test("formatMemoryBlock caps the number of facts and documents", () => {
  const facts = Array.from({ length: 5 }, (_, index) => ({
    id: "f" + index,
    text: "事实 " + index,
    scope: "project",
    tags: [],
    source: "",
    importance: "normal",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const documents = Array.from({ length: 3 }, (_, index) => ({
    id: "d" + index,
    path: "notes/" + index + ".md",
    title: "文档 " + index,
    description: "",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const block = formatMemoryBlock({ facts, documents, maxFacts: 2, maxDocuments: 1 });
  assert.equal((block.match(/\[fact:/g) ?? []).length, 2);
  assert.equal((block.match(/\[document:/g) ?? []).length, 1);
  assert.ok(block.includes("[fact:f0]"));
  assert.equal(block.includes("[fact:f2]"), false);
});

test("discarded candidates do not consume pending capacity", () => {
  const store = makeStore(memoryFs(), { limits: { maxCandidates: 1 } });
  const first = store.stageCandidate({ text: "第一条候选", scope: "fact" });
  assert.equal(first.ok, true);
  const blocked = store.stageCandidate({ text: "第二条候选", scope: "fact" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "limit");
  assert.equal(store.discardCandidate(first.candidate.id), true);
  const second = store.stageCandidate({ text: "第二条候选", scope: "fact" });
  assert.equal(second.ok, true);
});

test("listDocuments and listCandidates return filtered copies", () => {
  const store = makeStore();
  store.addDocument({ path: "notes/a.md" });
  const first = store.stageCandidate({ text: "候选甲", scope: "fact" });
  const second = store.stageCandidate({ text: "候选乙", scope: "fact" });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(store.discardCandidate(second.candidate.id), true);

  assert.equal(store.listDocuments().length, 1);
  assert.equal(store.listCandidates().length, 2);
  assert.equal(store.listCandidates("pending").length, 1);
  assert.equal(store.listCandidates("discarded").length, 1);
  assert.equal(store.listCandidates("saved").length, 0);

  const copiedDocument = store.listDocuments()[0];
  copiedDocument.title = "被外部修改";
  assert.equal(store.snapshot().documents[0].title, "a");
  const copiedCandidate = store.listCandidates("pending")[0];
  copiedCandidate.status = "saved";
  assert.equal(store.listCandidates("pending").length, 1);
});
