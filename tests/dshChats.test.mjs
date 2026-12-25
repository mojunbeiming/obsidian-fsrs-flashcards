import test from "node:test";
import assert from "node:assert/strict";

import { DshChatStore, previewOf } from "../.build/dshChats.js";
import { memoryFs } from "./_memfs.mjs";

const DIR = "C:/Vault/.obsidian/plugins/sfc-flashcards";

function item(kind, text, id) {
  return { kind, id: id ?? kind + "-1", at: 1, text: text ?? "", ...(kind === "assistant" ? { messageId: "m" } : {}) };
}

test("creates, renames, switches and persists conversations", () => {
  const fs = memoryFs();
  const store = new DshChatStore(fs, DIR);
  store.load();
  const a = store.create({ sessionId: "s-a", model: "m1", reasoning: "max" });
  const b = store.create({ sessionId: "s-b" });
  assert.equal(store.conversations.length, 2);
  store.update(a.id, { title: "数学复习", items: [item("user", "今天复习数学")], usage: { used: 10, size: 100 } });
  store.activeId = b.id;
  store.sidebarCollapsed = true;
  store.sidebarTab = "memory";
  store.save();

  const again = new DshChatStore(fs, DIR);
  const report = again.load();
  assert.equal(report.corruptBackup, "");
  assert.equal(again.conversations.length, 2);
  assert.equal(again.activeId, b.id);
  assert.equal(again.sidebarCollapsed, true);
  assert.equal(again.sidebarTab, "memory");
  const found = again.conversations.find((entry) => entry.id === a.id);
  assert.equal(found.title, "数学复习");
  assert.deepEqual(found.usage, { used: 10, size: 100 });
  assert.equal(found.sessionId, "s-a");
  assert.equal(found.reasoning, "max");
});

test("title comes from the first user message and preview from the latest text", () => {
  const items = [item("user", "  帮我把这篇笔记做成闪卡  "), item("assistant", "好的，我先读笔记。")];
  assert.equal(DshChatStore.titleFrom(items), "帮我把这篇笔记做成闪卡");
  const conversation = { id: "x", sessionId: "", title: "t", createdAt: 1, updatedAt: 1, model: "", reasoning: "high", items, usage: null };
  assert.equal(previewOf(conversation), "好的，我先读笔记。");
});

test("removes the active conversation and falls back to another", () => {
  const fs = memoryFs();
  const store = new DshChatStore(fs, DIR);
  store.load();
  const a = store.create();
  const b = store.create();
  store.activeId = b.id;
  store.remove(b.id);
  assert.equal(store.conversations.length, 1);
  assert.equal(store.activeId, a.id);
});

test("search matches title and preview", () => {
  const store = new DshChatStore(memoryFs(), DIR);
  store.load();
  const a = store.create({ title: "英语单词" });
  store.update(a.id, { items: [item("assistant", "今天复习数学和英语")] });
  store.create({ title: "数学" });
  assert.equal(store.search("英语").length, 1);
  assert.equal(store.search("数学").length, 2);
  assert.equal(store.search("不存在的").length, 0);
});

test("trims the oldest conversations and caps stored items", () => {
  const store = new DshChatStore(memoryFs(), DIR);
  store.load();
  for (let index = 0; index < 35; index += 1) {
    const conversation = store.create({ title: "对话 " + String(index) });
    store.update(conversation.id, { items: Array.from({ length: 520 }, (_, n) => item("user", "x" + String(n), "i" + String(n))), updatedAt: 1000 + index });
  }
  store.save();
  assert.ok(store.conversations.length <= 30);
  for (const conversation of store.conversations) assert.ok(conversation.items.length <= 500);
});

test("a corrupt file is backed up and an empty store is returned", () => {
  const fs = memoryFs();
  const path = DIR + "/dsh-chats.json";
  fs.writeFile(path, "{not json");
  const store = new DshChatStore(fs, DIR);
  const report = store.load();
  assert.ok(report.corruptBackup);
  assert.equal(store.conversations.length, 0);
});