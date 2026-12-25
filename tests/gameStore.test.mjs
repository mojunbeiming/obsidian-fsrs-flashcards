import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import { GameStore, emptyProfile } from "../.build/gameStore.js";

const DIR = "/vault/.obsidian/plugins/sfc-flashcards";

function make(files) {
  const fs = memoryFs();
  if (files) for (const [path, content] of Object.entries(files)) fs.writeFile(path, content);
  return { fs, store: new GameStore(fs, DIR) };
}

test("an empty profile has nothing unlocked and no expeditions", () => {
  const { store } = make();
  store.load();
  assert.deepEqual(store.profile, emptyProfile());
});

test("an unlock is persisted and cannot be re-stamped", () => {
  const { fs, store } = make();
  store.load();
  assert.equal(store.unlock("first-solid", "2026-10-22T12:00:00.000Z"), true);
  assert.equal(store.unlock("first-solid", "2026-10-23T12:00:00.000Z"), false);
  const reopened = new GameStore(fs, DIR);
  reopened.load();
  assert.equal(reopened.profile.unlocked["first-solid"], "2026-10-22T12:00:00.000Z");
});

test("an expedition record round-trips and is keyed by day", () => {
  const { fs, store } = make();
  store.load();
  store.recordExpedition({
    day: "2026-10-22",
    deck: "移动::企业::理念",
    target: 12,
    challengeRetention: 0.85,
    reviews: 12,
    accuracy: 0.916,
    deltaS: 4.2,
    nodesImproved: 1,
    met: true,
  });
  const reopened = new GameStore(fs, DIR);
  reopened.load();
  const record = reopened.expeditionFor("2026-10-22");
  assert.equal(record.deck, "移动::企业::理念");
  assert.equal(record.met, true);
  assert.ok(Math.abs(record.deltaS - 4.2) < 1e-9);
  assert.equal(reopened.expeditionFor("2026-10-23"), null);
});

test("a corrupt game.json is backed up, not fatal", () => {
  const { fs, store } = make({ [DIR + "/game.json"]: "{ not json" });
  store.load();
  assert.ok(store.corruptBackup, "the backup path should be reported");
  assert.deepEqual(store.profile, emptyProfile());
  assert.ok([...fs.files.keys()].some((path) => path.includes(".corrupt-")));
});

test("reset empties the profile while leaving the file readable", () => {
  const { fs, store } = make();
  store.load();
  store.unlock("precise-day", "2026-10-22T12:00:00.000Z");
  store.reset();
  const reopened = new GameStore(fs, DIR);
  reopened.load();
  assert.deepEqual(reopened.profile.unlocked, {});
  assert.deepEqual(reopened.profile.expeditions, {});
});
