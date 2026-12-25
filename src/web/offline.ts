/**
 * The offline single file: one HTML document that reviews cards with no server.
 *
 * The pack already carries everything the review loop needs, but its images are
 * still `/api/asset?path=` links: an offline copy that asks the LAN for bytes is
 * not offline at all. This module turns those links into data URLs and wraps the
 * whole thing -- CSS, JS, payload -- in one file the browser can open from
 * Downloads with the computer switched off.
 *
 * Everything here is pure: the byte budget and the escaping are the two places
 * where a mistake is silent (a truncated image, a payload that ends the script
 * tag early), so both are tested without a browser.
 */
import type { WebPackCard } from "./pack";
import type { OfflineImage, OfflineSnapshot } from "./protocol";

/** One file must stay small enough that a phone can open it from Downloads. */
export const MAX_OFFLINE_BYTES = 24 * 1024 * 1024;
/** A single illustration larger than this is skipped rather than half-inlined. */
export const MAX_OFFLINE_IMAGE_BYTES = 1_500_000;
/** A one-file review is a session, not a library; 500 is already a long one. */
export const MAX_OFFLINE_CARDS = 500;

/** The payload lives in this element; the client reads it at boot. */
export const OFFLINE_PAYLOAD_ID = "sfc-offline-payload";
/** Where a standalone page keeps its own review log (localStorage). */
export const OFFLINE_EVENTS_KEY = "sfc-offline-events-v1";

/** Clamp a requested count into what one file will hold. */
export function asOfflineLimit(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return Math.min(fallback, MAX_OFFLINE_CARDS);
  const rounded = Math.floor(value);
  if (rounded < 1) return 1;
  return Math.min(MAX_OFFLINE_CARDS, rounded);
}

/**
 * Make text safe inside a <script> element.
 *
 * `JSON.stringify` does not know about HTML: a card whose explanation contains
 * the literal `</script>` would end the payload early and leave the page blank
 * with a syntax error. U+2028/U+2029 are the JavaScript line terminators that
 * JSON allows but a script body does not, so they are escaped too.
 */
export function escapeForScript(text: string): string {
  return text
    .replace(/<\/script/gi, "<\\/script")
    .replace(/<!--/g, "<\\!--")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Standard base64, chunked so a big image does not blow the argument limit. */
export function base64Of(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  let index = 0;
  while (index < bytes.length) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >> 18) & 63];
    out += alphabet[(triple >> 12) & 63];
    out += index + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : "=";
    out += index + 2 < bytes.length ? alphabet[triple & 63] : "=";
    index += 3;
  }
  return out;
}

/** A self-contained image URL, or null when the image is over the per-image cap. */
export function dataUrlOf(bytes: Uint8Array, contentType: string): string | null {
  if (!bytes.length || bytes.length > MAX_OFFLINE_IMAGE_BYTES) return null;
  return "data:" + contentType + ";base64," + base64Of(bytes);
}

const ASSET_SRC = /\/api\/asset\?path=([^"'&<>\s]+)/g;

/**
 * Replace every asset link in a pack card with its data URL.
 *
 * The rewrite is per card rather than a whole-document pass so a card that was
 * downloaded without its image keeps the normal broken-image look instead of
 * being dropped from the file.
 */
export function inlinePackAssets(
  cards: readonly WebPackCard[],
  images: readonly OfflineImage[],
): WebPackCard[] {
  if (!images.length) return [...cards];
  const byPath = new Map(images.map((image) => [image.path, image.dataUrl]));
  const rewrite = (html: string): string => {
    if (!html) return html;
    return html.replace(ASSET_SRC, (whole: string, encoded: string) => {
      let path = encoded;
      try {
        path = decodeURIComponent(encoded);
      } catch {
        return whole;
      }
      return byPath.get(path) ?? whole;
    });
  };
  return cards.map((card) => ({
    ...card,
    promptHtml: rewrite(card.promptHtml),
    bodyHtml: rewrite(card.bodyHtml),
    reveal: {
      ...card.reveal,
      answerHtml: rewrite(card.reveal.answerHtml),
      explanationHtml: rewrite(card.reveal.explanationHtml),
      extraHtml: rewrite(card.reveal.extraHtml),
    },
  }));
}

/** Minimal HTML escaping for the document title only. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export interface OfflineHtmlInput {
  title: string;
  css: string;
  js: string;
  payload: OfflineSnapshot;
}

/**
 * The single file.
 *
 * No external request of any kind: no font, no icon, no manifest. A file that
 * opened from Downloads is a document, not an installed app, and anything it
 * reached for would fail exactly when the person needs it.
 */
export function buildOfflineHtml(input: OfflineHtmlInput): string {
  const payload = escapeForScript(JSON.stringify(input.payload));
  return [
    "<!doctype html>",
    "<html lang=\"zh-CN\">",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">",
    "<meta name=\"color-scheme\" content=\"light dark\">",
    "<title>" + escapeHtml(input.title) + "</title>",
    "<style>" + input.css + "</style>",
    "</head>",
    "<body>",
    "<div id=\"app\"></div>",
    "<script id=\"" + OFFLINE_PAYLOAD_ID + "\" type=\"application/json\">" + payload + "</script>",
    "<script>" + input.js + "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

/** "11 月 21 日 14:03", local time, for the banner at the top of the file. */
function stampOf(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (date.getMonth() + 1) + " 月 " + date.getDate() + " 日 " + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

/**
 * The one line at the top of the offline file.
 *
 * It exists to stop the quiet lie of a stale copy: a file made three weeks ago
 * looks exactly like one made this morning, and the person reviewing from it has
 * no way to tell that the vault has moved on.
 */
export function offlineBannerLine(input: { generatedAt: number; cards: number; lists: number }): string {
  const when = input.generatedAt > 0 ? stampOf(input.generatedAt) : "未知时间";
  return "离线文件 · 生成于 " + when + " · 收录 " + input.cards + " 张卡"
    + (input.lists > 0 ? " / " + input.lists + " 个卡列表" : "");
}

/**
 * Read the payload back inside the standalone page.
 *
 * A corrupt payload must not throw at boot: the page then shows the normal
 * home screen and whatever the API does, which is a clearer failure than a
 * blank document.
 */
export function parseOfflinePayload(text: string): OfflineSnapshot | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<OfflineSnapshot> | null;
    if (!parsed || typeof parsed !== "object") return null;
    const pack = parsed.pack;
    if (!pack || typeof pack !== "object" || !Array.isArray(pack.cards)) return null;
    return {
      pack,
      dashboard: (parsed.dashboard ?? null) as OfflineSnapshot["dashboard"],
      lists: Array.isArray(parsed.lists) ? parsed.lists : [],
      listCards: parsed.listCards && typeof parsed.listCards === "object" ? parsed.listCards : {},
      skippedAssets: typeof parsed.skippedAssets === "number" ? parsed.skippedAssets : 0,
      generatedAt: typeof parsed.generatedAt === "number" ? parsed.generatedAt : 0,
    };
  } catch {
    return null;
  }
}
