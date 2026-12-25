/**
 * The one-file offline page: the parts that fail silently.
 *
 * Two mistakes cost a whole download: a payload whose JSON ends the script tag
 * early (blank page, no error anyone can read), and an image that is half
 * inlined (a broken picture on a train). Both are pure functions, so both are
 * pinned here rather than discovered away from the desk.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_OFFLINE_BYTES,
  MAX_OFFLINE_CARDS,
  MAX_OFFLINE_IMAGE_BYTES,
  OFFLINE_PAYLOAD_ID,
  asOfflineLimit,
  base64Of,
  buildOfflineHtml,
  dataUrlOf,
  escapeForScript,
  inlinePackAssets,
  parseOfflinePayload,
} from "../.build/web/offline.js";

const review = (overrides = {}) => ({
  answerHtml: "",
  explanationHtml: "",
  extraHtml: "",
  ...overrides,
});

const packCard = (overrides = {}) => ({
  id: "c1",
  deck: "国考::速算",
  kind: "choice",
  tags: [],
  position: null,
  content: { kind: "choice" },
  promptHtml: "题",
  bodyHtml: "",
  options: null,
  multi: false,
  blanks: null,
  inlineBlank: null,
  trueFalse: null,
  canAutoGrade: true,
  reveal: review(),
  ...overrides,
});

const snapshot = (overrides = {}) => ({
  pack: {
    packId: "p1",
    rule: "default",
    ratios: {},
    ratings: {},
    counts: {},
    today: {},
    series: [],
    decks: [],
    cards: [],
    tasks: { available: true, groups: { overdue: [], today: [], upcoming: [], later: [], done: [] } },
    assets: [],
    estimatedBytes: 0,
    ...overrides.pack,
  },
  dashboard: null,
  lists: [],
  skippedAssets: 0,
  generatedAt: 0,
  ...overrides,
});

test("the one-file ceiling does not exceed what a phone can open", () => {
  assert.equal(MAX_OFFLINE_CARDS, 500);
  assert.ok(MAX_OFFLINE_BYTES <= 32 * 1024 * 1024, "a file this big has to stay openable from Downloads");
  assert.equal(asOfflineLimit(80, 120), 80);
  assert.equal(asOfflineLimit(9999, 120), MAX_OFFLINE_CARDS, "a bigger ask is clamped, not refused");
  assert.equal(asOfflineLimit(0, 120), 1);
  assert.equal(asOfflineLimit(Number.NaN, 120), 120);
  assert.equal(asOfflineLimit("80", 120), 120, "a string is not a number the API produced");
});

test("a payload can never end the script tag early", () => {
  const hostile = "</script><script>alert(1)</script>";
  const escaped = escapeForScript(hostile);
  assert.ok(!escaped.toLowerCase().includes("</script"), "the closing tag must not survive");
  assert.equal(escaped, "<\\/script><script>alert(1)<\\/script>");
  assert.equal(escapeForScript("a<!--b"), "a<\\!--b");
  const lineSeparator = String.fromCharCode(0x2028);
  assert.equal(
    escapeForScript("x" + lineSeparator + "y"),
    "x" + String.fromCharCode(92) + "u2028y",
    "a raw line separator would be a syntax error inside the script body",
  );
});

test("the built document inlines everything it needs", () => {
  const html = buildOfflineHtml({
    title: "国考 · 离线复习",
    css: ".a{color:red}",
    js: "console.log(1)",
    payload: snapshot(),
  });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes('<script id="' + OFFLINE_PAYLOAD_ID + '" type="application/json">'));
  assert.ok(html.includes(".a{color:red}"));
  assert.ok(html.includes("console.log(1)"));
  assert.ok(!/https?:\/\//.test(html), "no external request of any kind");
  assert.ok(!html.includes("<script src="), "no external script tag");
});

test("a title with markup cannot break the head", () => {
  const html = buildOfflineHtml({ title: "<b>x</b> & y", css: "", js: "", payload: snapshot() });
  assert.ok(html.includes("<title>&lt;b&gt;x&lt;/b&gt; &amp; y</title>"));
});

test("images become data URLs, and an oversized one is skipped whole", () => {
  assert.equal(dataUrlOf(new Uint8Array([1, 2, 3]), "image/png"), "data:image/png;base64," + base64Of(new Uint8Array([1, 2, 3])));
  assert.equal(base64Of(new Uint8Array([1, 2])), "AQI=");
  assert.equal(base64Of(new Uint8Array([1])), "AQ==");
  assert.equal(dataUrlOf(new Uint8Array(0), "image/png"), null, "no bytes, no URL");
  const huge = new Uint8Array(MAX_OFFLINE_IMAGE_BYTES + 1);
  assert.equal(dataUrlOf(huge, "image/png"), null, "half an image is worse than a missing one");
});

test("every asset link in every html field is rewritten", () => {
  const card = packCard({
    promptHtml: '<img src="/api/asset?path=%E5%9B%BE%2Fa.png">',
    bodyHtml: '<img src="/api/asset?path=b.png">',
    reveal: review({
      answerHtml: '<img src="/api/asset?path=c.png">',
      explanationHtml: '<img src="/api/asset?path=missing.png">',
      extraHtml: "",
    }),
  });
  const [rewritten] = inlinePackAssets([card], [
    { path: "图/a.png", dataUrl: "data:image/png;base64,AAA" },
    { path: "b.png", dataUrl: "data:image/png;base64,BBB" },
    { path: "c.png", dataUrl: "data:image/png;base64,CCC" },
  ]);
  assert.equal(rewritten.promptHtml, '<img src="data:image/png;base64,AAA">');
  assert.equal(rewritten.bodyHtml, '<img src="data:image/png;base64,BBB">');
  assert.equal(rewritten.reveal.answerHtml, '<img src="data:image/png;base64,CCC">');
  assert.equal(
    rewritten.reveal.explanationHtml,
    '<img src="/api/asset?path=missing.png">',
    "a card whose image was skipped keeps an honest broken link",
  );
  assert.notEqual(rewritten, card, "the input pack is not mutated in place");
});

test("without images the cards pass through untouched", () => {
  const cards = [packCard(), packCard({ id: "c2" })];
  const result = inlinePackAssets(cards, []);
  assert.deepEqual(result, cards);
  assert.notEqual(result, cards);
});

test("a payload reads back, and a corrupt one does not throw", () => {
  const parsed = parseOfflinePayload(JSON.stringify(snapshot()));
  assert.ok(parsed);
  assert.equal(parsed.skippedAssets, 0);
  assert.equal(parsed.generatedAt, 0);
  assert.equal(parseOfflinePayload(""), null);
  assert.equal(parseOfflinePayload("{"), null);
  assert.equal(parseOfflinePayload("null"), null);
  assert.equal(parseOfflinePayload(JSON.stringify({ pack: {} })), null, "a pack without cards is not a pack");
  const partial = parseOfflinePayload(JSON.stringify({ pack: { cards: [] } }));
  assert.ok(partial);
  assert.deepEqual(partial.lists, [], "a missing list must not crash the home page");
});
