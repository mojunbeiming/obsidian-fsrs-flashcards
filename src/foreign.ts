/**
 * The `Obsidian_to_Anki` card formats, as additions to the plain `::` syntax.
 *
 * Reader beware: this is a *foreign* format, and getting it wrong is worse than
 * not supporting it. Measured on a real vault of 894 notes, the plugin's own
 * metadata line (`TARGET DECK: A::B::C`) produced 766 phantom cards from 1,125
 * "found", while the formats below hold most of the ~7,100 real cards. So the
 * rules here are written to be conservative: a card needs an explicit marker
 * (`Q:` with a matching `A:`, or a `#flashcard` tag), never just a coincidence
 * of punctuation.
 *
 * The mechanisms are in `cards.ts`; this module owns only the recognition.
 */

/** A `Q:` line, which begins a two-line question/answer pair. */
export function isQuestionLine(line: string, enabled: boolean): boolean {
  if (!enabled) return false;
  return /^\s*Q:\s*\S/.test(line);
}

/** The `A:` line that completes a `Q:`. */
export function isAnswerLine(line: string, enabled: boolean): boolean {
  if (!enabled) return false;
  return /^\s*A:\s*\S/.test(line);
}

/** Strip the `Q:` / `A:` label from a line's text. */
export function stripLabel(line: string): string {
  return line.replace(/^\s*[QA]:\s*/, "").trim();
}

/**
 * A paragraph-style card: the question is the text before a `#flashcard` tag,
 * the answer is what follows it.
 *
 * Recognised by the tag rather than by shape, because "some text, then some
 * more text" matches almost everything in a note.
 */
export function hasFlashcardTag(line: string): boolean {
  return /(^|\s)#flashcard\b/.test(line);
}

/** Remove the `#flashcard` tag itself, which is a marker rather than content. */
export function stripFlashcardTag(line: string): string {
  return line.replace(/(^|\s)#flashcard\b/g, " ").replace(/[ \t]+/g, " ").trimEnd();
}

/** Leading list markers and blockquote marks on an answer line. */
export function stripListMarkers(line: string): string {
  return line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\s*>\s?/, "").trim();
}

/**
 * A whole-line HTML comment, e.g. `<!-- 章节概述 -->`.
 *
 * A note to the reader rather than card content. Folding one into a question puts
 * markup in the prompt -- which is what happened to a real card whose section
 * carried `<!-- 章节概述 -->` on the line above its `Q:`.
 *
 * `<!--ID: n-->` is excluded: that is an anchor and is handled separately.
 */
export function isPlainComment(line: string): boolean {
  const trimmed = line.trim();
  if (!/^<!--[\s\S]*-->$/.test(trimmed)) return false;
  return !/^<!--\s*ID:\s*\d+\s*-->$/.test(trimmed);
}