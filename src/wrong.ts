/**
 * The wrong-answer list, derived rather than stored.
 *
 * There is no "wrong cards" collection on disk, and that is deliberate. The
 * review log already records every answer with its rating, so the list is a
 * query over history rather than a second copy of the truth that can drift away
 * from it. This is the same decision `block.ts` makes for the activity summary,
 * and for the same reason: a cache of "which cards are problems" would need
 * invalidating on every undo, every import, and every hand-edited file.
 *
 * The one thing that *is* stored is the two per-card counters the query needs
 * cheaply (`wrongCount`, `correctStreak`) plus `dismissed`. Those are on the
 * card, not in a side table, so a card and its standing travel together.
 */

import type { Card, ReviewEntry } from "../sdk/src/types";

/** How long a wrong answer keeps a card on the list. */
export const DEFAULT_LOOKBACK_DAYS = 60;
/** Consecutive correct answers that retire a card from the list. */
export const DEFAULT_CLEAR_STREAK = 2;
/** Longest recorded answer kept in the log, in characters. */
export const RESPONSE_LIMIT = 300;

export interface WrongOptions {
  lookbackDays: number;
  clearStreak: number;
  /** Cards the user has taken off the list by hand. */
  dismissed?: Iterable<string>;
}

export const DEFAULT_WRONG_OPTIONS: WrongOptions = {
  lookbackDays: DEFAULT_LOOKBACK_DAYS,
  clearStreak: DEFAULT_CLEAR_STREAK,
};

/** One card on the list, with the evidence that put it there. */
export interface WrongEntry {
  card: Card;
  /** Every wrong answer inside the window, oldest first. */
  attempts: ReviewEntry[];
  /** How many times this card has been answered wrongly, ever. */
  totalWrong: number;
  /** The most recent wrong answer, for the "you picked C" line. */
  lastWrong: ReviewEntry | null;
  /** The most recent wrong answer that carries what the user actually wrote. */
  lastResponse: string | null;
}

/**
 * Days between two civil days, both `YYYY-MM-DD`.
 *
 * Compared as whole days rather than instants so a card missed at 23:00 and
 * reviewed at 00:30 counts as one day apart, not zero.
 */
export function daysBetweenDays(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return Number.NaN;
  return Math.round((end - start) / 86400000);
}

/**
 * The cards worth drilling, newest mistake first.
 *
 * Ordering is by *when it went wrong*, not by how often: a card missed this
 * morning is the one whose explanation is still in the user's head, while a
 * card missed twenty times over two months is by now either learned or not
 * worth the slot. Ties fall back to the id so a rebuild is stable.
 */
export function wrongCards(
  cards: Iterable<Card>,
  reviews: Iterable<ReviewEntry>,
  options: WrongOptions,
  today: string,
): WrongEntry[] {
  const byCard = new Map<string, ReviewEntry[]>();
  for (const entry of reviews) {
    if (entry.undone) continue;
    const list = byCard.get(entry.cardId);
    if (list) list.push(entry);
    else byCard.set(entry.cardId, [entry]);
  }

  const dismissed = new Set(options.dismissed ?? []);
  const out: WrongEntry[] = [];

  for (const card of cards) {
    if (dismissed.has(card.id) || card.dismissed) continue;
    const history = byCard.get(card.id);
    if (!history || !history.length) continue;

    const wrong = history.filter((entry) => entry.rating === 1 && inWindow(entry.day, today, options.lookbackDays));
    if (!wrong.length) continue;

    const totalWrong = history.filter((entry) => entry.rating === 1).length;
    const streak = card.correctStreak ?? trailingCorrect(history);
    // A threshold of zero disables automatic clearing rather than clearing
    // everything: `streak >= 0` is always true, so the check has to be skipped
    // rather than compared. "Never retire a card on its own" is a coherent
    // preference, and it must not read as "retire every card".
    if (options.clearStreak > 0 && streak >= options.clearStreak) continue;

    const lastWrong = wrong[wrong.length - 1];
    const withResponse = [...wrong].reverse().find((entry) => (entry.response ?? "").trim().length > 0);
    out.push({
      card,
      attempts: wrong,
      totalWrong,
      lastWrong,
      lastResponse: withResponse?.response ?? null,
    });
  }

  out.sort((a, b) => {
    const left = a.lastWrong?.reviewedAt ?? "";
    const right = b.lastWrong?.reviewedAt ?? "";
    if (left !== right) return left < right ? 1 : -1; // newest first
    return a.card.id < b.card.id ? -1 : a.card.id > b.card.id ? 1 : 0;
  });
  return out;
}

function inWindow(day: string, today: string, lookbackDays: number): boolean {
  const delta = daysBetweenDays(day, today);
  if (!Number.isFinite(delta)) return false;
  // A negative delta means the entry is dated after "today", which happens when
  // the clock moved backwards or a file was edited by hand. Counting it is
  // safer than dropping it: the alternative is a card that silently vanishes
  // from the list because its own history looks impossible.
  return delta <= lookbackDays;
}

/** Correct answers at the tail of the history, stopping at the first mistake. */
export function trailingCorrect(history: ReviewEntry[]): number {
  let streak = 0;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].rating === 1) break;
    streak += 1;
  }
  return streak;
}

/** Totals for the panel header. */
export interface WrongSummary {
  cards: number;
  /** Wrong answers counted once each, across every card on the list. */
  attempts: number;
  /** The most recent wrong answer, or null when the list is empty. */
  latest: string | null;
}

export function wrongSummary(entries: WrongEntry[]): WrongSummary {
  let attempts = 0;
  let latest: string | null = null;
  for (const entry of entries) {
    attempts += entry.attempts.length;
    const at = entry.lastWrong?.reviewedAt ?? null;
    if (at && (latest === null || at > latest)) latest = at;
  }
  return { cards: entries.length, attempts, latest };
}

/**
 * What to store as an answer's `response`.
 *
 * Truncated rather than dropped: the first few words are what makes the wrong
 * list actionable ("you wrote 资本家占有 every time"), and a wall of text is not.
 */
export function clipResponse(text: string | undefined): string | undefined {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return undefined;
  return trimmed.length <= RESPONSE_LIMIT ? trimmed : `${trimmed.slice(0, RESPONSE_LIMIT - 1)}…`;
}

/** The ids the sprint studies. A stable order, so the drill does not reshuffle. */
export function sprintIds(entries: WrongEntry[]): string[] {
  return entries.map((entry) => entry.card.id);
}
