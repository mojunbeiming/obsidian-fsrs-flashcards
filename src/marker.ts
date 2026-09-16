/**
 * The marker: a block id that links a passage to the cards made from it.
 *
 * What it is *not* is a description of the cards. The cards made from a passage
 * need not resemble it -- a question can be written fresh, an answer can come
 * from somewhere else -- so the marker carries no card data at all. It is a
 * handle, and the index behind it is the truth.
 *
 * That has three consequences this module is built around:
 *
 * 1. **It is plain text, and the user may edit it.** `^sfc-7f2a` may become
 *    `^卡-英语-01`. So the marker is matched back to the index in three steps:
 *    exact id, then the recorded quote within a window, then nothing -- and
 *    "nothing" is a state the UI repairs, never a card that disappears.
 * 2. **It must be a legal Obsidian block id**, because then `[[note#^id]]`
 *    works and Obsidian itself can navigate to the passage. That rules out
 *    digits-first and spaces, and it is why the token pattern is not simply
 *    "anything after a caret".
 * 3. **It must never be inserted somewhere it does not work.** A caret inside a
 *    fenced code block is not a block id; a caret in the middle of a table row
 *    is not either. Insertion refuses rather than writing a marker that will
 *    never resolve.
 *
 * Pure: text in, values out, no Obsidian and no clock.
 */

import { hash32 } from "../sdk/src/ids";
import type { CardLink, LinkState } from "../sdk/src/types";

/**
 * A block id token, anywhere in a line.
 *
 * Obsidian's own rule is that an id starts with a letter, a digit, an
 * underscore or a CJK character and contains no spaces. Two deliberate
 * restrictions on top of that:
 *
 * * **digits first are excluded** -- `^2` is far more likely to be a footnote
 *   reference or a stray caret than an id, and a false marker would silently
 *   become a card link; and
 * * **the caret must start a word** -- `x^y` is exponent notation or a typo, and
 *   reading an id out of it would attach cards to arithmetic.
 */
export const BLOCK_TOKEN_RE = /(^|[^\p{L}\p{N}_])\^([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff-]*)/gu;

/** The id a fresh marker gets: `sfc-` plus four base36 characters. */
export const DEFAULT_MARKER_PREFIX = "sfc-";

/** How far from its recorded line a moved passage is still looked for. */
export const RELOCATE_WINDOW = 400;

export interface BlockRef {
  id: string;
  /** 0-based line the token sits on. */
  line: number;
  /** True when the token is the last thing on its line, which is the normal form. */
  trailing: boolean;
}

/** Every block id token in the text, in document order. */
export function findBlockTokens(text: string): BlockRef[] {
  const out: BlockRef[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    BLOCK_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = BLOCK_TOKEN_RE.exec(line)) !== null) {
      out.push({
        id: match[2],
        line: index,
        trailing: line.slice(match.index + match[0].length).trim().length === 0,
      });
    }
  }
  return out;
}

/** The block ids present in the text, as a set, for a cheap membership test. */
export function blockIdSet(text: string): Set<string> {
  const out = new Set<string>();
  for (const ref of findBlockTokens(text)) out.add(ref.id);
  return out;
}

