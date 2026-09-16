/**
 * Marker insertion and re-anchoring.
 *
 * The marker is the one thing this plugin writes into the user notes, so the
 * tests are written around what could go wrong with a write rather than around
 * the happy path: an extra blank line, a trailing space moved out of place, a
 * caret dropped inside a code fence, a second marker for a passage that already
 * had one.
 *
 * The re-anchoring cases are the other half. A marker can be renamed by hand, and
 * the difference between recovered and silently-attached-to-the-wrong-passage is
 * a uniqueness check, so every ambiguous case is pinned here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BLOCK_TOKEN_RE,
  DEFAULT_MARKER_PREFIX,
  blockIdSet,
  blockTextAt,
  contentHash,
  fencedLines,
  findBlockTokens,
  firstLine,
  freshMarkerId,
  insertMarker,
  isValidMarkerId,
  locateBlock,
  makeLink,
  resolveLinks,
} from "../.build/marker.js";

const fixed = (value) => () => value;
const insert = (text, toLine, extra = {}) =>
  insertMarker({ text, toLine, prefix: "sfc-", random: fixed(0.5), ...extra });

// -- finding tokens ---------------------------------------------------------

test("a block id is found wherever it sits", () => {
  const refs = findBlockTokens("甲 ^sfc-7f2a\n乙 ^other");
  assert.deepEqual(refs.map((ref) => ref.id), ["sfc-7f2a", "other"]);
  assert.deepEqual(refs.map((ref) => ref.line), [0, 1]);
  assert.equal(refs[0].trailing, true);
});

test("a caret in the middle of a line is found but not trailing", () => {
  const [ref] = findBlockTokens("text ^id more text");
  assert.equal(ref.id, "id");
  assert.equal(ref.trailing, false);
});

test("a CJK block id is found", () => {
  assert.deepEqual(findBlockTokens("甲 ^卡-英语-01").map((ref) => ref.id), ["卡-英语-01"]);
  assert.equal(isValidMarkerId("卡-英语-01"), true);
});

test("a digit-first caret is not a block id", () => {
  // ^2 is a footnote or a stray caret; treating it as an id would silently make
  // a card link out of unrelated text.
  assert.deepEqual(findBlockTokens("见注释 ^2 与 ^3"), []);
  assert.equal(isValidMarkerId("2abc"), false);
});

test("a caret inside a word is not an id, and one with spaces is cut short", () => {
  assert.deepEqual(findBlockTokens("x^y"), []);
  assert.deepEqual(findBlockTokens("^ab cd").map((ref) => ref.id), ["ab"]);
});

test("several ids on one line are all reported", () => {
  assert.deepEqual(findBlockTokens("^a ^b").map((ref) => ref.id), ["a", "b"]);
  // The global regex must not carry state between calls.
  assert.deepEqual(findBlockTokens("^a").map((ref) => ref.id), ["a"]);
  assert.equal(BLOCK_TOKEN_RE.lastIndex >= 0, true);
  assert.deepEqual(findBlockTokens("^a").map((ref) => ref.id), ["a"]);
});

test("the id set is a cheap membership test", () => {
  const set = blockIdSet("甲 ^sfc-1\n乙 ^sfc-2");
  assert.equal(set.has("sfc-1"), true);
  assert.equal(set.has("sfc-3"), false);
});

// -- fences -----------------------------------------------------------------

test("fenced lines are known, including the fence lines themselves", () => {
  const text = ["before", "```", "^not-an-id", "```", "after"].join("\n");
  const fenced = fencedLines(text);
  assert.equal(fenced.has(0), false);
  assert.equal(fenced.has(1), true);
  assert.equal(fenced.has(2), true);
  assert.equal(fenced.has(3), true);
  assert.equal(fenced.has(4), false);
});

test("a tilde fence works too, and an unclosed fence swallows the rest", () => {
  assert.equal(fencedLines("~~~\nx\n~~~\ny").has(3), false);
  assert.equal(fencedLines("```\nx\ny").has(2), true);
});

// -- insertion --------------------------------------------------------------

test("a marker is appended to the end of the selected line", () => {
  const result = insert("甲", 0);
  assert.equal(result.ok, true);
  assert.equal(result.reused, false);
  assert.equal(result.text, `甲 ^${result.blockId}`);
  assert.ok(result.blockId.startsWith("sfc-"));
});

test("trailing whitespace is moved after the marker, not left before it", () => {
  const result = insert("甲   ", 0);
  assert.equal(result.text, `甲 ^${result.blockId}`);
});

test("CRLF line endings survive", () => {
  const result = insert("甲\r\n乙", 1);
  assert.equal(result.text, `甲\r\n乙 ^${result.blockId}`);
  assert.equal(result.text.split("\r\n").length, 2);
});

test("a marker on the selected line is reused rather than duplicated", () => {
  const result = insert("甲 ^sfc-7f2a", 0);
  assert.equal(result.ok, true);
  assert.equal(result.reused, true);
  assert.equal(result.blockId, "sfc-7f2a");
  assert.equal(result.text, "甲 ^sfc-7f2a");
});

test("a marker anywhere in the selection is reused", () => {
  // The passage already has a handle; a second one would split its cards.
  const result = insert("首 ^sfc-7f2a\n尾", 1, { fromLine: 0 });
  assert.equal(result.reused, true);
  assert.equal(result.blockId, "sfc-7f2a");
  assert.equal(result.text, "首 ^sfc-7f2a\n尾");
});

test("insertion into a fence is refused with a reason", () => {
  const result = insert("```\ncode\n```", 1);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "fenced");
});

test("an inline marker is not duplicated either", () => {
  const result = insert("甲 ^id 乙", 0);
  assert.equal(result.reused, true);
  assert.equal(result.blockId, "id");
});

test("empty text is refused", () => {
  assert.equal(insert("", 0).reason, "empty");
});

test("a line past the end is clamped rather than refused", () => {
  // A selection ending one line past the end is a common off-by-one from the
  // editor, not a user error worth a dialog.
  const result = insert("甲\n乙", 5);
  assert.equal(result.ok, true);
  assert.ok(result.text.startsWith("甲\n乙 ^"));
});

test("the generator is injectable, so ids are reproducible in tests", () => {
  assert.equal(freshMarkerId("sfc-", fixed(0.5)), freshMarkerId("sfc-", fixed(0.5)));
  assert.equal(freshMarkerId("sfc-", fixed(0.5)).length, DEFAULT_MARKER_PREFIX.length + 4);
});

test("a custom prefix is honoured", () => {
  const result = insertMarker({ text: "甲", toLine: 0, prefix: "卡-", random: fixed(0.25) });
  assert.ok(result.blockId.startsWith("卡-"));
});

// -- block text -------------------------------------------------------------

test("a block is the paragraph its id sits on", () => {
  const text = ["# 标题", "", "第一行", "第二行 ^sfc-1", "", "别的"].join("\n");
  const found = blockTextAt(text, "sfc-1");
  assert.equal(found.text, "第一行\n第二行");
  assert.equal(found.fromLine, 3);
  assert.equal(found.toLine, 4);
});

test("a heading stops the block, so a title is not part of the passage", () => {
  const text = ["## 小标题", "正文 ^sfc-1"].join("\n");
  assert.equal(blockTextAt(text, "sfc-1").text, "正文");
});

test("a list item is its own block, with its marker kept", () => {
  // The bullet stays: it is part of the line the card's material is taken
  // from, and stripping it would make a card from item 2 render as a stray
  // sentence with no sign that it was one item of a list.
  const text = ["- 甲", "- 乙 ^sfc-1"].join("\n");
  assert.equal(blockTextAt(text, "sfc-1").text, "- 乙");
});

test("a previous marker ends the block", () => {
  const text = ["甲 ^sfc-1", "乙 ^sfc-2"].join("\n");
  assert.equal(blockTextAt(text, "sfc-2").text, "乙");
});

test("the marker itself is stripped from the block text", () => {
  assert.equal(blockTextAt("甲 ^sfc-1", "sfc-1").text, "甲");
});

test("an unknown id has no block", () => {
  assert.equal(blockTextAt("甲 ^sfc-1", "sfc-9"), null);
  assert.equal(locateBlock("甲 ^sfc-1", "sfc-9"), null);
});

test("locating reports a 1-based line", () => {
  const located = locateBlock(["甲", "", "乙 ^sfc-1"].join("\n"), "sfc-1");
  assert.equal(located.line, 3);
  assert.equal(located.text, "乙");
});

// -- re-anchoring -----------------------------------------------------------

test("a link whose marker is present resolves as linked", () => {
  const link = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "甲" });
  const [check] = resolveLinks("甲 ^sfc-1", [link]);
  assert.equal(check.state, "linked");
  assert.equal(check.text, "甲");
  assert.equal(check.line, 1);
});

test("a renamed marker is recovered from the recorded quote", () => {
  const link = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "资本主义的本质" });
  const text = ["前言", "", "资本主义的本质 ^卡-01", "", "后记"].join("\n");
  const [check] = resolveLinks(text, [link]);
  assert.equal(check.state, "moved");
  assert.equal(check.movedTo, "卡-01");
  assert.equal(check.text, "资本主义的本质");
});

test("an ambiguous quote is not recovered, because either answer could be wrong", () => {
  const link = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "同一句话" });
  const text = ["同一句话 ^a", "", "同一句话 ^b"].join("\n");
  const [check] = resolveLinks(text, [link]);
  assert.equal(check.state, "missing");
  assert.equal(check.movedTo, undefined);
});

test("a quote outside the window is not recovered", () => {
  const filler = Array.from({ length: 30 }, (_, index) => `第 ${index} 行`);
  // The recorded line is given explicitly so the window is measured from a
  // known place. Without it the anchor falls back to searching for the quote,
  // which would find the very line the window is supposed to exclude.
  const link = {
    ...makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "很远的一句话" }),
    line: 1,
  };
  const text = ["开头", ...filler, "很远的一句话 ^new"].join("\n");
  const near = resolveLinks(text, [link], { window: 5 });
  assert.equal(near[0].state, "missing");
  const far = resolveLinks(text, [link], { window: 400 });
  assert.equal(far[0].state, "moved");
  assert.equal(far[0].movedTo, "new");
});

test("a marker that is gone with its passage is missing, and nothing is thrown", () => {
  const link = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "被删掉的一段" });
  const [check] = resolveLinks("完全是别的内容", [link]);
  assert.equal(check.state, "missing");
  assert.equal(check.text, null);
  assert.equal(check.line, null);
});

test("an empty quote is not a search key", () => {
  const link = { file: "notes/a.md", blockId: "sfc-1", quote: "", role: "primary" };
  const [check] = resolveLinks("随便什么 ^other", [link]);
  assert.equal(check.state, "missing");
  assert.equal(firstLine(""), "");
});

test("several links on one card are resolved independently", () => {
  const primary = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "题干" });
  const context = makeLink({ file: "notes/a.md", blockId: "gone", blockText: "上下文", role: "context" });
  const checks = resolveLinks("题干 ^sfc-1", [primary, context]);
  assert.equal(checks[0].state, "linked");
  assert.equal(checks[1].state, "missing");
  assert.equal(checks[1].link.role, "context");
});

test("a link carries a fingerprint of its passage", () => {
  const link = makeLink({ file: "notes/a.md", blockId: "sfc-1", blockText: "甲  乙" });
  assert.equal(link.contentHash, contentHash("甲 乙"));
  assert.equal(link.role, "primary");
  // Whitespace differences are not changes to the material.
  assert.equal(contentHash("甲\n乙"), contentHash("甲  乙"));
});

test("the first line of a quote ignores a trailing marker and blank lines", () => {
  assert.equal(firstLine("\n\n资本主义的本质 ^sfc-1\n更多"), "资本主义的本质");
  assert.equal(firstLine("   "), "");
});
