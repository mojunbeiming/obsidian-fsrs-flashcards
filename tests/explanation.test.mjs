import assert from "node:assert/strict";
import { test } from "node:test";
import { parseExplanation } from "../.build/explanation.js";

const fiveWithBlankLines = [
  "**结论**：用尾数法，答案选 B。",
  "",
  "**为什么**：选项末位各不相同，只需算个位。",
  "",
  "**动作**：第一步，取末位；第二步，求和取末位；第三步，比对选项。",
  "",
  "**坑**：个位相同必须看十位；小数位数先统一。",
  "",
  "**例**：919.3＋1082.9 的末位是 2，选项里只有 B 以 2 结尾。",
].join("\n");

const fiveWithSingleNewlines = fiveWithBlankLines.replace(/\n\n/g, "\n");

test("parses the five parts when separated by blank lines", () => {
  const segments = parseExplanation(fiveWithBlankLines);
  assert.deepEqual(segments.map((s) => s.key), ["conclusion", "why", "action", "pitfall", "example"]);
  assert.deepEqual(segments.map((s) => s.label), ["结论", "为什么", "动作", "坑", "例"]);
  assert.ok(segments[0].body.startsWith("用尾数法"));
});

test("parses the same text when separated by single newlines", () => {
  const segments = parseExplanation(fiveWithSingleNewlines);
  assert.deepEqual(segments.map((s) => s.key), ["conclusion", "why", "action", "pitfall", "example"]);
});

test("parses labels written inline without newlines", () => {
  const text = "**结论**：选 A。**为什么**：只有 A 符合。**动作**：先看对称。**坑**：别数面。**例**：方形看轴。";
  const segments = parseExplanation(text);
  assert.equal(segments.length, 5);
  assert.equal(segments[2].body, "先看对称。");
});

test("splits the action part into ordered steps", () => {
  const segments = parseExplanation(fiveWithBlankLines);
  const action = segments.find((s) => s.key === "action");
  assert.ok(action?.steps);
  assert.equal(action.steps.length, 3);
  assert.equal(action.steps[0], "取末位");
});

test("splits the pitfall part into items", () => {
  const segments = parseExplanation(fiveWithBlankLines);
  const pitfall = segments.find((s) => s.key === "pitfall");
  assert.ok(pitfall?.steps);
  assert.equal(pitfall.steps.length, 2);
});

test("degrades to one raw segment when the labels are absent", () => {
  const segments = parseExplanation("先看对称，再数面；这道题只有一个规律。");
  assert.equal(segments.length, 1);
  assert.equal(segments[0].key, "raw");
  assert.equal(segments[0].label, "");
});

test("empty text yields no segments", () => {
  assert.deepEqual(parseExplanation("   "), []);
});
