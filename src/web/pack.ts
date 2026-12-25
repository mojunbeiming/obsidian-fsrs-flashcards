/**
 * The offline pack: what a phone downloads before the computer is switched off.
 *
 * The pack is a *snapshot*, not a second copy of the schedule. It carries the
 * cards that are due now, already rendered to HTML, plus the little bit of
 * grading data each kind needs so the phone can say "right or wrong" without a
 * server. The schedule itself is still computed on the desktop: an offline
 * answer is recorded as an event with its own timestamp, and replaying that
 * event through the same FSRS code at the same instant is what gives the card
 * its interval.
 *
 * Everything in this file is pure. The rendering lives in service.ts and the
 * bytes on disk in the browser; these are the shapes and the arithmetic that
 * both sides have to agree on, and they are tested without a vault.
 */

import type { CardContent } from "../../sdk/src/types";
import type { Rating } from "../../sdk/src/fsrs";
import type { AnswerRule, RatioRule } from "../question";
import type {
  WebBlankField,
  WebCounts,
  WebDeckCount,
  WebOption,
  WebReveal,
  WebTasks,
} from "./protocol";

/** One card of the pack: everything the review loop needs while offline. */
export interface WebPackCard {
  id: string;
  deck: string;
  kind: string;
  tags: string[];
  promptHtml: string;
  bodyHtml: string;
  options: WebOption[] | null;
  multi: boolean;
  blanks: WebBlankField[] | null;
  inlineBlank: boolean;
  trueFalse: boolean;
  canAutoGrade: boolean;
  /**
   * The card's own grading data, including the correct options.
   *
   * This is the one place the answer travels to the phone on purpose: an
   * offline choice question cannot be judged without it. It is only ever
   * served to a paired device over the LAN and only stored in that device's
   * own IndexedDB, which is the same trust boundary the card text already
   * crosses.
   */
  content: CardContent;
  reveal: WebReveal;
}

export interface WebPack {
  packId: string;
  generatedAt: number;
  serverVersion: string;
  deck: string;
  rule: AnswerRule;
  ratios: { blank: RatioRule; short: RatioRule };
  ratings: { correctRating: Rating; wrongRating: Rating };
  counts: WebCounts;
  /** What this download was cut from, and how many cards the scope matched. */
  scope: WebPackScope;
  scopeLabel: string;
  totalMatched: number;
  today: { answered: number; goal: number };
  series: { day: string; reviews: number; correct: number; accuracy: number; deltaS: number }[];
  decks: WebDeckCount[];
  cards: WebPackCard[];
  tasks: WebTasks;
  /** Vault-relative image paths the pack's HTML points at, for precaching. */
  assets: string[];
  /** Bytes the browser is expected to store, so the user can choose a size. */
  estimatedBytes: number;
}

/**
 * What a pack download was cut from.
 *
 * The phone offers "everything", "one deck", "one saved list", "one card" and
 * "the filter I am looking at". The scope travels with the pack so the device
 * can label what it stored without being told twice.
 */
export type WebPackScope = "all" | "deck" | "list" | "card" | "filter";

export interface WebPackRequest {
  scope: WebPackScope;
  deck: string;
  listId?: string;
  cardId?: string;
  q?: string;
  state?: string;
  kind?: string;
  tag?: string;
  sort?: string;
  /** Undefined means the server's default page size. */
  limit?: number;
}

/**
 * The ceiling on one download.
 *
 * 200 was a phone-page convenience number; a person who wants the whole vault
 * offline needs thousands. The limit is now the guard against a runaway
 * request, not the shape of the feature, and the browser is told the estimated
 * size before it starts.
 */
export const MAX_PACK_CARDS = 5000;
export const DEFAULT_PACK_CARDS = 120;

/** Clamp the requested card count into a range the LAN server will serve. */
export function asPackLimit(value: unknown, fallback = DEFAULT_PACK_CARDS): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  if (rounded < 1) return 1;
  return Math.min(MAX_PACK_CARDS, rounded);
}

/** Normalise a requested scope; an unknown one falls back to the deck filter. */
export function asPackScope(value: unknown): WebPackScope {
  return value === "all" || value === "list" || value === "card" || value === "filter" || value === "deck"
    ? value
    : "deck";
}

const ASSET_SRC = /\/api\/asset\?path=([^"'&<>\s]+)/g;

/** Every asset path one HTML string points at, decoded and de-duplicated. */
export function assetPathsOf(html: string, into: Set<string>): void {
  if (!html) return;
  ASSET_SRC.lastIndex = 0;
  let match: RegExpExecArray | null = ASSET_SRC.exec(html);
  while (match) {
    try {
      into.add(decodeURIComponent(match[1]));
    } catch {
      // A malformed escape is a broken link, not a crash: the browser will show
      // the same broken image it would have shown online.
    }
    match = ASSET_SRC.exec(html);
  }
}

/** The precache list for a set of cards, in a stable order. */
export function assetPathsOfPack(cards: readonly WebPackCard[]): string[] {
  const paths = new Set<string>();
  for (const card of cards) {
    assetPathsOf(card.promptHtml, paths);
    assetPathsOf(card.bodyHtml, paths);
    assetPathsOf(card.reveal.answerHtml, paths);
    assetPathsOf(card.reveal.explanationHtml, paths);
    assetPathsOf(card.reveal.extraHtml, paths);
    for (const block of card.reveal.explanationBlocks ?? []) {
      assetPathsOf(block.html, paths);
      for (const item of block.items ?? []) assetPathsOf(item, paths);
    }
  }
  return [...paths].sort();
}

/** A short, stable id for the pack: the card order plus when it was cut. */
export function packIdOf(cardIds: readonly string[], generatedAt: number): string {
  let hash = 0x811c9dc5;
  const feed = (text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  for (const id of cardIds) feed(id + "|");
  feed(String(generatedAt));
  return "p" + hash.toString(16).padStart(8, "0") + "-" + cardIds.length;
}

/** A rough byte estimate, so "download 120 cards" is not an unknown size. */
export function estimatePackBytes(cards: readonly WebPackCard[], assetCount: number): number {
  let bytes = 2048;
  for (const card of cards) {
    bytes += (card.promptHtml.length + card.bodyHtml.length + card.reveal.answerHtml.length
      + card.reveal.explanationHtml.length + card.reveal.extraHtml.length) * 2 + 512;
    for (const block of card.reveal.explanationBlocks ?? []) {
      bytes += (block.html.length + (block.items ?? []).reduce((sum, item) => sum + item.length, 0)) * 2;
    }
  }
  // An average illustration once encoded; deliberately generous, because a
  // number that is too low is what makes a download feel like a failure.
  return bytes + assetCount * 96 * 1024;
}
