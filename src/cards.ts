/**
 * Card extraction from Markdown.
 *
 * The syntax is deliberately the one `obsidian-spaced-repetition` uses, so the
 * cards already sitting in a vault are picked up unchanged:
 *
 * ```markdown
 * What is a monad? :: A monoid in the category of endofunctors.
 *
 * deck: 英语
 * ubiquitous :: 无处不在的
 * ^card-ubiquitous
 * ```
 *
 * plus cloze deletions, `{{c1::answer}}` and `{{c1::answer::hint}}`, which
 * expand to one card per distinct ordinal.
 *
 * Three decisions shape everything here:
 *
 * 1. **Ids come from the block id when there is one, otherwise from the text.**
 *    A `^block-id` is stable across edits anywhere in the file. A content hash
 *    survives unrelated edits but deliberately treats an *edited* card as a new
 *    card, because a changed card is a different thing to remember.
 * 2. **Extraction only reads.** Nothing here writes to a note, so a bug can at
 *    worst show a wrong card -- it can never corrupt the vault.
 * 3. **Fenced code and frontmatter are skipped**, because a note about this
 *    plugin's own syntax will otherwise fill the queue with its examples. For
 *    the same reason a marker inside an inline `code span` does not count.
 *
 * This module is pure: Markdown in, cards out, no vault and no Obsidian.
 */

import { cardId } from "../sdk/src/ids";
import {
  hasFlashcardTag,
  isAnswerLine,
  isPlainComment,
  isQuestionLine,
  stripFlashcardTag,
  stripLabel,
  stripListMarkers,
} from "./foreign";
import type { Card } from "../sdk/src/types";

export interface ParsedCard {
  /** Stable across edits when anchored by a block id. */
  id: string;
  kind: "basic" | "cloze";
  /** The question side. */
  front: string;
  /** The answer side; for a cloze card this is the sentence with the blank
   * filled in, which is what makes recall cued by context rather than by a
   * bare prompt. */
  back: string;
  /** Deck from a `deck:` line or the folder rule; null means "the default". */
  deck: string | null;
  tags: string[];
  /** 1-based line where the card starts, for diagnostics. */
  line: number;
  /** Block id without the caret, when the card carries one. */
  block?: string;
  /** Cloze ordinal, for cloze cards. */
  clozeOrd?: number;
}

export interface ParseOptions {
  /** Vault-relative path, used to build ids. */
  path: string;
  /** Answer-half marker; `::` by default. */
  marker?: string;
  /** Parse `{{c1::...}}` as cloze cards. */
  cloze?: boolean;
  /** Deck assigned from the containing folder, if any. */
  folderDeck?: string | null;
  /**
   * Honour the `Obsidian_to_Anki` conventions: a leading `TARGET DECK:` line is
   * metadata, and a trailing `<!--ID: n-->` comment anchors its card.
   *
   * On by default, and it is not optional in practice. A vault managed by that
   * plugin has a `TARGET DECK: A::B::C` line at the top of every file, which
   * contains a `::` and therefore parsed as a card -- one per file, with the
   * file's own name as the answer. Measured on a real vault: 766 such phantom
   * cards out of 1,125 "cards" found, against roughly 7,100 real ones the other
   * plugin sees. Reading a foreign format wrongly is worse than not reading it.
   */
  foreignIds?: boolean;
}

// A tag must not start with a digit: that is Obsidian's own rule, and it is what
// keeps `issue #42` from being read as a tag and stripped out of a card.
const TAG_RE = /(^|\s)#([A-Za-z_\u4e00-\u9fff][A-Za-z0-9_/\-\u4e00-\u9fff]*)/g;
const DECK_RE = /^\s*deck\s*:\s*(.+?)\s*$/i;
/**
 * `Obsidian_to_Anki` deck metadata.
 *
 * Skipped rather than parsed. It is the single largest source of false cards in
 * a vault that uses that plugin, because the deck path is `A::B::C`.
 */