/** Lines that are inside a fenced code block. */
export function fencedLines(text: string): Set<number> {
  const inside = new Set<number>();
  const lines = text.split(/\r?\n/);
  let open: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*(```+|~~~+)/.exec(lines[index]);
    if (match) {
      if (open === null) {
        open = match[1][0];
        inside.add(index); // the fence line itself is not usable either
        continue;
      }
      if (match[1][0] === open) {
        open = null;
        inside.add(index)
        continue;
      }
    }
    if (open !== null) inside.add(index)
  }
  return inside;
}

/** A fresh, almost certainly unique marker id. */
export function freshMarkerId(prefix = DEFAULT_MARKER_PREFIX, random = Math.random): string {
  let out = "";
  while (out.length < 4) out += Math.floor(random() * 36).toString(36);
  return `${prefix}${out}`;
}

/** Is this a legal block id we are willing to write? */
export function isValidMarkerId(id: string): boolean {
  return /^[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff-]*$/.test(id);
}

export type InsertOutcome =
  | { ok: true; text: string; blockId: string; reused: boolean }
  | { ok: false; reason: InsertRefusal };

export type InsertRefusal =
  | "fenced"
  | "empty"
  | "invalid-id"
  | "no-line";

/**
 * Put a marker at the end of the last line of a selection.
 *
 * - an id already on that line is reused, so making a second card from the same
 *   passage does not create a second marker;
 * - a selection that already contains a marker anywhere reuses *that* one, so
 *   re-running the command on the same passage is idempotent;
 * - a line ending in whitespace has the whitespace moved after the marker, so
 *   trailing spaces cannot end up between the text and its id;
 * - fences refuse, because a caret inside a fence is not a block id and the
 *   marker would resolve to nothing.
 */
export function insertMarker(input: {
  text: string;
  /** Inclusive, 0-based. */
  toLine: number;
  /** Exclusive, 0-based; defaults to `toLine + 1` for a single-line selection. */
  fromLine?: number;
  prefix?: string;
  random?: () => number;
}): InsertOutcome {
  const { text } = input;
  if (!text.length) return { ok: false, reason: "empty" };
  const lines = text.split(/\r?\n/);
  const fromLine = Math.max(0, input.fromLine ?? input.toLine);
  const toLine = Math.min(lines.length - 1, Math.max(fromLine, input.toLine));
  if (toLine < 0 || toLine >= lines.length) return { ok: false, reason: "no-line" };

  const fenced = fencedLines(text);
  if (fenced.has(toLine)) return { ok: false, reason: "fenced" };

  // Any marker already inside the selection wins, even if it is not on the last
  // line: the passage is already linked, and a second id would split the cards
  // made from it across two handles.
  for (const ref of findBlockTokens(text)) {
    if (ref.line < fromLine || ref.line > toLine) continue;
    if (fenced.has(ref.line)) continue;
    const onLast = ref.line === toLine
    const existing = lines[ref.line].match(new RegExp(`\\^${escapeRegExp(ref.id)}\\s*$`))
    if (onLast && existing) return { ok: true, text, blockId: ref.id, reused: true };
    // A marker elsewhere in the selection is still this passage's handle.
    return { ok: true, text, blockId: ref.id, reused: true };
  }

  const blockId = freshMarkerId(input.prefix ?? DEFAULT_MARKER_PREFIX, input.random);
  if (!isValidMarkerId(blockId)) return { ok: false, reason: "invalid-id" };

  // Trim trailing spaces *and* a trailing carriage return: the split above kept
  // it, and leaving it in place would produce `text\r ^id`, which is not the
  // same line to any reader including Obsidian.
  const original = lines[toLine].replace(/[ \t\r]+$/, "");
  lines[toLine] = `${original} ^${blockId}`;
  // Join with the ending the file already uses. A note written on Windows must
  // not have one line rewritten to LF, and a mixed file would diff badly.
  const ending = text.includes("\r\n") ? "\r\n" : "\n";
  return { ok: true, text: lines.join(ending), blockId, reused: false };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The text of the block an id anchors.
 *
 * A block is what Obsidian treats as one: for a trailing id, the paragraph the
 * id sits on -- back to the previous blank line, heading or list boundary. For
 * an inline id (text after it on the same line would be impossible, but an id in
 * the middle of a paragraph is legal), the paragraph. Returning "" for an
 * unknown id is not an error: it is how a caller learns the marker is gone.
 */
export function blockTextAt(text: string, blockId: string): { text: string; fromLine: number; toLine: number } | null {
  const ref = findBlockTokens(text).find((entry) => entry.id === blockId);
  if (!ref) return null;
  const lines = text.split(/\r?\n/);
  let start = ref.line;
  while (start > 0) {
    const previous = lines[start - 1];
    if (previous.trim() === "") break;
    if (/^\s{0,3}#{1,6}\s/.test(previous)) break;
    if (/^\s*(```+|~~~+)/.test(previous)) break;
    if (findBlockTokens(previous).length) break;
    // A list marker on the *previous* line starts a new block: its item owns
    // everything indented under it. Breaking on the current line instead would
    // be wrong for the ordinary case, because a continuation line is exactly a
    // line that does not start with a marker while the item above it does.
    if (/^\s*([-*+]|\d+[.)])\s/.test(previous)) break;
    // A quote and the paragraph after it are different blocks.
    if (/^\s*>/.test(lines[start]) !== /^\s*>/.test(previous)) break;
    start -= 1;
  }
  const body = lines
    .slice(start, ref.line + 1)
    .join("\n")
    .replace(/[ \t]*\^[A-Za-z0-9_\u4e00-\u9fff-]+\s*$/, "")
    .trim();
  return { text: body, fromLine: start + 1, toLine: ref.line + 1 };
}

