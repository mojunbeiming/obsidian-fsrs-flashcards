/**
 * The speech adapter: one JSON body out, one audio body back.
 *
 * What matters here is the URL rule (`/v1` must not double) and that the voice,
 * the format and the credential land in the right places: a wrong field name is
 * a 400 the user reads as "TTS is broken".
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildTtsRequest, ttsUrl } from "../.build/ai/aiAdapters/tts.js";

const auth = { apiKey: "sk-test", authHeader: "authorization", authPrefix: "Bearer " };

test("ttsUrl appends the /v1 rule once", () => {
  assert.equal(ttsUrl("https://api.deepseek.com", "/tools/tts"), "https://api.deepseek.com/v1/tools/tts");
  assert.equal(ttsUrl("https://api.deepseek.com/", "tools/tts"), "https://api.deepseek.com/v1/tools/tts");
  assert.equal(ttsUrl("https://api.deepseek.com/v1", "/tools/tts"), "https://api.deepseek.com/v1/tools/tts");
  assert.equal(ttsUrl("", "/tools/tts"), "");
});

test("buildTtsRequest carries text, voice and format", () => {
  const request = buildTtsRequest("https://api.deepseek.com", "/tools/tts", auth, {
    text: "图形推理：对称轴数量",
    voiceId: "tide",
    format: "pcm",
  });
  assert.equal(request.method, "POST");
  assert.equal(request.binary, true);
  assert.equal(request.url, "https://api.deepseek.com/v1/tools/tts");
  assert.equal(request.headers.authorization, "Bearer sk-test");
  assert.match(request.headers.accept, /audio\/wav/);
  const body = JSON.parse(request.body);
  assert.equal(body.text, "图形推理：对称轴数量");
  assert.equal(body.voice_id, "tide");
  assert.equal(body.format, "pcm");
  assert.equal("filter_markdown" in body, false);
});

test("buildTtsRequest defaults to the documented voice and format", () => {
  const request = buildTtsRequest("https://api.deepseek.com/v1", "/tools/tts", auth, { text: "x" });
  const body = JSON.parse(request.body);
  assert.equal(body.voice_id, "stella");
  assert.equal(body.format, "wav");
});

test("buildTtsRequest forwards filter_markdown when set", () => {
  const request = buildTtsRequest("https://api.deepseek.com", "/tools/tts", auth, { text: "x", filterMarkdown: false });
  assert.equal(JSON.parse(request.body).filter_markdown, false);
});
