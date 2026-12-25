import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import { DomainStore } from "../.build/domainStore.js";

const DIR = "/vault/.obsidian/plugins/sfc-flashcards";
const DECKS = ["移动::企业::理念", "移动::企业::战略", "移动::常识::上"];

function make(files, decks = DECKS) {
  const fs = memoryFs();
  if (files) for (const [path, content] of Object.entries(files)) fs.writeFile(path, content);
  return { fs, store: new DomainStore(fs, DIR, () => decks) };
}

test("a missing file derives a domain from the existing decks", () => {
  const { store } = make();
  store.load();
  assert.equal(store.list().length, 1);
  assert.equal(store.active()?.id, "移动");
  assert.equal(store.active()?.nodes.length, 3);
});

test("no decks means no domain, and that is not an error", () => {
  const { store } = make(undefined, []);
  store.load();
  assert.equal(store.list().length, 0);
  assert.equal(store.active(), null);
});

test("a corrupt file is backed up and re-derived", () => {
  const { fs, store } = make({ [DIR + "/domains.json"]: "{ nope" });
  store.load();
  assert.ok(store.corruptBackup);
  assert.equal(store.list().length, 1);
  assert.equal(store.active()?.id, "移动");
});

test("saving a valid domain replaces and activates it", () => {
  const { fs, store } = make();
  store.load();
  const active = store.active();
  assert.ok(active);
  const renamed = { ...active, name: "重命名" };
  assert.deepEqual(store.save(renamed), []);
  assert.equal(store.active()?.name, "重命名");
  const reopened = new DomainStore(fs, DIR, () => DECKS);
  reopened.load();
  assert.equal(reopened.active()?.name, "重命名");
});

test("an invalid domain is refused and leaves the file untouched", () => {
  const { store } = make();
  store.load();
  const active = store.active();
  assert.ok(active);
  const broken = { ...active, nodes: [] };
  const problems = store.save(broken);
  assert.ok(problems.length > 0);
  assert.equal(store.active()?.nodes.length, 3);
});

test("adding a second domain switches to it; removing falls back", () => {
  const { store } = make();
  store.load();
  const added = store.add("公考", ["行测::言语::填空", "行测::判断::定义"]);
  assert.equal(store.active()?.id, added.id);
  assert.equal(store.list().length, 2);
  store.remove(added.id);
  assert.equal(store.active()?.id, "移动");
  assert.equal(store.list().length, 1);
});

test("ids stay unique across added domains", () => {
  const { store } = make();
  store.load();
  const second = store.add("移动", ["其他::组"]);
  assert.equal(second.id, "移动-2");
});

test("an existing empty file stays empty instead of re-deriving", () => {
  const { store } = make({ [DIR + "/domains.json"]: JSON.stringify({ version: 1, activeId: "", domains: [] }) });
  store.load();
  assert.equal(store.list().length, 0);
  assert.equal(store.active(), null);
});
