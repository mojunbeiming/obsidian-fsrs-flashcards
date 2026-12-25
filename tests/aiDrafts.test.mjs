import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import { DraftStore, MAX_DRAFT_BATCHES } from "../.build/aiDrafts.js";
import { emptyDraft } from "../.build/studio.js";

function draft(text = "问题") {
  const value = emptyDraft("recall");
  value.promptInline = text;
  value.answer = "答案";
  return value;
}

test("a missing file means no batches", () => {
  const store = new DraftStore(memoryFs(), "/plugin");
  store.load();
  assert.deepEqual(store.list(), []);
});

test("staging persists a batch and reloads it", () => {
  const fs = memoryFs();
  const store = new DraftStore(fs, "/plugin");
  store.load();
  const batch = store.stage({
    deck: "A",
    tags: ["x"],
    sourcePaths: ["n.md"],
    instruction: "制卡",
    cards: [draft("一"), draft("二")],
  });
  assert.equal(batch.status, "pending");
  const again = new DraftStore(fs, "/plugin");
  again.load();
  assert.equal(again.list().length, 1);
  assert.equal(again.list()[0].cards.length, 2);
  assert.equal(again.list()[0].deck, "A");
});

test("status changes persist and discard keeps the batch", () => {
  const fs = memoryFs();
  const store = new DraftStore(fs, "/plugin");
  store.load();
  const batch = store.stage({ deck: "A", tags: [], sourcePaths: [], instruction: "", cards: [draft()] });
  store.setStatus(batch.id, "applied");
  store.remove(batch.id);
  const again = new DraftStore(fs, "/plugin");
  again.load();
  assert.equal(again.list().length, 0);
});

test("the newest batch is first and the list is bounded", () => {
  const fs = memoryFs();
  const store = new DraftStore(fs, "/plugin");
  store.load();
  for (let index = 0; index < MAX_DRAFT_BATCHES + 3; index += 1) {
    store.stage({ deck: "A", tags: [], sourcePaths: [], instruction: String(index), cards: [draft(String(index))] });
  }
  assert.equal(store.list().length, MAX_DRAFT_BATCHES);
  assert.equal(store.list()[0].instruction, String(MAX_DRAFT_BATCHES + 2));
});

test("a corrupt file is backed up, not treated as data", () => {
  const fs = memoryFs();
  fs.writeFile("/plugin/ai-drafts.json", "{not json");
  const store = new DraftStore(fs, "/plugin");
  store.load();
  assert.deepEqual(store.list(), []);
  assert.ok([...fs.files.keys()].some((path) => path.includes("ai-drafts.json.corrupt-")));
});
