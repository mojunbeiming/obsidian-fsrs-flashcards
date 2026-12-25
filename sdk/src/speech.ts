/**
 * Turning a card into something worth hearing.
 *
 * Three problems live here, all of them pure so they can be tested without a
 * socket or Obsidian:
 *
 * 1. A card's prompt is Markdown written for the eye -- image embeds, the
 *    `⏱25s｜` budget prefix, `**bold**`. A reader that speaks those aloud is
 *    worse than no reader, so the text is flattened first.
 * 2. The speech endpoint bills and rejects by character count, so long text is
 *    split on sentence boundaries rather than mid-word.
 * 3. The cache name must change when the text changes, otherwise an edited card
 *    keeps playing yesterday's audio. A hash of the text is in the name for
 *    exactly that reason; the card id is in it so a human can find the file.
 */
import type { Card } from "./types";

export type SpeechVoice = "stella" | "tide";
export type SpeechFormat = "wav" | "pcm";
export type SpeechPhase = "question" | "answer";

/** One request's worth of text. Well under the API's 10000-character limit. */
export const SPEECH_MAX_CHARS = 600;

const IMAGE_EMBED = /!\[\[[^\]]*\]\]/g;
const WIKI_LINK = /\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g;
const MD_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const TIMER_PREFIX = /^\s*⏱\s*\d+\s*s\s*｜/;
const MARKUP = /[*_`>#]+/g;
const WHITESPACE = /\s+/g;

/** Flatten one piece of Markdown into speakable text. Never returns "" for input with words. */
export function speechText(raw: string, maxChars: number = SPEECH_MAX_CHARS): string {
  let text = (raw ?? "").replace(IMAGE_EMBED, " ");
  text = text.replace(TIMER_PREFIX, " ").replace(WIKI_LINK, (_all, target: string, alias?: string) => alias || target);
  text = text.replace(MD_LINK, "$1").replace(MARKUP, " ").replace(WHITESPACE, " ").trim();
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const stop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"), cut.lastIndexOf(". "));
  return stop > maxChars * 0.6 ? cut.slice(0, stop + 1).trim() : cut.trim();
}

/**
 * Split text into request-sized pieces at sentence boundaries.
 *
 * The last piece may be short; that is fine and cheaper than a trailing merge
 * that would re-order the audio. Text with no punctuation at all is cut hard,
 * because a 2000-character run-on still has to be spoken.
 */
export function splitSpeech(text: string, maxChars: number = SPEECH_MAX_CHARS): string[] {
  const clean = speechText(text, Number.MAX_SAFE_INTEGER);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const sentences = clean.match(/[^。！？!?]+[。！？!?]?/g) ?? [clean];
  const out: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) continue;
    if (current && current.length + piece.length > maxChars) {
      out.push(current);
      current = "";
    }
    if (piece.length > maxChars) {
      if (current) {
        out.push(current);
        current = "";
      }
      for (let i = 0; i < piece.length; i += maxChars) out.push(piece.slice(i, i + maxChars));
      continue;
    }
    current = current ? current + piece : piece;
  }
  if (current) out.push(current);
  return out;
}

/** The question side as heard: prompt, then the options by letter. */
export function cardQuestionSpeech(card: Card, maxChars: number = SPEECH_MAX_CHARS): string {
  const content = card.content;
  const prompt = content?.promptInline ?? content?.template ?? card.preview ?? "";
  const parts = [speechText(prompt, Number.MAX_SAFE_INTEGER)];
  const options = content?.options ?? [];
  if (options.length) {
    const letters = "ABCDEFGH".split("");
    parts.push(options.map((option, index) => letters[index] + "、" + speechText(option.text, 80)).join("；"));
  }
  return speechText(parts.filter(Boolean).join("。"), maxChars);
}

/** The answer side as heard: the answer, then the explanation. */
export function cardAnswerSpeech(card: Card, maxChars: number = SPEECH_MAX_CHARS): string {
  const content = card.content;
  const parts: string[] = [];
  if (content?.answer) parts.push(speechText(content.answer, 200));
  else {
    const correct = (content?.options ?? []).filter((option) => option.correct).map((option) => option.text);
    if (correct.length) parts.push("正确答案：" + correct.join("、"));
  }
  if (content?.explanation) parts.push(speechText(content.explanation, Number.MAX_SAFE_INTEGER));
  return speechText(parts.filter(Boolean).join("。"), maxChars);
}

/** Stable 32-bit hash, hex. Two of these make the 12-character cache tag. */
function hash32(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Short content tag: same text, same tag; edited text, new tag. */
export function speechTextTag(text: string): string {
  return (hash32(text) + hash32(text.split("").reverse().join(""))).slice(0, 12);
}

const SAFE_ID = /[^A-Za-z0-9_-]+/g;

/**
 * `S-<cardId>-<phase>-<tag>.<ext>`: unique per card, phase and text.
 *
 * `variant` names the voice that produced the bytes (the host voice id, or
 * `local`), because "same text, different reader" must not be served from the
 * other reader's cache.
 */
export function speechCacheName(
  cardId: string,
  phase: SpeechPhase,
  text: string,
  format: SpeechFormat,
  variant?: string,
): string {
  const safe = (cardId || "card").replace(SAFE_ID, "_").slice(0, 48);
  const ext = format === "pcm" ? "pcm" : "wav";
  const tag = speechTextTag(text + "::" + (variant ?? ""));
  return "S-" + safe + "-" + phase + "-" + tag + "." + ext;
}

/** Join a vault folder and a file name, tolerating a trailing slash and an empty folder. */
export function speechCachePath(folder: string, name: string): string {
  const dir = (folder ?? "").trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return dir ? dir + "/" + name : name;
}