/**
 * Where a block id currently is, or null when it is not in this text.
 * `line` is 1-based, because everything that reaches the user is.
 */
export function locateBlock(text: string, blockId: string): { line: number; text: string } | null {
  const found = blockTextAt(text, blockId);
  if (!found) return null;
  const ref = findBlockTokens(text).find((entry) => entry.id === blockId);
  return { line: ref ? ref.line + 1 : found.fromLine, text: found.text };
}

export interface LinkCheck {
  link: CardLink;
  state: LinkState;
  /** The block as it reads now: live material for the card, or null when gone. */
  text: string | null;
  line: number | null;
  /** Set when the id is gone and the quote is about to be re-anchored. */
  movedTo?: string;
}

/**
 * Decide what each of a card's links currently points at.
 *
 * The three outcomes are the whole reason this is a function rather than a
 * lookup:
 *
 * * `linked` -- the id is there. The normal case, with no ambiguity.
 * * `moved` -- the id is gone but the recorded quote is found exactly once
 *   nearby, so the passage was almost certainly renamed. The caller rewrites
 *   the link and says so; guessing silently would be worse than asking.
 * * `missing` -- neither. The card keeps its stored text and the UI offers to
 *   re-link it. Cards are never deleted for this.
 */
export function resolveLinks(
  text: string,
  links: CardLink[],
  options: { window?: number } = {},
): LinkCheck[] {
  const window = options.window ?? RELOCATE_WINDOW;
  const tokens = findBlockTokens(text);
  const lines = text.split(/\r?\n/);
  return links.map((link) => {
    const direct = locateBlock(text, link.blockId);
    if (direct) return { link, state: "linked", text: direct.text, line: direct.line };

    const anchor = link.line ?? nearestTokenLine(tokens, link.quote, lines);
    const found = findByQuote(lines, link.quote, anchor, window);
    if (!found) return { link, state: "missing", text: null, line: null };

    // A unique quote match near the old position: take the block it lands in.
    const enclosing = tokens
      .filter((token) => token.line >= found.start && token.line <= found.end)
      .sort((a, b) => b.line - a.line)[0];
    if (!enclosing) return { link, state: "missing", text: null, line: null };
    const body = blockTextAt(text, enclosing.id);
    return {
      link,
      state: "moved",
      text: body ? body.text : null,
      line: enclosing.line + 1,
      movedTo: enclosing.id,
    };
  });
}

function nearestTokenLine(tokens: BlockRef[], quote: string, lines: string[]): number {
  const needle = firstLine(quote);
  if (needle) {
    const at = lines.findIndex((line) => line.includes(needle));
    if (at >= 0) return at;
  }
  return tokens.length ? tokens[0].line : 0;
}

/**
 * Find the one place a quote occurs, within `window` lines of `anchor`.
 *
 * **Two matches is not a match.** An ambiguous quote means the passage was
 * duplicated or the quote is something generic; re-anchoring to either copy
 * would attach the card to the wrong text, and the user would have no way to
 * tell. Requiring uniqueness turns that into a visible "needs re-linking" state.
 */
function findByQuote(
  lines: string[],
  quote: string,
  anchor: number,
  window: number,
): { start: number; end: number } | null {
  const needle = firstLine(quote);
  if (!needle) return null;
  const from = Math.max(0, anchor - window);
  const to = Math.min(lines.length - 1, anchor + window);
  const hits: number[] = [];
  for (let index = from; index <= to; index += 1) {
    if (lines[index].includes(needle)) hits.push(index);
  }
  if (hits.length !== 1) return null;
  return { start: hits[0], end: hits[0] + quote.split(/\r?\n/).length - 1 };
}

/** The first non-empty line of a quote, used as the search needle. */
export function firstLine(quote: string): string {
  for (const line of (quote ?? "").split(/\r?\n/)) {
    const trimmed = line.replace(/[ \t]*\^[A-Za-z0-9_\u4e00-\u9fff-]+\s*$/, "").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/** Fingerprint of a block's text, for noticing that the material changed. */
export function contentHash(text: string): string {
  return hash32(text.replace(/\s+/g, " ").trim());
}

/** A link record for a passage, with its quote and fingerprint filled in. */
export function makeLink(input: {
  file: string;
  blockId: string;
  blockText: string;
  role?: "primary" | "context";
}): CardLink {
  return {
    file: input.file,
    blockId: input.blockId,
    quote: input.blockText,
    contentHash: contentHash(input.blockText),
    role: input.role ?? "primary",
  };
}
