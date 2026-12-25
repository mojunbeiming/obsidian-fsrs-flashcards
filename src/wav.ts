/**
 * WAV encoding and resampling, with no audio context and no Node.
 *
 * These are the two primitives the desktop voice input needs that are worth
 * testing without a microphone: turning mono float samples into a RIFF/WAVE
 * file the Windows speech recognizer can open, and changing the sample rate.
 *
 * Everything here is pure and synchronous, which is deliberate:
 *
 * 1. **The header is written by hand, not by a library.** The recognizer wants
 *    plain PCM16 mono; a codec in between is one more thing that can produce a
 *    file the recognizer rejects with a bare `InvalidOperationException`.
 *    Sixteen bytes of format chunk are easier to assert than a dependency.
 * 2. **Conversion is symmetric around zero.** -1.0 must become -32768 and 1.0
 *    must become 32767. Scaling both by 32767 would leave -1.0 one step short of
 *    full scale and make every recording a hair quieter than it was.
 * 3. **Resampling is linear and does not clamp.** It changes the number of
 *    samples, not the signal: clamping here would hide an overdriven source.
 *    The encoder clamps, once, at the boundary where the integer format forces
 *    the issue.
 */

/** The MIME type of the files this module writes. */
export const WAV_MIME_TYPE = "audio/wav";

/** The rate the Windows speech recognizer is happiest with, and what voice input feeds it. */
export const VOICE_SAMPLE_RATE = 16000;

const WAV_HEADER_BYTES = 44;
const PCM16_BYTES_PER_SAMPLE = 2;
const PCM16_MAX = 32767;
const PCM16_MIN = -32768;

/**
 * Clamp one number, by default into the normalized audio range [-1, 1].
 *
 * NaN is returned unchanged rather than mapped to a bound: it means the caller
 * has a maths problem, and turning it into silence (or worse, into full scale)
 * would hide it. The encoder handles non-finite samples explicitly.
 */
export function clamp(value: number, min = -1, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Encode mono float samples as a 16-bit PCM RIFF/WAVE file.
 *
 * The returned buffer is a complete file, not a header or a fragment: byte 44
 * is the first sample. Values are clamped to [-1, 1], non-finite samples become
 * silence, and every sample is little-endian, as RIFF requires.
 *
 * A non-positive or fractional sample rate is refused instead of written: the
 * header has a 32-bit integer field for it, and rounding 44100.5 silently would
 * make the file play back at a speed nobody asked for.
 */
export function encodePcm16Wav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  assertSampleRate(sampleRate);
  const channels = 1;
  const blockAlign = channels * PCM16_BYTES_PER_SAMPLE;
  const dataBytes = samples.length * PCM16_BYTES_PER_SAMPLE;
  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, WAV_HEADER_BYTES - 8 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM format chunk length
  view.setUint16(20, 1, true); // format 1 = PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = WAV_HEADER_BYTES;
  for (let index = 0; index < samples.length; index += 1) {
    view.setInt16(offset, pcm16(samples[index]), true);
    offset += PCM16_BYTES_PER_SAMPLE;
  }
  return buffer;
}

/**
 * Resample mono samples by linear interpolation.
 *
 * The output length is rounded to the nearest whole sample, so a non-integer
 * ratio cannot make the last source sample disappear. The result is a new
 * array even when the rates match: callers treat these samples as their own,
 * and sharing the input buffer would make a later in-place edit surprising.
 *
 * Linear interpolation is the right choice here because the only consumer is a
 * dictation recognizer: it resamples and filters internally, and a windowed
 * sinc filter would buy accuracy no recognizer can hear at this scale.
 */
export function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  assertSampleRate(fromRate);
  assertSampleRate(toRate);
  if (samples.length === 0) return new Float32Array(0);
  if (fromRate === toRate) return new Float32Array(samples);

  const length = Math.max(1, Math.round((samples.length * toRate) / fromRate));
  const output = new Float32Array(length);
  const step = fromRate / toRate;
  const last = samples.length - 1;
  for (let index = 0; index < length; index += 1) {
    const position = index * step;
    const lower = Math.floor(position);
    if (lower >= last) {
      // Past the final source sample: hold it rather than interpolate towards
      // an imaginary zero, which would add a click at the end.
      output[index] = samples[last];
      continue;
    }
    const fraction = position - lower;
    const from = samples[lower];
    output[index] = from + (samples[lower + 1] - from) * fraction;
  }
  return output;
}

function assertSampleRate(sampleRate: number): void {
  if (!Number.isFinite(sampleRate) || !Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new RangeError("采样率必须是正整数。");
  }
}

/** One float sample as a signed 16-bit integer, using the full negative range. */
function pcm16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const value = clamp(sample, -1, 1);
  const scaled = value < 0 ? Math.round(value * -PCM16_MIN) : Math.round(value * PCM16_MAX);
  return clamp(scaled, PCM16_MIN, PCM16_MAX);
}

/** Write ASCII into a DataView. Four-byte tags only, so no encoder is needed. */
function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}
