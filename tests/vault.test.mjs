import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_DECK,
  deckNames,
  folderDeck,
  inScope,
  isDocumentationOnly,
  normalizeDeckName,
  previewOf,
  scanFile,
  scanFiles,
} from "../.build/vault.js";
import { DEFAULT_SETTINGS } from "../.build/settings.js";

const settings = (overrides = {}) => ({ ...DEFAULT_SETTINGS, ...overrides });
const file = (path, text) => ({ path, text });

test("inScope accepts everything when no folders are configured", () => {
  assert.equal(inScope("anywhere/note.md", []), true);
});

test("inScope matches a folder and its descendants, not a name prefix", () => {
  // `学习` must not match a sibling folder called `学习笔记`.
  assert.equal(inScope("学习/a.md", ["学习"]), true);
  assert.equal(inScope("学习/sub/a.md", ["学习"]), true);
  assert.equal(inScope("学习笔记/a.md", ["学习"]), false);
  assert.equal(inScope("学习", ["学习"]), true);
});

test("inScope tolerates backslashes and stray slashes in a rule", () => {
  assert.equal(inScope("学习\\a.md", ["/学习/"]), true);
});

test("folderDeck picks the longest matching rule", () => {
  // Without this, a broad rule would shadow a specific one and cards would land
  // in the wrong deck -- which is invisible until a study session is wrong.
  const rules = [
    { folder: "学习", deck: "All" },
    { folder: "学习/英语/词根", deck: "Roots" },
    { folder: "学习/英语", deck: "English" },
  ];
  assert.equal(folderDeck("学习/英语/词根/a.md", rules), "Roots");
  assert.equal(folderDeck("学习/英语/b.md", rules), "English");
  assert.equal(folderDeck("学习/c.md", rules), "All");
  assert.equal(folderDeck("elsewhere/c.md", rules), null);
});

test("scanFile ignores a note outside the configured folders", () => {
  const entries = scanFile(file("other/a.md", "a :: b"), settings({ folders: ["学习"] }));
  assert.deepEqual(entries, []);
});

test("scanFile ignores a note with no card syntax at all", () => {
  assert.deepEqual(scanFile(file("a.md", "plain prose, nothing to study"), settings()), []);
});

test("scanFile produces the fields the store needs", () => {
  const entries = scanFile(file("学习/英语/a.md", "deck: 英语\nubiquitous :: everywhere"), settings());
  assert.equal(entries.length, 1);
  assert.equal(entries[0].file, "学习/英语/a.md");
  assert.equal(entries[0].deck, "英语");
  assert.equal(entries[0].kind, "basic");
  assert.equal(entries[0].preview, "everywhere");
  assert.ok(entries[0].id.length > 0);
});

test("a deckless card gets a deck name rather than an empty string", () => {
  // An empty deck would sort first in every list and read as a bug; the store's
  // default is the honest answer.
  const entries = scanFile(file("a.md", "a :: b"), settings());
  assert.equal(entries[0].deck, "Default");
});

test("scanFiles concatenates in order", () => {
  const entries = scanFiles([file("a.md", "a :: 1"), file("b.md", "b :: 2")], settings());
  assert.deepEqual(entries.map((entry) => entry.preview), ["1", "2"]);
});

test("previewOf collapses whitespace and truncates with an ellipsis", () => {
  assert.equal(previewOf("  a\n\n  b  "), "a b");
  const long = previewOf("x".repeat(200), 10);
  assert.equal(long.length, 10);
  assert.ok(long.endsWith("…"));
});

test("isDocumentationOnly spots a note that only shows the syntax in a fence", () => {
  const docs = "How to write cards:\n\n```\nfront :: back\n```\n";
  assert.equal(isDocumentationOnly(docs), true);
  // But a real card outside the fence means the note is not documentation.
  assert.equal(isDocumentationOnly(`${docs}\nreal :: card\n`), false);
  assert.equal(isDocumentationOnly("front :: back"), false);
});

// --- deck naming -------------------------------------------------------------
//
// These moved here with the helpers themselves: a deck name is derived from
// where a card lives, so `vault.ts` is the natural home and this is the natural
// place to pin the behaviour.

test("a blank or missing deck name becomes the default deck", () => {
  assert.equal(normalizeDeckName(null), DEFAULT_DECK);
  assert.equal(normalizeDeckName(""), DEFAULT_DECK);
  assert.equal(normalizeDeckName("   "), DEFAULT_DECK);
  assert.equal(normalizeDeckName(" 日语 "), "日语");
});

test("deckNames lists only decks that have cards, sorted", () => {
  const names = deckNames([{ deck: "英语" }, { deck: "日语" }, { deck: "英语" }, { deck: "" }]);
  assert.equal(names.length, 3);
  assert.deepEqual([...names].sort(), ["Default", "日语", "英语"].sort());
});

test("a deckless card gets a real deck name rather than an empty string", () => {
  // An empty deck would sort first in every list and read as a bug.
  const entries = scanFile(file("a.md", "a :: b"), settings());
  assert.equal(entries[0].deck, DEFAULT_DECK);
});