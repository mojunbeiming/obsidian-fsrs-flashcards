/**
 * The plugin's AI settings.
 *
 * These used to live in the AI Host and this test asserted their *absence*:
 * a plaintext key in `data.json` was the leak the host migration removed. The
 * phone page reversed that requirement -- a key has to be pasteable into this
 * plugin, because the assistant is useless if it needs a second install first --
 * so the key is owned here again, deliberately, and the test now pins the two
 * things that still have to hold: the key defaults to empty (never a baked-in
 * credential), and a merge keeps every one of these fields trimmed and typed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SETTINGS, mergeSettings } from "../.build/settings.js";

/** Connection settings the plugin owns again, because the phone page uses them. */
const PLUGIN_CONNECTION_KEYS = [
  "aiProvider",
  "aiStoredFor",
  "aiBaseUrl",
  "aiProtocol",
  "aiModel",
  "aiApiKey",
  "aiAuthHeader",
  "aiAuthPrefix",
  "aiTimeoutMs",
];

/** What the extractor owns on top of them. */
const PLUGIN_AI_KEYS = ["aiSupportsImages", "aiMaxImages", "aiKinds", "aiAutoKind", "aiDeck", "aiMaxCards"];

test("the connection settings are declared, and the key starts empty", () => {
  for (const key of PLUGIN_CONNECTION_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key), `${key} 没有声明`);
  }
  assert.equal(DEFAULT_SETTINGS.aiApiKey, "", "默认不能自带密钥");
  assert.equal(DEFAULT_SETTINGS.aiBaseUrl, "", "默认不能用写死的地址");
  assert.ok(DEFAULT_SETTINGS.aiTimeoutMs >= 5000);
});

test("the extractor's own keys are all declared and defaulted", () => {
  for (const key of PLUGIN_AI_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key), `${key} 没有声明`);
    assert.notEqual(DEFAULT_SETTINGS[key], undefined, `${key} 没有默认值`);
  }
  assert.ok(DEFAULT_SETTINGS.aiKinds.length > 0);
  assert.equal(DEFAULT_SETTINGS.aiKinds.includes("custom"), false, "custom 不进抽取器");
});

test("a merge keeps both the extractor's preferences and the connection settings", () => {
  const merged = mergeSettings({
    aiMaxCards: 5,
    aiDeck: "英语",
    aiProvider: " deepseek ",
    aiApiKey: "  sk-secret  ",
  });
  assert.equal(merged.aiMaxCards, 5);
  assert.equal(merged.aiDeck, "英语");
  assert.equal(merged.aiProvider, "deepseek", "服务商要去掉首尾空白");
  assert.equal(merged.aiApiKey, "sk-secret", "粘贴时带的空白不能进密钥");
});

test("the image flag defaults to off, so the panel explains instead of failing", () => {
  assert.equal(DEFAULT_SETTINGS.aiSupportsImages, false);
  assert.ok(DEFAULT_SETTINGS.aiMaxImages >= 1);
});

test("the card limit is clamped into the documented range", () => {
  assert.equal(mergeSettings({ aiMaxCards: 9999 }).aiMaxCards, 50);
  assert.equal(mergeSettings({ aiMaxCards: 0 }).aiMaxCards, 1);
});