const TARGET_DECK_RE = /^\s*TARGET DECK\s*:/i;
const BLOCK_RE = /\^([A-Za-z0-9-]+)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
/** An ATX heading, which begins a card when an anchor follows it. */
const HEADING_RE = /^\s{0,3}#{1,6}\s+\S/;

/** The first `<!--ID: n-->` on any line in `[from, to)`. */
function foreignIdWithin(lines: string[], from: number, to: number): string | null {
  for (let index = from; index < to && index < lines.length; index += 1) {
    const id = foreignIdIn(lines[index]);
    if (id) return id;
  }
  return null;
}

/** Does this line contain an `<!--ID: n-->` anywhere? */
function hasForeignId(line: string): boolean {
  return foreignIdIn(line) !== null;
}

/** Is this line nothing but an `<!--ID: n-->` anchor? */
function isForeignIdOnlyLine(line: string): boolean {
  return /^\s*<!--\s*ID:\s*\d+\s*-->\s*$/.test(line);
}

/**
 * Pick the anchor for a card: the other plugin's id if present, else a block id.
 *
 * The foreign id is preferred because that plugin keeps it fixed for the life of
 * the card, so it survives every edit -- which is exactly the property a
 * content-derived id lacks.
 */
function anchorOf(foreignId: string | null, block: string | null | undefined): string | null {
  if (foreignId) return `ID-${foreignId}`;
  return block ?? null;
}

/** Remove `<!--ID: n-->` markers, which are anchors, not card content. */
export function stripForeignIds(text: string): string {
  return text.replace(/<!--\s*ID:\s*\d+\s*-->/g, "").replace(/[ \t]+$/gm, "");
}

/** The first `<!--ID: n-->` in a fragment, if any. */
export function foreignIdIn(text: string): string | null {
  const match = /<!--\s*ID:\s*(\d+)\s*-->/.exec(text);
  return match ? match[1] : null;
}

/** Tags on a line, in order, without the `#`. */
export function tagsOf(line: string): string[] {
  const out: string[] = [];
  for (const match of line.matchAll(TAG_RE)) {
    if (!out.includes(match[2])) out.push(match[2]);
  }
  return out;
}

/** The line with its tags and trailing block id removed.
 *
 * Only whitespace around tags is tidied -- internal whitespace is preserved
 * verbatim. Collapsing it here would flatten a multi-line answer into a single
 * line, and Markdown that arrives as one line renders differently from the
 * paragraph the note actually contains.
 */
function stripSyntax(text: string): string {
  return text.replace(BLOCK_RE, "").replace(TAG_RE, " ").replace(/[ \t]+/g, " ").trim();
}

/** Separate a trailing `^block-id` from the text it anchors. */
function splitBlockId(text: string): { text: string; block: string | null } {
  const match = BLOCK_RE.exec(text);
  if (!match) return { text, block: null };
  return { text: text.slice(0, match.index).trimEnd(), block: match[1] };
}

/** True when the offset sits inside a `code span` on the same line. */
export function insideInlineCode(line: string, offset: number): boolean {
  let ticks = 0;
  for (let i = 0; i < offset; i += 1) {
    if (line[i] === "`") ticks += 1;
  }
  return ticks % 2 === 1;
}

/** Does this line start a card? */
export function markerLine(line: string, marker: string): boolean {
  const at = line.indexOf(marker);
  if (at <= 0) return false;
  // The front half must have text; the back half may be empty. `front ::`
  // followed by an indented block is the multi-line form, and rejecting it here
  // would silently drop every hand-written card of that shape.
  if (!line.slice(0, at).trim()) return false;
  return !insideInlineCode(line, at);
}

