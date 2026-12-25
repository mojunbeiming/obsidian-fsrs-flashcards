import test from "node:test";
import assert from "node:assert/strict";

import {
  CONTEXT_SELECTION_LIMIT,
  contextHasMaterial,
  formatAgentContext,
  normalizeMentions,
  normalizeSelection,
} from "../.build/agentContext.js";

function context(overrides = {}) {
  return {
    version: 1,
    vault: "Vault",
    scope: "note",
    activeNote: "Notes/Atomic habits.md",
    selection: "",
    folder: "Notes",
    mentions: [],
    cli: "obsidian",
    ...overrides,
  };
}

test("normalizeSelection trims, normalizes newlines and bounds the block", () => {
  assert.equal(normalizeSelection("  a\r\nb\u0000  "), "a\nb");
  assert.equal(normalizeSelection(null), "");
  const long = "x".repeat(CONTEXT_SELECTION_LIMIT + 20);
  const bounded = normalizeSelection(long);
  assert.ok(bounded.length < long.length);
  assert.match(bounded, /选区已截断/);
});

test("normalizeMentions keeps only note/folder entries, dedupes and caps", () => {
  const mentions = normalizeMentions([
    { kind: "note", path: "A.md" },
    { kind: "note", path: "A.md" },
    { kind: "folder", path: "Folder" },
    { kind: "other", path: "X" },
    { kind: "note", path: "line\nbreak.md" },
    null,
    "nope",
  ]);
  assert.deepEqual(mentions, [
    { kind: "note", path: "A.md" },
    { kind: "folder", path: "Folder" },
    { kind: "note", path: "line break.md" },
  ]);
  assert.equal(normalizeMentions(Array.from({ length: 40 }, (_, index) => ({ kind: "note", path: "N" + index }))).length, 24);
});

test("formatAgentContext includes the note, folder, scope, mentions and selection", () => {
  const block = formatAgentContext(context({
    selection: "verbatim text",
    mentions: [{ kind: "folder", path: "Sources" }],
  }));
  assert.match(block, /^\[Vault context\]/);
  assert.match(block, /active note: Notes\/Atomic habits\.md/);
  assert.match(block, /folder: Notes/);
  assert.match(block, /scope: note/);
  assert.match(block, /mentioned:/);
  assert.match(block, /folder: Sources/);
  assert.match(block, /<<<\nverbatim text\n>>>/);
});

test("formatAgentContext omits empty optional sections", () => {
  const block = formatAgentContext(context({ activeNote: "", selection: "", folder: "", mentions: [] }));
  assert.doesNotMatch(block, /active note:/);
  assert.doesNotMatch(block, /selection:/);
  assert.doesNotMatch(block, /mentioned:/);
  assert.equal(contextHasMaterial(context()), true);
  assert.equal(contextHasMaterial(context({ activeNote: "", folder: "", mentions: [] })), false);
});

test("a none scope is a real material-free context, not an empty note", () => {
  const block = formatAgentContext(context({ scope: "none", activeNote: "", selection: "", folder: "", mentions: [] }));
  assert.match(block, /scope: none/);
  assert.doesNotMatch(block, /active note:/);
  assert.doesNotMatch(block, /folder:/);
  assert.equal(contextHasMaterial(context({ scope: "none", activeNote: "", selection: "", folder: "", mentions: [] })), false);
});
