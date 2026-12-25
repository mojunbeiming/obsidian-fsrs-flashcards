/**
 * The offline pack's arithmetic, without a vault or a browser.
 *
 * The pack is what a phone keeps when the computer is off, so two mistakes are
 * expensive: reaching a size nobody chose, and losing an image reference on the
 * way to the precache list. Both are asserted here rather than discovered on a
 * train.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_PACK_CARDS,
  MAX_PACK_CARDS,
  asPackLimit,
  asPackScope,
  assetPathsOf,
  assetPathsOfPack,
  estimatePackBytes,
  packIdOf,
} from "../.build/web/pack.js";

test("the download ceiling is the download ceiling, not the day's queue", () => {
  assert.equal(MAX_PACK_CARDS, 5000);
  assert.equal(asPackLimit(9999), 5000, "a big ask is clamped, not refused");
  assert.equal(asPackLimit(0), 1);
  assert.equal(asPackLimit(Number.NaN), DEFAULT_PACK_CARDS);
});

test("a download always has a named scope", () => {
  assert.equal(asPackScope("all"), "all");
  assert.equal(asPackScope("list"), "list");
  assert.equal(asPackScope("card"), "card");
  assert.equal(asPackScope("filter"), "filter");
  assert.equal(asPackScope("deck"), "deck");
  assert.equal(asPackScope("nonsense"), "deck", "an unknown scope falls back rather than downloading everything");
  assert.equal(asPackScope(null), "deck");
});

const review = (answerHtml = "", explanationHtml = "", extraHtml = "") => ({
  answerHtml,
  explanationHtml,
  extraHtml,
});

const card = (overrides = {}) => ({
  id: "c1",
  deck: "国考::速算",
  kind: "choice",
  tags: [],
  promptHtml: "",
  bodyHtml: "",
  options: null,
  multi: false,
  blanks: null,
  inlineBlank: false,
  trueFalse: false,
  canAutoGrade: true,
  content: null,
  reveal: review(),
  ...overrides,
});

test("the card count is clamped, and a nonsense count falls back", () => {
  assert.equal(asPackLimit(60), 60);
  assert.equal(asPackLimit(1), 1);
  assert.equal(asPackLimit(0), 1);
  assert.equal(asPackLimit(-5), 1);
  assert.equal(asPackLimit(9999), MAX_PACK_CARDS);
  assert.equal(asPackLimit(12.9), 12);
  assert.equal(asPackLimit(Number.NaN), DEFAULT_PACK_CARDS);
  assert.equal(asPackLimit("120"), DEFAULT_PACK_CARDS, "a query string is not a number");
  assert.equal(asPackLimit(Number.NaN, 7), 7);
});

test("asset references are decoded, de-duplicated and stable", () => {
  const seen = new Set();
  assetPathsOf('<img src="/api/asset?path=%E5%9B%BE%2Fa.png"><img src="/api/asset?path=%E5%9B%BE%2Fa.png">', seen);
  assert.deepEqual([...seen], ["图/a.png"]);

  const paths = assetPathsOfPack([
    card({ promptHtml: '<img src="/api/asset?path=b.png">', reveal: review('<img src="/api/asset?path=c.png">') }),
    card({ id: "c2", bodyHtml: '<img src="/api/asset?path=a.png">' }),
  ]);
  assert.deepEqual(paths, ["a.png", "b.png", "c.png"], "sorted, so two builds of the same pack match");
});

test("a malformed escape is skipped rather than thrown", () => {
  const seen = new Set();
  assert.doesNotThrow(() => assetPathsOf('<img src="/api/asset?path=%E0%A4%A">', seen));
  assert.equal(seen.size, 0);
});

test("a pack id changes with the order it was cut in", () => {
  const at = 1_700_000_000_000;
  assert.equal(packIdOf(["a", "b"], at), packIdOf(["a", "b"], at));
  assert.notEqual(packIdOf(["a", "b"], at), packIdOf(["b", "a"], at));
  assert.notEqual(packIdOf(["a", "b"], at), packIdOf(["a", "b"], at + 1));
  assert.match(packIdOf(["a"], at), /^p[0-9a-f]{8}-1$/);
});

test("the size estimate grows with cards and images", () => {
  assert.ok(estimatePackBytes([], 0) > 0);
  const one = estimatePackBytes([card({ promptHtml: "x".repeat(1000) })], 0);
  const two = estimatePackBytes([card(), card({ promptHtml: "x".repeat(1000) })], 0);
  assert.ok(one > estimatePackBytes([], 0));
  assert.ok(two > one);
  assert.ok(estimatePackBytes([], 1) - estimatePackBytes([], 0) >= 90 * 1024);
});