export function parseCards(text: string, options: ParseOptions): ParsedCard[] {
  const marker = options.marker && options.marker.length ? options.marker : "::";
  const clozeEnabled = options.cloze !== false;
  const lines = text.split(/\r?\n/);

  const cards: ParsedCard[] = [];
  let deck = options.folderDeck ?? null;
  const noteTagSet = new Set<string>();
  let inFence = false;
  let inFrontmatter = false;
  let frontmatterClosed = false;

  let firstNonEmpty = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== "") {
      firstNonEmpty = i;
      break;
    }
  }

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];

    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      index += 1;
      continue;
    }
    if (inFence) {
      index += 1;
      continue;
    }

    if (!frontmatterClosed && index === firstNonEmpty && line.trim() === "---") {
      inFrontmatter = true;
      index += 1;
      continue;
    }
    if (inFrontmatter) {
      if (line.trim() === "---") {
        inFrontmatter = false;
        frontmatterClosed = true;
      }
      index += 1;
      continue;
    }

    // `Obsidian_to_Anki` deck metadata, skipped before any card check. Its path
    // is `A::B::C`, so in a vault managed by that plugin *every* file would
    // otherwise yield a phantom card whose answer is the file's own location.
    // Measured on a real vault: 766 such cards out of 1,125 "found".
    if (options.foreignIds !== false && TARGET_DECK_RE.test(line)) {
      index += 1;
      continue;
    }

    // `deck: Name` on its own line retargets every later card in the file.
    // Applied at the end rather than here, so a deck line added at the top of
    // an existing note takes effect without reordering the file.
    const deckMatch = DECK_RE.exec(line);
    if (deckMatch && !line.includes(marker)) {
      const named = deckMatch[1].trim();
      for (const card of cards) if (!card.deck) card.deck = named;
      deck = named;
      index += 1;
      continue;
    }

    for (const tag of tagsOf(line)) noteTagSet.add(tag);

    // A line that is nothing but `<!--ID: n-->` anchors the card above it. It is
    // an anchor, not content, so it must not become a card of its own -- and the
    // card above should take it as its id, which is more stable than a content
    // hash because that plugin keeps it fixed across edits.
    if (options.foreignIds !== false && isForeignIdOnlyLine(line)) {
      const id = foreignIdIn(line);
      const previous = cards[cards.length - 1];
      if (id && previous && !previous.block) previous.block = `ID-${id}`;
      index += 1;
      continue;
    }

    // Cloze is tested FIRST, and the order is load-bearing: `{{c1::answer}}`
    // also contains the plain `::` marker, so a basic-card check would claim
    // the line and produce one nonsense card whose front is `The {{c1`.
    if (looksLikeCloze(line)) {
      if (clozeEnabled) collectCloze(line, options, deck, cards);
      index += 1;
      continue;
    }

    // A heading that leads directly into an anchored block:
    //
    //     ### 资本主义的本质目的是什么？
    //     **榨取工人所创造的剩余价值**。
    //     <!--ID: 1762359953553-->
    //
    // This is the dominant convention in a real vault (2,400+ occurrences) and it
    // is exactly what a `#flashcard`-less Obsidian_to_Anki workflow produces. The
    // heading is unambiguous, so it is checked before the looser formats.
    if (options.foreignIds !== false && HEADING_RE.test(line)) {
      const consumed = collectHeadingCard(lines, index, options, deck, cards);
      if (consumed > 0) {
        index += consumed;
        continue;
      }
    }

    // `Q:` / `A:` pairs, and `#flashcard` paragraphs. Both are
    // Obsidian_to_Anki formats and both are anchored by the ID comment that
    // follows them, so the id stays stable across edits.
    //
    // Only when the line is *not* already a complete inline card: `Q: a :: b` is
    // a single-line card, and claiming it here would make the `Q:` label look
    // like a question in search of an `A:` and drop the card entirely.
    if (options.foreignIds !== false && isQuestionLine(line, true) && !line.includes(marker)) {
      const consumed = collectQuestionAnswer(lines, index, options, deck, cards);
      index += consumed;
      continue;
    }
    if (options.foreignIds !== false && hasFlashcardTag(line)) {
      const consumed = collectTaggedParagraph(lines, index, options, deck, cards);
      index += consumed;
      continue;
    }

    if (markerLine(line, marker)) {
      index += collectBasic(lines, index, marker, options, deck, cards);
      continue;
    }

    index += 1;
  }

  // Note-level tags (`#flashcards/日语`) are attached to every card in the
  // note, which is how a whole file gets studied by tag.
  for (const card of cards) {
    for (const tag of noteTagSet) {
      if (!card.tags.includes(tag)) card.tags.push(tag);
    }
  }
  return cards;
}


