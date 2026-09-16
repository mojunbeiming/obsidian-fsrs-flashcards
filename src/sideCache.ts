/**
 * Reading a card's current text out of its note.
 *
 * Card text is never copied into the plugin's own state: the note is the single
 * source of truth, so an edit shows up in the next review with no rescan and
 * there is exactly one writer for the file.
 *
 * The cost of that choice is a file read per card, so results are cached by
 * (path, mtime). Keying on the mtime rather than a time-to-live is what makes
 * the cache *correct* as well as fast: an edit always misses, because the mtime
 * moved, and no staleness window exists at all.
 */

import type { App, TFile } from "obsidian";
import { parseCards } from "./cards";
import type { Card } from "../sdk/src/types";

interface CacheEntry {
  mtime: number;
  sides: { front: string; back: string } | null;
}

const cache = new Map<string, CacheEntry>();

/**
 * The card's two sides as they currently read in the note, or null when the
 * note is gone.
 *
 * Null is a normal answer, not an error: a card can outlive its note (that is
 * what `orphaned` records), and the caller shows "the source is missing" rather
 * than failing.
 */
export async function getSides(
  app: App,
  card: Card,
  marker: string,
  clozeEnabled: boolean,
): Promise<{ front: string; back: string } | null> {
  const file = app.vault.getAbstractFileByPath(card.file);
  if (!file || !("stat" in file)) return null;
  const mtime = (file as TFile).stat.mtime;
  const cached = cache.get(card.file);
  if (cached && cached.mtime === mtime) return cached.sides;

  let text: string;
  try {
    text = await app.vault.cachedRead(file as TFile);
  } catch {
    // A read failure is "unknown", not "empty": falling back to the stored
    // preview keeps the card readable instead of showing it as blank.
    return null;
  }
  const sides = sidesFor(text, card, marker, clozeEnabled);
  cache.set(card.file, { mtime, sides });
  return sides;
}

/** Drop one file's cached text. Used when a note is deleted or renamed. */
export function invalidate(path: string): void {
  cache.delete(path);
}

/**
 * Re-parse the note and pick out this card.
 *
 * Re-parsing rather than splitting on the marker reuses the one implementation
 * of the card syntax, so what the reader sees is by construction what the
 * scanner saw. Splitting by hand here would be a second, quietly divergent
 * parser -- and the divergence would show up as an answer that does not match
 * the question.
 */
function sidesFor(
  text: string,
  card: Card,
  marker: string,
  clozeEnabled: boolean,
): { front: string; back: string } | null {
  const parsed = parseCards(text, { path: card.file, marker, cloze: clozeEnabled });
  const match = parsed.find((entry) => entry.id === card.id);
  if (match) return { front: match.front, back: match.back };
  // The id changed (the card's text was edited without a block id). Fall back
  // to the line the card was last seen on, so an edit does not make the answer
  // vanish from the pane mid-session.
  for (const line of text.split(/\r?\n/)) {
    if (card.block && line.includes(`^${card.block}`)) {
      const fallback = parseCards(line, { path: card.file, marker, cloze: clozeEnabled })[0];
      if (fallback) return { front: fallback.front, back: fallback.back };
    }
  }
  if (card.preview) {
    const line = text.split(/\r?\n/).find((entry) => entry.includes(card.preview as string));
    if (line) {
      const fallback = parseCards(line, { path: card.file, marker, cloze: clozeEnabled })[0];
      if (fallback) return { front: fallback.front, back: fallback.back };
    }
  }
  return null;
}