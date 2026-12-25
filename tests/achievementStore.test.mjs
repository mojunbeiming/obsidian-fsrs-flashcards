import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import { AchievementStore, MAX_CUSTOM_ACHIEVEMENTS } from "../.build/achievementStore.js";

const DIR = "/vault/.obsidian/plugins/sfc-flashcards";

function item(overrides = {}) {
  return {
    id: "custom:one", name: "one", description: "", icon: "award", tier: "bronze",
    category: "memory", metric: "consolidation", comparator: "gte", target: 10,
    enabled: true, createdAt: "2026-10-23", ...overrides,
  };
}

test("a missing file means no custom achievements", () => {
  const store = new AchievementStore(memoryFs(), DIR);
  store.load();
  assert.deepEqual(store.list(), []);
});

test("saving persists and replaces by id", () => {
  const fs = memoryFs();
  const store = new AchievementStore(fs, DIR);
  store.load();
  assert.deepEqual(store.save(item()), []);
  assert.deepEqual(store.save(item({ target: 20 })), []);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].target, 20);
  const reopened = new AchievementStore(fs, DIR);
  reopened.load();
  assert.equal(reopened.list()[0].target, 20);
});

test("invalid or too many definitions are refused", () => {
  const store = new AchievementStore(memoryFs(), DIR);
  store.load();
  assert.ok(store.save(item({ name: "" })).length > 0);
  assert.ok(store.save(item({ target: 0 })).length > 0);
  for (let index = 0; index < MAX_CUSTOM_ACHIEVEMENTS; index += 1) {
    assert.deepEqual(store.save(item({ id: "custom:" + index, name: "n" + index })), []);
  }
  assert.equal(store.save(item({ id: "custom:extra" })).length, 1);
});

test("a corrupt file is backed up and treated as empty", () => {
  const fs = memoryFs();
  fs.writeFile(DIR + "/achievements.json", "{ nope");
  const store = new AchievementStore(fs, DIR);
  store.load();
  assert.ok(store.corruptBackup);
  assert.deepEqual(store.list(), []);
});

test("remove persists", () => {
  const fs = memoryFs();
  const store = new AchievementStore(fs, DIR);
  store.load();
  store.save(item());
  assert.equal(store.remove("custom:one"), true);
  assert.equal(store.remove("custom:one"), false);
  const reopened = new AchievementStore(fs, DIR);
  reopened.load();
  assert.equal(reopened.list().length, 0);
});