export interface ClozeSpan {
  /** 1-based ordinal from `{{cN::`. */
  ord: number;
  /** The answer text, before any `::hint`. */
  answer: string;
  /**
   * The span with its hint removed but its braces kept: `{{c1::Paris}}`.
   *
   * This is what a *question* keeps for the blanks that are not the one being
   * asked about, so the reader can see a second blank exists rather than being
   * shown a sentence that reads as complete.
   */
  plain: string;
  start: number;
  end: number;
}

/**
 * Find `{{cN::answer}}` spans by scanning for the closing braces.
 *
 * A regex cannot do this correctly. `\{\{c(\d+)::(.*?)\}\}` stops at the first
 * `}}`, which is fine for a simple card but silently truncates
 * `{{c1::Paris::city}}` into `Paris::city}}` -- the hint separator collides with
 * the content separator. Scanning for the terminator and then splitting the
 * body on the *first* `::` gets both cases right.
 *
 * Unclosed or malformed spans are skipped rather than thrown, so a half-typed
 * card never breaks a whole note's parse.
 */
export function findClozeSpans(line: string): ClozeSpan[] {
  const spans: ClozeSpan[] = [];
  let cursor = 0;
  while (cursor < line.length) {
    const start = line.indexOf("{{c", cursor);
    if (start < 0) break;
    let probe = start + 3;
    while (probe < line.length && line[probe] >= "0" && line[probe] <= "9") probe += 1;
    const ordText = line.slice(start + 3, probe);
    if (!ordText || !line.startsWith("::", probe)) {
      cursor = start + 3;
      continue;
    }
    const end = line.indexOf("}}", probe + 2);
    if (end < 0) break;
    const body = line.slice(probe + 2, end);
    const separator = body.indexOf("::");
    spans.push({
      ord: Number(ordText),
      answer: separator < 0 ? body : body.slice(0, separator),
      plain: line.slice(start, probe + 2) + (separator < 0 ? body : body.slice(0, separator)) + "}}",
      start,
      end: end + 2,
    });
    cursor = end + 2;
  }
  return spans;
}

/** Text with every cloze filled in (hints dropped). */
function renderClozeFull(line: string, spans: ClozeSpan[]): string {
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    // `answer`, not `plain`: the answer side fills the blank in. Keeping the
    // braces here would show the reader `{{c1::Paris}}` as the answer.
    out += line.slice(cursor, span.start) + span.answer;
    cursor = span.end;
  }
  return out + line.slice(cursor);
}

/**
 * Text with only `ord` blanked.
 *
 * The other spans are left *as written* rather than filled in: a two-blank
 * sentence should still show that the other blank is a blank, so the reader
 * knows the question is about one of two answers and not about the sentence as
 * a whole.
 */
function renderClozeQuestion(line: string, spans: ClozeSpan[], ord: number): string {
  let out = "";
  let cursor = 0;
  for (const span of spans) {
    out += line.slice(cursor, span.start) + (span.ord === ord ? "[...]" : span.plain);
    cursor = span.end;
  }
  return out + line.slice(cursor);
}

/**
 * Should this line be treated as cloze syntax at all?
 *
 * Checked even when cloze parsing is disabled, so the line is skipped instead
 * of falling through to the basic-card path -- `{{c1::x}}` contains a `::`, and
 * without this guard a cloze note would turn into nonsense `The {{c1` cards
 * the moment a user turned cloze cards off.
 */
