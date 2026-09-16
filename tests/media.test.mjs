/**
 * Where the media a card is given ends up.
 *
 * This is the "媒体文件放哪" setting's entire behaviour, and it used to be a branch
 * inside the study view: reachable only by inserting a file in Obsidian and
 * looking at the folder that appeared. Four cases, four assertions.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveMediaTarget } from "../.build/media.js";

test("by default, media is filed by the material the card came from", () => {
  const target = resolveMediaTarget("folder", { file: "测试文本/一、含义.md" }, "L13-0ef87bbf", "题干");
  assert.equal(target.folder, "一、含义-L13-0ef87bbf");
  assert.equal(target.label, "题干");
});

test("a saved card's block id wins over the draft's line-based key", () => {
  // The block id survives the note being edited above the passage; a line number
  // does not, so a card that has one must use it or the folder moves under the
  // user's feet the next time they type in the note.
  const target = resolveMediaTarget(
    "folder",
    { file: "一、含义.md", block: "sfc-7f2a" },
    "L13-0ef87bbf",
    "答案",
  );
  assert.equal(target.folder, "一、含义-sfc-7f2a");
  assert.equal(target.label, "答案");
});

test("the attachment-folder setting means no folder of ours at all", () => {
  // Not "a different folder": `undefined` is what makes `saveAttachment` go back
  // to `getAvailablePathForAttachment` and keep the file's original name.
  assert.equal(resolveMediaTarget("attachment", { file: "一、含义.md" }, "L1-x", "题干"), undefined);
});

test("no source note means no filing, rather than a folder named after nothing", () => {
  assert.equal(resolveMediaTarget("folder", null, "L1-x", "题干"), undefined);
  assert.equal(resolveMediaTarget("folder", { file: "" }, "L1-x", "题干"), undefined);
});