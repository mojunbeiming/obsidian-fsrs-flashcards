import test from "node:test";
import assert from "node:assert/strict";
import { ChatTranscript, contentText } from "../.build/dsh/acpEvents.js";

test("assistant chunks merge by message id", () => {
  const chat = new ChatTranscript();
  chat.apply({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "你" } });
  chat.apply({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "好" } });
  chat.apply({ sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "新消息" } });
  const items = chat.items;
  assert.equal(items.length, 2);
  assert.equal(items[0].kind, "assistant");
  assert.equal(items[0].text, "你好");
  assert.equal(items[1].text, "新消息");
});

test("thoughts are a separate channel from assistant text", () => {
  const chat = new ChatTranscript();
  chat.apply({ sessionUpdate: "agent_thought_chunk", messageId: "t1", content: { type: "text", text: "想一想" } });
  chat.apply({ sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "答案" } });
  assert.deepEqual(chat.items.map((item) => item.kind), ["thought", "assistant"]);
  assert.equal(chat.items[0].text, "想一想");
});

test("a tool call and its update merge by call id", () => {
  const chat = new ChatTranscript();
  chat.apply({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "read",
    kind: "read",
    status: "in_progress",
    rawInput: { file_path: "a.md" },
  });
  assert.equal(chat.items.length, 1);
  const tool = chat.items[0];
  assert.equal(tool.kind, "tool");
  assert.equal(tool.status, "in_progress");
  assert.deepEqual(tool.input, { file_path: "a.md" });

  chat.apply({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "读到了" } }],
  });
  assert.equal(chat.items.length, 1);
  assert.equal(chat.items[0].status, "completed");
  assert.equal(chat.items[0].output, "读到了");
  assert.ok(chat.items[0].endedAt);
});

test("a tool update before its call still creates one card", () => {
  const chat = new ChatTranscript();
  chat.apply({ sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed", content: "done" });
  assert.equal(chat.items.length, 1);
  assert.equal(chat.items[0].kind, "tool");
  assert.equal(chat.items[0].output, "done");
});

test("usage is kept and an unknown update is ignored", () => {
  const chat = new ChatTranscript();
  chat.apply({ sessionUpdate: "usage_update", used: 10, size: 100 });
  chat.apply({ sessionUpdate: "something_new", value: 1 });
  assert.deepEqual(chat.usage, { used: 10, size: 100 });
  assert.equal(chat.items.length, 0);
});

test("permission cards are added, answered and never duplicated", () => {
  const chat = new ChatTranscript();
  const id = chat.addPermission({ options: [{ optionId: "o1", name: "允许", kind: "allow_once" }] });
  assert.equal(chat.items.length, 1);
  assert.equal(chat.items[0].kind, "permission");
  assert.equal(chat.items[0].status, "pending");
  chat.answerPermission(id, "allowed");
  assert.equal(chat.items[0].status, "allowed");
  assert.equal(chat.items.length, 1);
});

test("contentText flattens a nested content block list", () => {
  assert.equal(contentText([{ type: "content", content: { type: "text", text: "a" } }, { type: "text", text: "b" }]), "ab");
  assert.equal(contentText("plain"), "plain");
  assert.equal(contentText(undefined), "");
});

test("reset clears items and usage", () => {
  const chat = new ChatTranscript();
  chat.addUser("hi");
  chat.apply({ sessionUpdate: "usage_update", used: 1, size: 10 });
  chat.reset();
  assert.equal(chat.items.length, 0);
  assert.equal(chat.usage, null);
});