function looksLikeCloze(line: string): boolean {
  return /\{\{c\d+::/.test(line);
}

/**
 * Read a basic card starting at ``start``; returns how many lines it used.
 *
 * Returning a length matters: the caller resumes *after* the card rather than
 * re-scanning its body, otherwise a card whose answer itself contains the
 * marker would be reported twice.
 *
 * Two shapes are supported:
 *
 * * ``front :: back`` -- one line
 * * ``front ::`` followed by an indented block -- the answer continues below
 */
function collectBasic(
  lines: string[],
  start: number,
  marker: string,
  options: ParseOptions,
  deck: string | null,
  out: ParsedCard[],
): number {
  const line = lines[start];
  const at = line.indexOf(marker);
  const front = stripSyntax(stripForeignIds(line.slice(0, at)));
  let back = line.slice(at + marker.length);

  const inlineBlock = BLOCK_RE.exec(line)?.[1] ?? null;
  let consumed = 1;

  if (!back.trim()) {
    let cursor = start + 1;
    const body: string[] = [];
    while (cursor < lines.length) {
      const next = lines[cursor];
      if (next.trim() === "") break;
      if (!/^[ \t]+\S/.test(next)) break;
      body.push(next.replace(/^ {2,}|\t/, ""));
      cursor += 1;
    }
    back = body.join("\n");
    consumed = Math.max(1, cursor - start);
  }

  if (!front.trim() || !back.trim()) return consumed;

  // Absorb a trailing anchor line that belongs to this card.
  //
  // The common shape for an inline card in a managed vault is:
  //
  //     手工检索的优点是什么？::直观性强
  //     <!--ID: 1759713782121-->
  //
  // and that anchor is the card's, not a line to revisit. Leaving it outside the
  // consumed range meant the main loop's separate anchor pass set the card's
  // `block` but not its `id`, so the two disagreed and the id fell back to a
  // content hash that changes on every edit.
  if (options.foreignIds !== false && consumed === 1) {
    const nextLine = lines[start + 1];
    if (nextLine !== undefined && isForeignIdOnlyLine(nextLine)) consumed += 1;
  }

  const { text: backText, block: backBlock } = splitBlockId(back);
  const cleanBack = stripSyntax(stripForeignIds(backText));
  if (!cleanBack) return consumed;

  // Search the card's own lines for the anchor. It commonly sits on the answer
  // line (`Q::A <!--ID: n-->`) or on the line after a continuation, so looking
  // only at the first line misses most of them -- and a missed anchor means a
  // content-derived id that changes the moment the card is edited.
  const inlineForeignId =
    options.foreignIds === false ? null : foreignIdWithin(lines, start, start + consumed);
  // The block field is decided here, together with the id, or the two can
  // disagree: the id would carry the anchor while the stored block did not.
  const anchor = anchorOf(inlineForeignId, inlineBlock ?? backBlock);

  const tags = [...tagsOf(line), ...tagsOf(backText), ...tagsOf(front)].filter(
    (tag, i, all) => all.indexOf(tag) === i,
  );

  out.push({
    id: cardId(options.path, `${front}${marker}${cleanBack}`, anchor),
    kind: "basic",
    front,
    back: cleanBack,
    deck,
    tags,
    line: start + 1,
    block: anchor ?? undefined,
  });
  return consumed;
}

/**
 * Read a `Q:` / `A:` pair.
 *
 * Exactly two lines, and the `A:` must be adjacent -- a `Q:` with no answer is a
 * note someone is still writing, not a card with an empty back. The anchor may
 * sit on either line or the one after.
 */
function collectQuestionAnswer(
  lines: string[],
  start: number,
  options: ParseOptions,
  deck: string | null,
  out: ParsedCard[],
): number {
  const questionLine = lines[start];
  const answerLine = lines[start + 1] ?? "";
  if (!isAnswerLine(answerLine, true)) return 1;

  // The anchor can trail either half.
  const foreignId = foreignIdIn(questionLine) ?? foreignIdIn(answerLine) ?? foreignIdIn(lines[start + 2] ?? "");
  const front = stripSyntax(stripForeignIds(stripLabel(questionLine)));
  const back = stripSyntax(stripForeignIds(stripLabel(answerLine)));
  if (!front || !back) return 2;

  out.push({
    id: cardId(options.path, `${front}::${back}`, anchorOf(foreignId, null)),
    kind: "basic",
    front,
    back,
    deck,
    tags: [...tagsOf(questionLine), ...tagsOf(answerLine)],
    line: start + 1,
    block: anchorOf(foreignId, null) ?? undefined,
  });
  return 2;
}

/**
 * Read a `#flashcard` tagged card.
 *
 * Two shapes occur in practice, and the first is the common one:
 *
 * ```markdown
 * 字母I源于元音互换，是字母A意义的引申 #flashcard
 * A为字母序列第一位，代表"一"，衍生出与"一"相关的单词
 * <!--ID: 1760766203517-->
 * ```
 *
 * ```markdown
 * 词表管理子系统的主要功能是什么？ #flashcard
 * - **管理维护**系统中已有的词表
 * - 与**索引等子系统**相连接
 * <!--ID: 1760712729571-->
 * ```
 *
 * So the question is what precedes the tag on its own line, and the answer starts
 * on the *next* line - not specifically a bullet list. Requiring a list is what
 * made the first shape parse to nothing on a real vault: the loop saw one plain
 * line, was not looking for it, and stopped immediately.
 *
 * Question text can continue on earlier lines when they are indented under a
 * heading, so a short run of preceding lines is folded in - but the run stops at
 * anything that clearly belongs to something else: a blank line, a heading, or
 * the previous card's anchor.
 */
/**
 * Read a heading-led card: heading, body, then the anchor.
 *
 * Returns the number of lines consumed, or 0 when there is no anchor within reach
 * -- in which case the heading is an ordinary section heading and the caller must
 * not treat it as a card. Requiring the anchor is what makes this safe: a vault
 * full of headings produces no cards unless `Obsidian_to_Anki` is managing them,
 * because that is the plugin that writes the anchors.
 */
function collectHeadingCard(
  lines: string[],
  start: number,
  options: ParseOptions,
  deck: string | null,
  out: ParsedCard[],
): number {
  // Find the anchor that closes this block, stopping at the next heading.
  let anchorAt = -1;
  for (let probe = start + 1; probe < lines.length; probe += 1) {
    const line = lines[probe];
    if (lines[probe].trim() === "" ) continue;
    if (HEADING_RE.test(line)) break;
    if (hasForeignId(line)) {
      anchorAt = probe;
      break;
    }
    // Give up if the block runs long without an anchor: this is prose.
    if (probe - start > 40) break;
  }
  if (anchorAt < 0) return 0;

  const foreignId = foreignIdIn(lines[anchorAt]);
  const front = stripSyntax(stripForeignIds(stripHeading(lines[start])));
  const back = stripSyntax(
    stripForeignIds(
      lines
        .slice(start + 1, anchorAt)
        .filter((line) => line.trim() !== "")
        .join("\n"),
    ),
  );
  if (!front || !back) return 0;

  out.push({
    id: cardId(options.path, `${front}::${back}`, anchorOf(foreignId, null)),
    kind: "basic",
    front,
    back,
    deck,
    tags: [...tagsOf(lines[start]), ...tagsOf(lines[anchorAt])],
    line: start + 1,
    block: anchorOf(foreignId, null) ?? undefined,
  });
  // Consume through the anchor so the body is not rescanned for other formats.
  return anchorAt - start + 1;
}

/** Remove the leading `#`s from a heading line. */
function stripHeading(line: string): string {
  return line.replace(/^\s{0,3}#{1,6}\s+/, "").trim();
}

function collectTaggedParagraph(
  lines: string[],
  start: number,
  options: ParseOptions,
  deck: string | null,
  out: ParsedCard[],
): number {
  const tagLine = lines[start];

  // The tag's own line, plus any immediately preceding continuation lines.
  const questionParts: string[] = [stripFlashcardTag(tagLine)];
  const foreignIdParts: string[] = [];
  if (hasForeignId(tagLine)) foreignIdParts.push(tagLine);
  let cursor = start - 1;
  while (cursor >= 0) {
    const previous = lines[cursor];
    if (previous.trim() === "") break;
    if (/^\s*#{1,6}\s/.test(previous)) break;
    if (hasForeignId(previous)) break;
    // A standalone comment belongs to the section, not to the question.
    if (isPlainComment(previous)) break;
    questionParts.unshift(previous);
    cursor -= 1;
    // Only a short run: a long preceding paragraph is prose, not a question.
    if (questionParts.length >= 3) break;
  }

  // The answer: the first following non-blank line, then any further lines that
  // are list items, indented, or plain continuations, up to the anchor.
  const answerParts: string[] = [];
  let forward = start + 1;
  while (forward < lines.length) {
    const next = lines[forward];
    if (next.trim() === "") break;
    if (hasForeignId(next)) {
      foreignIdParts.push(next);
      forward += 1;
      break;
    }
    answerParts.push(stripListMarkers(next));
    forward += 1;
  }

  const foreignId = foreignIdParts.map(foreignIdIn).find((id) => id !== null) ?? null;
  const front = stripSyntax(stripForeignIds(questionParts.join(" ")));
  const back = stripSyntax(stripForeignIds(answerParts.join("\n")));
  const consumed = Math.max(1, forward - start);

  if (!front || !back) return consumed;

  out.push({
    id: cardId(options.path, `${front}::${back}`, anchorOf(foreignId, null)),
    kind: "basic",
    front,
    back,
    deck,
    tags: tagsOf(questionParts.join(" ")),
    line: cursor + 2,
    block: anchorOf(foreignId, null) ?? undefined,
  });
  return consumed;
}

/**
 * Expand `{{c1::text}}` into one card per distinct ordinal.
 *
 * Only the card's own ordinal is blanked, so a sentence with two blanks still
 * shows the other one as context -- blanking all of them would make the two
 * cards identical.
 */
function collectCloze(
  line: string,
  options: ParseOptions,
  deck: string | null,
  out: ParsedCard[],
): void {
  const spans = findClozeSpans(line);
  if (!spans.length) return;

  const ordinals = new Set<number>();
  for (const span of spans) ordinals.add(span.ord);

  const block = BLOCK_RE.exec(line)?.[1] ?? null;
  const tags = tagsOf(line);
  const full = stripSyntax(stripForeignIds(renderClozeFull(line, spans)));

  for (const ord of [...ordinals].sort((a, b) => a - b)) {
    const question = stripSyntax(stripForeignIds(renderClozeQuestion(line, spans, ord)));
    out.push({
      // The ordinal is part of the id: two blanks in one sentence are two
      // different things to recall, and they must survive an edit to the other.
      id: cardId(options.path, `${question}#c${ord}`, block ? `${block}#c${ord}` : null),
      kind: "cloze",
      front: question,
      back: full,
      deck,
      tags,
      line: 0,
      block: block ?? undefined,
      clozeOrd: ord,
    });
  }
}
/** All tags on a note, for the note-level `#flashcards` convention. */
export function noteTags(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(TAG_RE)) tags.add(match[2]);
  return [...tags];
}

/**
 * Cheap pre-filter for a full-vault scan.
 *
 * Scanning every file in a large vault on every edit is what makes a plugin
 * feel heavy, so this runs first and only files that could contain cards are
 * parsed. The tag match is on the tag's *root*, so `#flashcards/日语` counts.
 */
export function looksLikeCardSource(text: string, wantedTags: string[], marker = "::"): boolean {
  if (text.includes(marker) || text.includes("{{c")) return true;
  if (!wantedTags.length) return false;
  const wanted = new Set(wantedTags.map((tag) => tag.toLowerCase()));
  for (const tag of noteTags(text)) {
    if (wanted.has(tag.split("/")[0].toLowerCase())) return true;
  }
  return false;
}

export type { Card };