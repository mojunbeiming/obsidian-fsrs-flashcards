import test from "node:test";
import assert from "node:assert/strict";

import { memoryFs } from "./_memfs.mjs";
import {
  MAX_TASK_DRAFT_BATCHES,
  MAX_TASK_DRAFT_ITEMS,
  TaskDraftStore,
} from "../.build/taskDrafts.js";

function item(overrides = {}) {
  return {
    kind: "task",
    description: "任务",
    due: null,
    scheduled: null,
    start: null,
    priority: null,
    recurrence: null,
    target: null,
    tags: [],
    note: "",
    linkedDeckId: null,
    ...overrides,
  };
}

function storeOn(fs = memoryFs()) {
  const store = new TaskDraftStore(fs, "/plugin");
  store.load();
  return store;
}

test("a missing file means no batches", () => {
  const store = storeOn();
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.pending(), []);
  assert.equal(store.corruptBackup, null);
});

test("staging persists a pending batch and reloads it", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  const batch = store.stage({
    title: "  一周计划 ",
    instruction: " 把这段话变成任务 ",
    items: [item({ description: "一" }), item({ description: "二" })],
  });
  assert.ok(batch);
  assert.equal(batch.status, "pending");
  assert.equal(batch.title, "一周计划");
  assert.equal(batch.instruction, "把这段话变成任务");
  assert.match(batch.id, /^taskdraft-/);

  const again = storeOn(fs);
  assert.equal(again.list().length, 1);
  assert.equal(again.list()[0].items.length, 2);
  assert.equal(again.list()[0].items[0].description, "一");
  assert.equal(again.list()[0].status, "pending");
});

test("an empty batch is not staged", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  assert.equal(store.stage({ items: [] }), null);
  assert.deepEqual(store.list(), []);
  assert.equal(fs.files.has(store.path), false);
});

test("staging copies its input and bounds the item count", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  const input = Array.from({ length: MAX_TASK_DRAFT_ITEMS + 5 }, (_, index) =>
    item({ description: "任务 " + index }),
  );
  const batch = store.stage({ items: input });
  assert.ok(batch);
  assert.equal(batch.items.length, MAX_TASK_DRAFT_ITEMS);

  input[0].description = "被改过";
  assert.equal(batch.items[0].description, "任务 0");
});

test("the newest batch is first and the inbox is bounded", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  for (let index = 0; index < MAX_TASK_DRAFT_BATCHES + 3; index += 1) {
    store.stage({ title: String(index), items: [item({ description: String(index) })] });
  }
  assert.equal(store.list().length, MAX_TASK_DRAFT_BATCHES);
  assert.equal(store.list()[0].title, String(MAX_TASK_DRAFT_BATCHES + 2));
});

test("approving marks one batch and persists the status", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  const batch = store.stage({ items: [item()] });
  assert.ok(batch);

  assert.equal(store.approve("missing"), null);
  const approved = store.approve(batch.id);
  assert.ok(approved);
  assert.equal(approved.status, "approved");
  assert.equal(store.pending().length, 0);

  const again = storeOn(fs);
  assert.equal(again.list()[0].status, "approved");
  // Approving twice is idempotent, not an error.
  assert.equal(again.approve(batch.id).status, "approved");
});

test("removing a batch persists the deletion and reports a miss", () => {
  const fs = memoryFs();
  const store = storeOn(fs);
  const batch = store.stage({ items: [item()] });
  assert.ok(batch);

  assert.equal(store.remove(batch.id), true);
  assert.equal(store.remove(batch.id), false);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(storeOn(fs).list(), []);
});

test("a corrupt file is backed up and treated as empty", () => {
  const fs = memoryFs();
  fs.writeFile("/plugin/ai-task-drafts.json", "{not json");
  const store = storeOn(fs);
  assert.deepEqual(store.list(), []);
  assert.ok(store.corruptBackup);
  assert.ok([...fs.files.keys()].some((path) => path.includes("ai-task-drafts.json.corrupt-")));
});

test("loading keeps valid batches and drops ones the current rules cannot represent", () => {
  const fs = memoryFs();
  fs.writeFile(
    "/plugin/ai-task-drafts.json",
    JSON.stringify({
      version: 1,
      batches: [
        { id: "ok", createdAt: "2026-11-01T00:00:00Z", title: "好", instruction: "", status: "pending", items: [item()] },
        { id: "bad-status", status: "later", items: [item()] },
        { id: "bad-item", status: "pending", items: [{ kind: "checkpoint", description: "x" }] },
        { status: "pending", items: [item()] },
      ],
    }),
  );
  const store = storeOn(fs);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].id, "ok");
});

test("the file path joins the plugin directory exactly once", () => {
  assert.equal(new TaskDraftStore(memoryFs(), "/plugin").path, "/plugin/ai-task-drafts.json");
  assert.equal(new TaskDraftStore(memoryFs(), "/plugin/").path, "/plugin/ai-task-drafts.json");
  assert.equal(
    new TaskDraftStore(memoryFs(), "C:\\Vault\\plugins\\sfc-flashcards").path,
    "C:\\Vault\\plugins\\sfc-flashcards/ai-task-drafts.json",
  );
});
