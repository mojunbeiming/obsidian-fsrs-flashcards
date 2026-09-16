/**
 * This plugin's implementation of the shared contract.
 *
 * Everything a *different* plugin may rely on lives here, so the surface is
 * auditable in one place. Two rules for anything added to this object:
 *
 * * it must not expose internal objects (no `store`, no `Map`), because a
 *   consumer would then depend on this plugin's internals and both would have
 *   to change together; and
 * * every method must work when the vault is empty, mid-scan, or has never been
 *   scanned, because those are all normal states rather than failures.
 *
 * `goals()` is the one answer here that is not read out of the review log: in
 * this plugin a deck **is** the goal -- "review the 考研英语::词根词缀 deck" is
 * what a user means by one -- so the goal list is the deck list.
 */

import {
  API_VERSION,
  type DayActivitySummary,
  type FlashcardsApi,
  type GoalSummary,
  type NewCardInput,
  type StreakSummary,
} from "../sdk/src/api";
import { dailyActivity } from "../sdk/src/stats";
import { addDays, dayOfInstant } from "../sdk/src/clock";
import { streakFrom } from "../sdk/src/heat";
import { deckNames } from "./vault";
import type SfcFlashcards from "./main";

export function buildApi(plugin: SfcFlashcards): FlashcardsApi {
  return {
    version: API_VERSION,

    async openStudy(deckId?: string): Promise<void> {
      if (deckId !== undefined) {
        plugin.store.updateSettings({ deckFilter: deckId });
      }
      await plugin.activateStudyView();
    },

    async studyCard(cardId: string): Promise<void> {
      await plugin.activateStudyView();
      plugin.studyCardNow(cardId);
    },

    async listDecks() {
      const day = dayOfInstant(Date.now());
      return deckNames(plugin.store.allCards).map((name) => ({
        id: name,
        name,
        counts: plugin.deckCounts(name, day),
      }));
    },

    async addCard(input: NewCardInput): Promise<{ id: string }> {
      return plugin.createCard(input);
    },

    /**
     * Per-day review activity, gaps filled with zeroes.
     *
     * Gaps are filled *here* rather than by the caller so every consumer sees
     * the same thing: the heatmap draws a full year without having to reason
     * about missing days, which is where heat calendars usually go off by one.
     *
     * `goals` is deliberately **omitted** rather than set to an empty array. The
     * rows come from `dailyActivity()`, which folds every deck's reviews for one
     * day into the same bucket, so by the time a row exists there is no single
     * deck left to attribute it to. Naming one would be a lie about a day the
     * user may have studied five decks on, and an empty array would be a
     * different lie still: the contract reads an absent field as "no per-goal
     * breakdown here", which is exactly this plugin's situation. The per-deck
     * grids are drawn from `goals()` instead, over the day totals the caller
     * already has.
     */
    async reviewActivity(range: { start: string; end: string }): Promise<DayActivitySummary[]> {
      const filter = plugin.store.settings.deckFilter.trim();
      const decks = filter ? filter.split(",").map((part) => part.trim()).filter(Boolean) : [];
      const reviews = decks.length
        ? plugin.store.reviews.filter((entry) => decks.includes(entry.deck))
        : plugin.store.reviews;
      // No `goals` key: see the note above -- these totals are deck-agnostic.
      return dailyActivity(reviews, range.start, range.end).map((row) => ({
        day: row.day,
        cards: row.cards,
        newCards: row.newCards,
        lapses: row.lapses,
        minutes: row.minutes,
        todosDone: 0,
      }));
    },

    async streak(): Promise<StreakSummary> {
      const today = dayOfInstant(Date.now());
      const active = new Set<string>();
      for (const entry of plugin.store.reviews) {
        if (!entry.undone) active.add(entry.day);
      }
      return streakFrom([...active], today);
    },

    /**
     * The decks, as the goals a per-deck heat grid is drawn for.
     *
     * A deck **is** the goal: "review the 考研英语::词根词缀 deck" is what a user
     * means by one, so inventing a second entity for it would only create
     * something to keep in step with the deck list. The id is the deck name
     * because that is what a review entry records, which is what lets a caller
     * line a grid up with the days that deck was actually studied.
     *
     * `cadence` is empty and honestly so: a deck has no schedule of its own.
     * Copying a due count in here would look like one.
     */
    async goals(): Promise<GoalSummary[]> {
      return deckNames(plugin.store.allCards).map((name) => ({
        id: name,
        title: name,
        cadence: "",
        recurring: true,
      }));
    },

    /**
     * The card id for a note position, so another plugin can link to a card
     * without knowing how ids are built. The same inputs produce the id the
     * scanner will produce, which is the whole point of routing it through
     * here instead of letting a caller reconstruct it.
     */
    cardIdFor(path: string, text: string, blockId?: string | null): string | null {
      if (!path || !text) return null;
      const parsed = plugin.parseSingleCard(path, text, blockId ?? null);
      return parsed;
    },
  };
}

export { addDays };