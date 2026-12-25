import test from "node:test";
import assert from "node:assert/strict";

import { clamp, encodePcm16Wav, resampleLinear } from "../.build/wav.js";

function tag(buffer, offset, length) {
  return new TextDecoder().decode(new Uint8Array(buffer, offset, length));
}

function samplesOf(buffer) {
  const view = new DataView(buffer);
  const count = (buffer.byteLength - 44) / 2;
  const out = [];
  for (let index = 0; index < count; index += 1) out.push(view.getInt16(44 + index * 2, true));
  return out;
}

test("clamp keeps values inside the normalized audio range", () => {
  assert.equal(clamp(0.25), 0.25);
  assert.equal(clamp(-2), -1);
  assert.equal(clamp(2), 1);
  assert.equal(clamp(3, 0, 1), 1);
  assert.equal(clamp(-3, 0, 1), 0);
});

test("encodePcm16Wav writes a complete mono 16-bit RIFF header", () => {
  const buffer = encodePcm16Wav(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000);
  assert.ok(buffer instanceof ArrayBuffer);

  const view = new DataView(buffer);
  assert.equal(tag(buffer, 0, 4), "RIFF");
  assert.equal(view.getUint32(4, true), buffer.byteLength - 8);
  assert.equal(tag(buffer, 8, 4), "WAVE");
  assert.equal(tag(buffer, 12, 4), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1, "PCM format code");
  assert.equal(view.getUint16(22, true), 1, "mono");
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000, "byte rate");
  assert.equal(view.getUint16(32, true), 2, "block align");
  assert.equal(view.getUint16(34, true), 16, "bits per sample");
  assert.equal(tag(buffer, 36, 4), "data");
  assert.equal(view.getUint32(40, true), 10);
  assert.equal(buffer.byteLength, 44 + 10);
});

test("samples are little-endian PCM16 with the full negative range", () => {
  const buffer = encodePcm16Wav(new Float32Array([0, 0.5, -0.5, 1, -1]), 8000);
  assert.deepEqual(samplesOf(buffer), [0, 16384, -16384, 32767, -32768]);
});

test("the encoder clamps and turns non-finite samples into silence", () => {
  const buffer = encodePcm16Wav(new Float32Array([2, -2, Number.NaN, Number.POSITIVE_INFINITY]), 16000);
  assert.deepEqual(samplesOf(buffer), [32767, -32768, 0, 0]);
});

test("an empty recording still has a valid 44-byte header", () => {
  const buffer = encodePcm16Wav(new Float32Array(0), 16000);
  assert.equal(buffer.byteLength, 44);
  assert.equal(new DataView(buffer).getUint32(40, true), 0);
});

test("a bad sample rate is refused instead of written", () => {
  for (const rate of [0, -16000, 44100.5, Number.NaN]) {
    assert.throws(() => encodePcm16Wav(new Float32Array(1), rate), RangeError);
    assert.throws(() => resampleLinear(new Float32Array(1), rate, 16000), RangeError);
    assert.throws(() => resampleLinear(new Float32Array(1), 16000, rate), RangeError);
  }
});

test("resampling at the same rate returns an equal copy", () => {
  const input = new Float32Array([0.1, -0.2, 0.3]);
  const output = resampleLinear(input, 16000, 16000);
  assert.notEqual(output, input);
  assert.deepEqual([...output], [...input]);
});

test("resampling down keeps evenly spaced samples", () => {
  const output = resampleLinear(new Float32Array([0, 10, 20, 30]), 8000, 4000);
  assert.equal(output.length, 2);
  assert.deepEqual([...output], [0, 20]);
});

test("resampling up interpolates and holds the final sample", () => {
  const output = resampleLinear(new Float32Array([0, 10]), 8000, 16000);
  assert.equal(output.length, 4);
  assert.deepEqual([...output], [0, 5, 10, 10]);
});

test("resampling an empty clip gives an empty clip", () => {
  assert.equal(resampleLinear(new Float32Array(0), 44100, 16000).length, 0);
});

test("a 44.1 kHz recording becomes the 16 kHz voice input expects", () => {
  const input = new Float32Array(4410);
  for (let index = 0; index < input.length; index += 1) input[index] = Math.sin(index / 10);
  const output = resampleLinear(input, 44100, 16000);
  assert.equal(output.length, Math.round((4410 * 16000) / 44100));
  const buffer = encodePcm16Wav(output, 16000);
  assert.equal(new DataView(buffer).getUint32(24, true), 16000);
});
