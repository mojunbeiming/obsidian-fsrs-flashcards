/**
 * The plugin's remaining AI settings.
 *
 * The provider, endpoint, model and key moved to the AI Host; what is left
 * here is what the extractor should produce and what the user's model can read.
 * The test that matters now is the *absence* of the credential fields: if one
 * comes back, it comes back as a plaintext key in `data.json`, which is exactly
 * the leak the host migration removed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SETTINGS, mergeSettings } from "../.build/settings.js";

/** Connection settings that must no longer exist in this plugin. */
const MOVED_TO_HOST = [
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

/** What the extractor itself still owns. */
const PLUGIN_AI_KEYS = ["aiSupportsImages", "aiMaxImages", "aiKinds", "aiAutoKind", "aiDeck", "aiMaxCards"];

test("every connection setting moved to the host, including the key", () => {
  for (const key of MOVED_TO_HOST) {
    assert.equal(Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key), false, `${key} 不应再存在`);
  }
});

test("the extractor's own keys are all declared and defaulted", () => {
  for (const key of PLUGIN_AI_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key), `${key} 没有声明`);
    assert.notEqual(DEFAULT_SETTINGS[key], undefined, `${key} 没有默认值`);
  }
  assert.ok(DEFAULT_SETTINGS.aiKinds.length > 0);
  assert.equal(DEFAULT_SETTINGS.aiKinds.includes("custom"), false, "custom 不进抽取器");
});

test("a merge keeps the extractor's preferences and ignores connection keys", () => {
  const merged = mergeSettings({ aiMaxCards: 5, aiDeck: "英语", aiProvider: "deepseek", aiApiKey: "sk-secret" });
  assert.equal(merged.aiMaxCards, 5);
  assert.equal(merged.aiDeck, "英语");
  assert.equal("aiApiKey" in merged, false, "旧文件里的明文 key 不能重新进入设置类型");
  assert.equal("aiProvider" in merged, false);
});

test("the image flag defaults to off, so the panel explains instead of failing", () => {
  assert.equal(DEFAULT_SETTINGS.aiSupportsImages, false);
  assert.ok(DEFAULT_SETTINGS.aiMaxImages >= 1);
});

test("the card limit is clamped into the documented range", () => {
  assert.equal(mergeSettings({ aiMaxCards: 9999 }).aiMaxCards, 50);
  assert.equal(mergeSettings({ aiMaxCards: 0 }).aiMaxCards, 1);
});