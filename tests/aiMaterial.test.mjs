/**
 * The material a request may carry: what is missing, in the user's words.
 *
 * The text limit is asserted because the alternative to a limit is a truncated
 * reply that looks like the model stopped caring, and the image count is asserted
 * because the settings field that configures it is easy to lower after pictures
 * have been attached.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MATERIAL_TEXT_LIMIT, materialCharCount, validateMaterial } from "../.build/aiMaterial.js";

test("empty text is refused with the wording of its source", () => {
  assert.deepEqual(validateMaterial({ kind: "text", text: "   " }, { maxImages: 6 }), ["先输入要识别的内容。"]);
  assert.deepEqual(validateMaterial({ kind: "selection", text: "", file: "a.md", fromLine: 0, toLine: 0 }, { maxImages: 6 }), [
    "选中的内容是空的。",
  ]);
});

test("text past the limit is refused with both numbers", () => {
  const problems = validateMaterial({ kind: "text", text: "a".repeat(MATERIAL_TEXT_LIMIT + 1) }, { maxImages: 6 });
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(String(MATERIAL_TEXT_LIMIT)));
});

test("usable text produces no problems and reports its length", () => {
  const material = { kind: "text", text: "  光合作用  " };
  assert.deepEqual(validateMaterial(material, { maxImages: 6 }), []);
  assert.equal(materialCharCount(material), 4);
});

test("images are validated against the configured limit", () => {
  assert.deepEqual(validateMaterial({ kind: "image", count: 0 }, { maxImages: 6 }), ["先加一张图片。"]);
  assert.deepEqual(validateMaterial({ kind: "image", count: 2 }, { maxImages: 6 }), []);
  assert.match(validateMaterial({ kind: "image", count: 3 }, { maxImages: 2 })[0], /最多 2 张/);
});