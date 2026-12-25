/**
 * The flashcards state: what is known about every card, plus the review log.
 *
 * Shape of the persistence, and why:
 *
 * * ``data.json`` holds settings, deck overrides, card scheduling state and
 *   per-day check-in notes. It is written whole and atomically, because it has
 *   to be read whole anyway when the plugin loads.
 * * ``reviews.jsonl`` is append-only. Answering a card appends one line, which
 *   is O(1) rather than O(size of history), and a crash can at worst lose the
 *   last line. Every statistic is derived from this log, so there is no counter
 *   that can drift away from the truth.
 *
 * The filesystem is injected, not imported, which is what lets the whole store
 * be tested without Obsidian or a disk.
 */

import {
  DebouncedWriter,
  appendRecord,
  readLines,
  readSnapshot,
  writeSnapshot,
  type FsShim,
} from "../sdk/src/persist";
import type { Card, CardList, LinkState, QueueEdits, ReviewEntry } from "../sdk/src/types";
import { isReasonCode, type ReasonEntry } from "../sdk/src/reasons";
import { randomId } from "../sdk/src/ids";
import {
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  mergeSettings,
  type FlashcardData,
  type FlashcardSettings,
} from "./settings";
import { trailingCorrect } from "./wrong";
import { addCards, moveCard, moveCardTo, newCardList, normalizeListName, pruneList, removeCards, reorderManual } from "./cardLists";
import { retargetDeck } from "./deckTree";

/** The key a block is indexed under. NUL cannot occur in a path. */
export function blockKey(file: string, blockId: string): string {
  return `${file}\u0000${blockId}`;
}

/**
 * Bring a card written by v0.1 up to the v0.2 shape.
 *
 * Returns null when there is nothing to do, so the caller can count the real
 * migrations rather than the number of cards loaded.
 *
 * Only *missing* fields are filled in. Nothing is deleted and nothing already
 * present is overwritten: a card may have been written by a newer version, or
 * edited by hand, and "upgrading" is not a licence to rewrite what is there.
 * The old `kind` stays, because the legacy reader still uses it and because
 * removing it would make the migration lossy in the direction that matters.
 */
export function migrateCard(card: Card): Card | null {
  const needsKind = card.questionKind === undefined;
  const needsContent = card.content === undefined;
  if (!needsKind && !needsContent) return null;
  const kind = card.questionKind ?? (card.kind === "cloze" ? "blank" : "recall");
  const content = card.content ?? {
    kind,
    // A migrated card's material IS the line it was parsed from, so `live` is
    // the honest source: there is no separate prompt to fall back on.
    promptSource: "live" as const,
    answer: undefined,
  };
  return { ...card, questionKind: kind, content };
}

export interface LoadReport {
  /** A snapshot had to be moved aside; the path is reported to the user. */
  corruptBackup: string | null;
  corruptError: string | null;
  /** Set when `card-lists.json` could not be parsed and was backed up. */
  cardListsCorruptBackup?: string | null;
  cardListsCorruptError?: string | null;
  /** Cards restored from the snapshot. */
  cards: number;
  /** Review records read from the log. */
  reviews: number;
  /** Review lines that could not be parsed and were skipped. */
  skippedReviewLines: number;
}

export interface StoreOptions {
  fs: FsShim;
  dir: string;
  /** Debounce for the snapshot write, ms. 0 writes through immediately. */
  flushDelayMs?: number;
}

const DATA_FILE = "data.json";
const REVIEWS_FILE = "reviews.jsonl";
const CARD_LISTS_FILE = "card-lists.json";

export class FlashcardStore {
  private readonly fs: FsShim;
  private readonly dir: string;
  private settingsValue: FlashcardSettings = { ...DEFAULT_SETTINGS };
  private cards = new Map<string, Card>();
  private reviewList: ReviewEntry[] = [];
  private reviewsById = new Set<string>();
  private reasonList: ReasonEntry[] = [];
  private cardListList: CardList[] = [];
  private queueEditValue: QueueEdits | null = null;
  /** Set when the list file needs writing on the next flush. */
  private cardListsDirty = false;
  private readonly writer: DebouncedWriter;
  private readonly listeners = new Set<() => void>();
  private lastMtime: number | null = null;
  /** Raised when another window wrote the file behind our back. */
  externalChange = false;
  /** Cards upgraded from the v0.1 shape during the last `load`. */ 
  migrated = 0;
  report: LoadReport = { corruptBackup: null, corruptError: null, cards: 0, reviews: 0, skippedReviewLines: 0 };

  constructor(options: StoreOptions) {
    this.fs = options.fs;
    this.dir = options.dir;
    this.writer = new DebouncedWriter(() => this.writeNow(), options.flushDelayMs ?? 500);
  }

  // -- paths ------------------------------------------------------------
  private path(name: string): string {
    const separator = this.dir.endsWith("/") || this.dir.endsWith("\\") ? "" : "/";
    return `${this.dir}${separator}${name}`;
  }

  get dataPath(): string {
    return this.path(DATA_FILE);
  }

  get reviewsPath(): string {
    return this.path(REVIEWS_FILE);
  }

  get cardListsPath(): string {
    return this.path(CARD_LISTS_FILE);
  }

  /** The review log, read-only for the statistics on the home tab. */
  get reviewEntries(): ReviewEntry[] {
    return this.reviewList;
  }

  // -- lifecycle --------------------------------------------------------
  load(): LoadReport {
    const outcome = readSnapshot<Partial<FlashcardData>>(this.fs, this.dataPath);
    const report: LoadReport = {
      corruptBackup: null,
      corruptError: null,
      cards: 0,
      reviews: 0,
      skippedReviewLines: 0,
    };
    if (outcome.kind === "corrupt") {
      report.corruptBackup = outcome.backup || null;
      report.corruptError = outcome.error;
    }

    const data = outcome.kind === "ok" ? outcome.data : null;
    this.settingsValue = mergeSettings(data?.settings);
    this.cards = new Map();
    if (data?.cards && typeof data.cards === "object") {
      for (const [id, card] of Object.entries(data.cards)) {
        if (card && typeof card === "object") {
          const stored = { ...(card as Card), id };
          // A card written by v0.1 has no question kind and no content. Filling
          // those in here rather than at every read site is what keeps the rest
          // of the code free of "was this card made before v0.2?" branches.
          const migrated = migrateCard(stored);
          if (migrated) this.migrated += 1;
          this.cards.set(id, migrated ?? stored);
        }
      }
    }



    this.reviewList = [];
    this.reviewsById = new Set();
    const rawLines = this.fs.readFile(this.reviewsPath);
    const parsed = readLines<ReviewEntry>(this.fs, this.reviewsPath, { dedupeBy: "id" });
    for (const entry of parsed) {
      if (!entry || typeof entry.id !== "string" || typeof entry.cardId !== "string") continue;
      this.reviewList.push(entry);
      this.reviewsById.add(entry.id);
    }
    if (rawLines) {
      const total = rawLines.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
      report.skippedReviewLines = Math.max(0, total - parsed.length);
    }

    this.reasonList = readLines<ReasonEntry>(this.fs, this.reasonsPath).filter(
      (entry) => entry && typeof entry.reviewId === "string" && isReasonCode(entry.code),
    );

    this.loadCardLists(report);
    this.checkExternalChange();
    report.cards = this.cards.size;
    report.reviews = this.reviewList.length;
    this.lastMtime = this.fs.mtime(this.dataPath);
    this.report = report;
    return report;
  }

  /** Write everything pending. Call on unload and before any risky step. */
  flush(): void {
    this.writer.flush();
  }

  get dirty(): boolean {
    return this.writer.pending;
  }

  /**
   * Re-check whether another window has written the snapshot since we loaded it.
   *
   * This must be called immediately before a write, not just at load: the whole
   * point is to notice a change that arrived *while this window was open*. Two
   * Obsidian windows on the same vault both hold a full copy of the card state
   * in memory, and without this the second one to save silently discards every
   * answer recorded in the first -- with no error and no visible symptom beyond
   * reviews that seem to have reverted.
   *
   * Deliberately a *warning* rather than a merge. Merging card schedules is a
   * genuinely hard problem (which of two divergent stability values wins?) and
   * guessing would corrupt memory state. Telling the user is honest and costs
   * one Notice.
   */
  checkExternalChange(): boolean {
    const mtime = this.fs.mtime(this.dataPath);
    if (this.lastMtime !== null && mtime !== null && mtime > this.lastMtime && !this.writer.pending) {
      this.externalChange = true;
    }
    return this.externalChange;
  }

  private writeNow(): void {
    // Checked here, at the last possible moment before the bytes land. A check
    // performed only at load would miss a change made while this window was open,
    // which is the case that actually loses data.
    if (this.checkExternalChange()) this.mergeExternal();
    const payload: FlashcardData = {
      schemaVersion: SCHEMA_VERSION,
      settings: this.settingsValue,

      cards: Object.fromEntries(this.cards),
    };
    writeSnapshot(this.fs, this.dataPath, payload);
    this.lastMtime = this.fs.mtime(this.dataPath);
    this.externalChange = false;
    if (this.cardListsDirty) {
      writeSnapshot(this.fs, this.cardListsPath, {
        version: 1,
        lists: this.cardListList,
        queue: this.queueEditValue,
      });
      this.cardListsDirty = false;
    }
  }

  /**
   * Fold another window's card state into ours, card by card.
   *
   * v0.1 handled two windows by *warning*: two copies of the whole card state
   * meant the second writer silently discarded the first window's answers, and
   * merging two divergent memory states by guessing looked worse than telling
   * the user. That reasoning still holds for the numbers inside one card -- but
   * it does not hold for the cards themselves. Two windows are almost always
   * answering *different* cards, and taking the whole file from whichever wrote
   * last throws away every answer from the other.
   *
   * So the resolution is per card, and only for cards:
   *
   * * a card present on both sides keeps the version with the later
   *   `updatedAt`; a tie keeps ours, which at least makes the choice stable;
   * * a card only on disk is taken as-is -- it was created in the other window
   *   and we have never seen it;
   * * a card only here is kept too. We cannot tell "deleted there" from "created
   *   here since", and keeping a card the user wanted gone is recoverable while
   *   deleting one they made is not.
   *
   * Settings are deliberately not merged: they change rarely, are edited in one
   * window at a time by hand, and a silent field-level merge would make "I turned
   * that off" depend on which window happened to close last.
   */
  private mergeExternal(): number {
    const outcome = readSnapshot<Partial<FlashcardData>>(this.fs, this.dataPath);
    if (outcome.kind !== "ok" || !outcome.data?.cards) return 0;
    let merged = 0;
    for (const [id, raw] of Object.entries(outcome.data.cards)) {
      if (!raw || typeof raw !== "object") continue;
      const theirs = migrateCard({ ...(raw as Card), id }) ?? { ...(raw as Card), id };
      const ours = this.cards.get(id);
      if (!ours) {
        this.cards.set(id, theirs);
        merged += 1;
        continue;
      }
      if ((theirs.updatedAt ?? "") > (ours.updatedAt ?? "")) {
        this.cards.set(id, theirs);
        merged += 1;
      }
    }
    return merged;
  }

  // -- change notification ----------------------------------------------
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[sfc-flashcards] a change listener threw", error);
      }
    }
  }

  // -- settings ---------------------------------------------------------
  get settings(): FlashcardSettings {
    return this.settingsValue;
  }

  updateSettings(patch: Partial<FlashcardSettings>): void {
    this.settingsValue = { ...this.settingsValue, ...patch };
    this.touch();
  }

  // -- cards ------------------------------------------------------------
  get allCards(): Card[] {
    return [...this.cards.values()];
  }

  card(id: string): Card | null {
    return this.cards.get(id) ?? null;
  }

  reviewCount(): number {
    return this.reviewList.length;
  }

  /**
   * Merge a scan result into the stored state.
   *
   * This is the only place card state is created, and it is written so that a
   * rescan is **idempotent**: existing scheduling state is always preserved and
   * only the descriptive fields (deck, tags, preview) are refreshed. That is
   * what makes it safe to rescan the whole vault on every edit.
   *
   * Cards that were not seen are marked `orphaned` rather than deleted, so a
   * note that is renamed, moved out of the scanned folders, or temporarily
   * unreadable does not silently destroy months of review history.
   */
  syncScan(
    seen: {
      id: string;
      file: string;
      block?: string | null;
      kind: "basic" | "cloze";
      deck: string | null;
      tags: string[];
      preview: string;
      clozeOrd?: number;
    }[],
    options: {
      now: string;
      fullSync: boolean;
      /**
       * The files this scan actually looked at.
       *
       * Required for a partial scan, and the reason is a bug this code shipped
       * with: pruning against `seen` alone means "every card not in the files I
       * just read is gone". A single-file rescan therefore orphaned the entire
       * rest of the collection -- every card from every other note, all at once,
       * with no error. It self-corrected on the next full scan, which is exactly
       * what makes it hard to notice: the damage is real but temporary, and a
       * session in between shows an empty collection.
       */
      files?: string[];
    },
  ): { added: number; updated: number; orphaned: number; restored: number } {
    const seenIds = new Set<string>();
    let added = 0;
    let updated = 0;
    let restored = 0;

    for (const entry of seen) {
      seenIds.add(entry.id);
      const existing = this.cards.get(entry.id);
      if (!existing) {
        this.cards.set(entry.id, {
          id: entry.id,
          file: entry.file,
          block: entry.block ?? undefined,
          kind: entry.kind,
          deck: entry.deck ?? "Default",
          tags: entry.tags,
          state: "new",
          due: options.now,
          learningStep: null,
          stability: 0,
          difficulty: 0,
          reps: 0,
          lapses: 0,
          intervalDays: 0,
          lastReview: null,
          suspended: false,
          buriedDay: null,
          orphaned: false,
          clozeOrd: entry.clozeOrd,
          preview: entry.preview,
          addedAt: options.now,
        });
        added += 1;
        continue;
      }
      // A card that came back (note restored, folder re-included) is revived
      // with its history intact.
      if (existing.orphaned) {
        existing.orphaned = false;
        restored += 1;
      }
      existing.file = entry.file;
      existing.block = entry.block ?? existing.block;
      existing.kind = entry.kind;
      existing.deck = entry.deck ?? existing.deck;
      existing.tags = entry.tags;
      existing.preview = entry.preview;
      updated += 1;
    }

    // Orphaning is scoped to what the scan actually covered.
    //
    // A full sync may prune against everything. A partial sync may only prune
    // cards belonging to the files it read -- anything else was not looked at,
    // and "not looked at" is not the same as "gone". Treating them as the same
    // is what orphaned a whole collection on the first single-file edit.
    const scope = options.fullSync ? null : new Set(options.files ?? []);
    let orphaned = 0;
    for (const card of this.cards.values()) {
      if (seenIds.has(card.id) || card.orphaned) continue;
      if (scope && !scope.has(card.file)) continue;
      card.orphaned = true;
      orphaned += 1;
    }

    if (added || updated || orphaned || restored) this.touch();
    return { added, updated, orphaned, restored };
  }


  /**
   * Mark every card in these files as gone. Used when a note is deleted, which
   * is narrower than a full sync and cannot accidentally orphan the rest of the
   * vault while a scan is still running.
   */
  markFilesOrphaned(files: string[]): number {
    const wanted = new Set(files);
    let count = 0;
    for (const card of this.cards.values()) {
      if (!wanted.has(card.file) || card.orphaned) continue;
      card.orphaned = true;
      count += 1;
    }
    if (count) this.touch();
    return count;
  }

  /** Move a card's file reference, preserving all scheduling state. */
  remapFile(from: string, to: string): number {
    let count = 0;
    for (const card of this.cards.values()) {
      if (card.file !== from) continue;
      card.file = to;
      count += 1;
    }
    if (count) this.touch();
    return count;
  }



  // -- answering --------------------------------------------------------

  /**
   * Apply the result of one answer.
   *
   * The log line is appended **before** the snapshot is scheduled to be
   * written, and it carries the full before/after pair. That ordering is the
   * crash-safety property: if the process dies between the two, the log still
   * records what happened, the snapshot is at worst one card stale, and the
   * next load can reconcile from the log. Deriving every statistic from the log
   * means there is no counter that can drift.
   *
   * `next: null` records the answer **without rescheduling**. That is the
   * wrong-answer sprint with `wrongSprintWrites` off: the drill is real work and
   * belongs in the history, but feeding a burst of same-minute drilling into
   * FSRS would distort the intervals the scheduler is built on. Such an entry
   * deliberately carries no `dueAfter`, so an undo skips over it and restores
   * the schedule the last *scheduled* answer left behind.
   */
  applyReview(input: {
    card: Card;
    entry: Omit<ReviewEntry, "id" | "cardId" | "dueAfter" | "learningStepAfter">;
    next: {
      state: Card["state"];
      due: string;
      learningStep: number | null;
      stability: number;
      difficulty: number;
      intervalDays: number;
    } | null;
  }): ReviewEntry {
    const { card, entry, next } = input;
    const stored = this.cards.get(card.id) ?? card;

    if (next) {
      stored.state = next.state;
      stored.due = next.due;
      stored.learningStep = next.learningStep;
      stored.stability = next.stability;
      stored.difficulty = next.difficulty;
      stored.intervalDays = next.intervalDays;
      stored.lastReview = entry.reviewedAt;
    }
    stored.reps += 1;
    if (entry.rating === 1) {
      stored.lapses += 1;
      stored.wrongCount = (stored.wrongCount ?? 0) + 1;
      // The wrong-answer list retires a card after a run of correct answers, so
      // the run has to be broken here. Any rating other than Again continues it,
      // including Hard: "I got it, slowly" is still getting it.
      stored.correctStreak = 0;
      stored.dismissed = false;
    } else {
      stored.correctStreak = (stored.correctStreak ?? 0) + 1;
    }
    stored.updatedAt = entry.reviewedAt;
    // Answering a card clears a bury issued earlier the same day; otherwise the
    // card would be served and then immediately hidden again.
    stored.buriedDay = null;
    this.cards.set(stored.id, stored);

    const record: ReviewEntry = {
      ...entry,
      id: randomId("r"),
      cardId: stored.id,
      ...(next ? { dueAfter: next.due, learningStepAfter: next.learningStep } : {}),
    };
    this.appendReviewRecord(record);
    this.writer.schedule();
    this.emit();
    return record;
  }

  /**
   * Undo the most recent answer.
   *
   * The entry is *marked* undone rather than removed, and the card is rebuilt
   * from the log rather than from the snapshot. Both choices are about the same
   * thing: the log is the authority, so an undo produces exactly the state the
   * card had before, even if the snapshot was written by an older version of
   * this plugin or edited by hand.
   */
  undoLast(): { undone: boolean; cardId?: string } {
    for (let index = this.reviewList.length - 1; index >= 0; index -= 1) {
      const entry = this.reviewList[index];
      if (entry.undone) continue;

      entry.undone = true;
      const card = this.cards.get(entry.cardId);
      if (card) {
        const earlier = this.previousReviewFor(entry.cardId, entry.id);
        card.state = entry.stateBefore;
        if (earlier) {
          card.due = earlier.dueAfter;
          card.learningStep = earlier.learningStepAfter;
          card.stability = earlier.stabilityAfter;
          card.difficulty = earlier.difficultyAfter;
          card.intervalDays = earlier.intervalAfter;
          card.lastReview = earlier.reviewedAt;
        } else {
          // The undone answer was this card's first, so the card goes back to
          // being unseen. Its due day comes from the *log entry's* day rather
          // than from the wall clock: the entry already records which civil day
          // the answer belonged to, and using it keeps an undo deterministic --
          // identical state in, identical state out, with no dependency on when
          // the undo happens to be pressed.
          card.due = entry.day;
          card.learningStep = null;
          card.stability = 0;
          card.difficulty = 0;
          card.intervalDays = 0;
          card.lastReview = null;
        }
        card.reps = Math.max(0, card.reps - 1);
        if (entry.rating === 1) card.lapses = Math.max(0, card.lapses - 1);
        // The counters behind the wrong-answer list are *derived*, so they are
        // recomputed from the log that is left rather than decremented. An undo
        // already rewrites history; leaving `wrongCount` describing an answer
        // that no longer happened is the same class of lie as leaving `due`
        // describing a review that was taken back. It also fixes a real
        // inconsistency: a sprint entry written log-only moved the counters but
        // not the schedule, so `reps` and `wrongCount` were decremented and
        // incremented respectively for the same event.
        const history = this.reviewList.filter((item) => item.cardId === card.id && !item.undone);
        card.wrongCount = history.filter((item) => item.rating === 1).length;
        card.correctStreak = trailingCorrect(history);
        this.cards.set(card.id, card);
      }

      this.appendReviewRecord(entry);
      this.writer.schedule();
      this.emit();
      return { undone: true, cardId: entry.cardId };
    }
    return { undone: false };
  }

  /**
   * Append a log line and keep the in-memory index in step.
   *
   * The loader dedupes by id, so re-appending an entry (the undo path rewrites
   * the original line with `undone: true`) is safe: the last occurrence wins.
   */
  private appendReviewRecord(entry: ReviewEntry): void {
    this.reviewList.push(entry);
    this.reviewsById.add(entry.id);
    appendRecord(this.fs, this.reviewsPath, entry);
  }

  private previousReviewFor(
    cardId: string,
    excludeId: string,
  ):
    | {
        dueAfter: string;
        learningStepAfter: number | null;
        stabilityAfter: number;
        difficultyAfter: number;
        intervalAfter: number;
        reviewedAt: string;
      }
    | null {
    for (let index = this.reviewList.length - 1; index >= 0; index -= 1) {
      const entry = this.reviewList[index];
      if (entry.cardId !== cardId || entry.id === excludeId || entry.undone) continue;
      if (entry.dueAfter === undefined) continue;
      return {
        dueAfter: entry.dueAfter,
        learningStepAfter: entry.learningStepAfter ?? null,
        stabilityAfter: entry.stability,
        difficultyAfter: entry.difficulty,
        intervalAfter: entry.intervalDays,
        reviewedAt: entry.reviewedAt,
      };
    }
    return null;
  }
  // -- browsing ---------------------------------------------------------
  setSuspended(id: string, suspended: boolean): boolean {
    const card = this.cards.get(id);
    if (!card) return false;
    card.suspended = suspended;
    this.touch();
    return true;
  }

  bury(id: string, day: string): boolean {
    const card = this.cards.get(id);
    if (!card) return false;
    card.buriedDay = day;
    this.touch();
    return true;
  }

  /**
   * Take a card off the wrong-answer list, or put it back.
   *
   * Recorded on the card rather than by rewriting history, because the answers
   * that put it there did happen: an ignore is a statement about the *list*, not
   * about the log. Answering the card wrongly again clears the flag in
   * `applyReview`, so a card cannot be silenced permanently by one click.
   */
  dismiss(id: string, dismissed: boolean): boolean {
    const card = this.cards.get(id);
    if (!card) return false;
    card.dismissed = dismissed;
    this.touch();
    return true;
  }

  // -- authoring --------------------------------------------------------
  /**
   * Create a card from what the studio collected.
   *
   * The id comes from the marker, not from the content: `b:<path>#<blockId>`.
   * That is what makes editing a question keep its schedule, and it is why the
   * same id is produced whether the card was made a second ago or is being
   * re-derived after a re-scan. A card with no marker still needs a unique id,
   * so the caller passes one through `fallbackId`.
   */
  addCard(input: {
    id: string;
    deck: string;
    tags?: string[];
    content: Card["content"];
    links?: Card["links"];
    preview?: string;
    now: string;
    file?: string;
  }): Card {
    if (this.cards.has(input.id)) {
      throw new Error(`卡片 ${input.id} 已经存在。`);
    }
    const card: Card = {
      id: input.id,
      file: input.file ?? input.links?.[0]?.file ?? "",
      block: input.links?.[0]?.blockId,
      kind: input.content?.kind === "blank" ? "cloze" : "basic",
      deck: input.deck,
      tags: input.tags ?? [],
      state: "new",
      due: input.now,
      learningStep: null,
      stability: 0,
      difficulty: 0,
      reps: 0,
      lapses: 0,
      intervalDays: 0,
      lastReview: null,
      suspended: false,
      buriedDay: null,
      orphaned: false,
      preview: input.preview,
      addedAt: input.now,
      questionKind: input.content?.kind,
      content: input.content,
      links: input.links ?? [],
      linkState: input.links?.length ? "linked" : undefined,
      updatedAt: input.now,
    };
    this.cards.set(card.id, card);
    this.touch();
    return card;
  }

  /**
   * Change a card in place, keeping its schedule and its id.
   *
   * Nothing here touches `state`, `due`, `stability` or the counters: editing a
   * question is not evidence about memory, and resetting the schedule because a
   * typo was fixed would throw away months of it.
   */
  updateCard(
    id: string,
    patch: { deck?: string; tags?: string[]; content?: Card["content"]; preview?: string; now: string },
  ): Card | null {
    const card = this.cards.get(id);
    if (!card) return null;
    if (patch.deck !== undefined) card.deck = patch.deck;
    if (patch.tags !== undefined) card.tags = patch.tags;
    if (patch.content !== undefined) {
      card.content = patch.content;
      card.questionKind = patch.content.kind;
    }
    if (patch.preview !== undefined) card.preview = patch.preview;
    card.updatedAt = patch.now;
    this.touch();
    return card;
  }

  /** Remove a card outright. Only called from an explicit user action. */
  removeCard(id: string): boolean {
    if (!this.cards.delete(id)) return false;
    this.pruneCardLists();
    this.touch();
    return true;
  }

  /**
   * Merge cards read from an exported index, replacing what is there by id.
   *
   * **Upsert only: nothing is ever deleted.** A card that exists here but not in
   * the export is kept, because an import cannot tell "the export is newer and
   * this card was deleted there" from "this card was made here afterwards".
   * Keeping a card the user wanted gone is one click to fix; deleting one they
   * made on this machine is not recoverable at all, and the export exists to be
   * the recoverable direction.
   */
  replaceCards(cards: Card[]): number {
    let replaced = 0;
    for (const card of cards) {
      if (!card?.id) continue;
      this.cards.set(card.id, card);
      replaced += 1;
    }
    if (replaced) this.touch();
    return replaced;
  }

  /** Move one card into another deck, keeping its schedule. */
  moveCard(id: string, deck: string, now: string): boolean {
    const card = this.cards.get(id);
    if (!card || !deck) return false;
    if (card.deck === deck) return false;
    card.deck = deck;
    card.updatedAt = now;
    this.touch();
    return true;
  }

  /**
   * Rewrite the deck prefix of every card under a moved deck.
   *
   * `from` and `to` are full paths, and only cards at or below `from` are
   * touched -- `retargetDeck` returns null for the rest, which is what keeps a
   * deck move from being a collection-wide rewrite. Returns how many cards
   * changed so the caller can report a number rather than "done".
   */
  moveDeckCards(from: string, to: string, now: string): number {
    let moved = 0;
    for (const card of this.cards.values()) {
      const next = retargetDeck(card.deck, from, to);
      if (!next || next === card.deck) continue;
      card.deck = next;
      card.updatedAt = now;
      moved += 1;
    }
    if (moved) this.touch();
    return moved;
  }

  /**
   * Write the manual study order, one position per id, starting at 1.
   *
   * Only new cards are ever passed here: a review card's place in the queue is
   * decided by when it is due, so ordering one by hand would be fighting the
   * scheduler. Ids that no longer exist are skipped and simply not counted --
   * the caller reports the real number rather than assuming its list was intact.
   */
  reorderCards(orderedIds: string[], now: string): number {
    let changed = 0;
    let position = 0;
    for (const id of orderedIds) {
      const card = this.cards.get(id);
      if (!card) continue;
      position += 1;
      if (card.position !== position) {
        card.position = position;
        card.updatedAt = now;
        changed += 1;
      }
    }
    if (changed) this.touch();
    return changed;
  }

  /**
   * Anki's "reposition": spread the cards out again on a fixed step.
   *
   * The step exists so that cards can be inserted between two others later
   * without renumbering everything -- with a step of 10, card 20 leaves room for
   * a new card at 15. Renumbering to 1..n (which `reorderCards` does) is fine for
   * a one-off tidy-up and useless as a working arrangement for the same reason.
   */
  repositionCards(ids: string[], start: number, step: number, now: string): number {
    const safeStep = Number.isFinite(step) && step !== 0 ? Math.abs(Math.trunc(step)) : 1;
    const safeStart = Number.isFinite(start) ? Math.max(0, Math.trunc(start)) : 1;
    let changed = 0;
    ids.forEach((id, index) => {
      const card = this.cards.get(id);
      if (!card) return;
      const position = safeStart + index * safeStep;
      if (card.position === position) return;
      card.position = position;
      card.updatedAt = now;
      changed += 1;
    });
    if (changed) this.touch();
    return changed;
  }

  /**
   * Replace a card's links; an empty array detaches it from every note.
   *
   * The marker in the note is deliberately **not** deleted here. One `^block`
   * can be the anchor for several cards, so deleting it to detach one card
   * would silently orphan the others. Callers that know the block is unused
   * can offer that as a separate, explicit action.
   *
   * A stale write is refused rather than applied: `now` older than the card's
   * last update means another view already changed it, and link edits are not
   * worth clobbering a newer content edit for.
   */
  setCardLinks(id: string, links: Card["links"], now: string): Card | null {
    const card = this.cards.get(id);
    if (!card) return null;
    if (card.updatedAt && now < card.updatedAt) return null;
    const cleaned = (links ?? []).filter((link) => link.file && link.blockId);
    return this.rebindCard(id, cleaned, now);
  }

  /** Point a card at a different passage without disturbing its schedule. */
  rebindCard(id: string, links: Card["links"], now: string): Card | null {
    const card = this.cards.get(id);
    if (!card) return null;
    card.links = links ?? [];
    card.file = links?.[0]?.file ?? card.file;
    card.block = links?.[0]?.blockId;
    card.linkState = links?.length ? "linked" : undefined;
    card.updatedAt = now;
    this.touch();
    return card;
  }

  /** Every card filed under one marker, in creation order. */
  cardsForBlock(file: string, blockId: string): Card[] {
    const out: Card[] = [];
    for (const card of this.cards.values()) {
      if (card.links?.some((link) => link.file === file && link.blockId === blockId)) out.push(card);
    }
    return out.sort((a, b) => (a.addedAt ?? "") < (b.addedAt ?? "") ? -1 : 1);
  }

  /** Card ids per `file\u0000blockId`, for the badge count without a scan. */
  blockIndex(): Map<string, string[]> {
    const index = new Map<string, string[]>();
    for (const card of this.cards.values()) {
      for (const link of card.links ?? []) {
        const key = blockKey(link.file, link.blockId);
        const list = index.get(key);
        if (list) list.push(card.id);
        else index.set(key, [card.id]);
      }
    }
    return index;
  }

  /**
   * Record what the last link check found.
   *
   * Kept on the card so the UI can say "the source moved" without re-reading
   * every note, and so a re-scan does not have to be repeated to render a list.
   */
  markLinks(results: { cardId: string; state: LinkState; movedTo?: string; file?: string; quote?: string; contentHash?: string; line?: number }[]): number {
    let changed = 0;
    for (const result of results) {
      const card = this.cards.get(result.cardId);
      if (!card) continue;
      if (card.linkState !== result.state) changed += 1;
      card.linkState = result.state;
      if (result.state === "moved" && result.movedTo && card.links?.length) {
        const primary = card.links.find((link) => link.role === "primary") ?? card.links[0];
        primary.blockId = result.movedTo;
        if (result.quote !== undefined) primary.quote = result.quote;
        if (result.contentHash !== undefined) primary.contentHash = result.contentHash;
        primary.line = result.line;
        card.block = result.movedTo;
        changed += 1;
      } else if (result.state === "linked" && card.links?.length) {
        const primary = card.links.find((link) => link.role === "primary") ?? card.links[0];
        if (result.quote !== undefined) primary.quote = result.quote;
        if (result.contentHash !== undefined) primary.contentHash = result.contentHash;
        primary.line = result.line;
      }
    }
    if (changed) this.touch();
    return changed;
  }

  // -- history access ---------------------------------------------------
  /** Review records, oldest first. */
  get reviews(): ReviewEntry[] {
    return this.reviewList;
  }

  /** Wrong-answer reason labels, oldest first. Append-only, one per answer. */
  get reasons(): ReasonEntry[] {
    return this.reasonList;
  }

  get reasonsPath(): string {
    return this.path("reasons.jsonl");
  }

  /**
   * Record why an answer went wrong.
   *
   * Kept out of reviews.jsonl on purpose: a reason may be added minutes after
   * the answer, and the review log is rewritten by undo. A separate
   * append-only file keeps both operations cheap and keeps the review record a
   * pure record of what the scheduler did.
   */
  recordReason(entry: ReasonEntry): void {
    if (!isReasonCode(entry.code)) return;
    this.reasonList.push(entry);
    appendRecord(this.fs, this.reasonsPath, entry);
  }

  /** Ids of cards answered on a given civil day (undone entries excluded). */
  answeredOn(day: string): Set<string> {
    const ids = new Set<string>();
    for (const entry of this.reviewList) {
      if (entry.day === day && !entry.undone) ids.add(entry.cardId);
    }
    return ids;
  }

  /**
   * Cards that were answered today yet are *still* marked new.
   *
   * Normally this set is empty: answering a new card moves it into the learning
   * ladder, so its state alone already records that it has been introduced.
   * Where it is not empty, the state and the log disagree -- a crash between the
   * two writes, a hand-edited `data.json`, a second window with stale in-memory
   * state -- and serving the card again would both waste the user's time and
   * spend a daily new-card slot on a repeat.
   *
   * This is deliberately narrower than "everything answered today". The daily
   * queue must not exclude a learning card whose step has come back around, nor
   * a review card that fell due later the same day: the learning ladder *is*
   * same-day repetition by design, so filtering those out would stop new cards
   * from ever graduating.
   */
  stillNewToday(day: string): Set<string> {
    const ids = new Set<string>();
    for (const cardId of this.answeredOn(day)) {
      const card = this.cards.get(cardId);
      if (card && card.state === "new") ids.add(cardId);
    }
    return ids;
  }

  // -- card lists --------------------------------------------------------

  get cardLists(): CardList[] {
    return this.cardListList.map((list) => ({ ...list, cardIds: [...list.cardIds] }));
  }

  get queueEdits(): QueueEdits | null {
    return this.queueEditValue ? { ...this.queueEditValue, added: [...this.queueEditValue.added], removed: [...this.queueEditValue.removed], ...(this.queueEditValue.order ? { order: [...this.queueEditValue.order] } : {}) } : null;
  }

  createCardList(name: string, now: string): CardList {
    const list = newCardList(name, now);
    this.cardListList.push(list);
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  updateCardList(
    id: string,
    patch: Partial<Pick<CardList, "name" | "order" | "scope" | "practice" | "pinned" | "cardIds">>,
    now: string,
  ): CardList | null {
    const list = this.cardListList.find((entry) => entry.id === id);
    if (!list) return null;
    if (patch.name !== undefined) list.name = normalizeListName(patch.name);
    if (patch.order !== undefined) list.order = patch.order;
    if (patch.scope !== undefined) list.scope = patch.scope;
    if (patch.practice !== undefined) list.practice = patch.practice;
    if (patch.pinned !== undefined) list.pinned = patch.pinned;
    if (patch.cardIds !== undefined) list.cardIds = [...patch.cardIds];
    list.updatedAt = now;
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  deleteCardList(id: string): boolean {
    const index = this.cardListList.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    this.cardListList.splice(index, 1);
    this.markCardLists();
    return true;
  }

  addCardsToCardList(id: string, cardIds: string[], now: string): CardList | null {
    const list = this.cardListList.find((entry) => entry.id === id);
    if (!list) return null;
    const next = addCards(list, cardIds, now);
    Object.assign(list, next);
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  removeCardsFromCardList(id: string, cardIds: string[], now: string): CardList | null {
    const list = this.cardListList.find((entry) => entry.id === id);
    if (!list) return null;
    const next = removeCards(list, cardIds, now);
    Object.assign(list, next);
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  moveCardInList(id: string, from: number, to: number, now: string): CardList | null {
    const list = this.cardListList.find((entry) => entry.id === id);
    if (!list) return null;
    const next = moveCard(list, from, to, now);
    Object.assign(list, next);
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  /**
   * Move one card to a final index, by id rather than by position.
   *
   * A drag knows which card it picked up, not which index that card was at when
   * the finger went down -- the list can have been re-read in between -- so the
   * id is the stable handle. A manual drag also implies manual order, which is
   * what stops a due/random list from ignoring the drop on its next play.
   */
  moveCardInListTo(id: string, cardId: string, toIndex: number, now: string): CardList | null {
    const list = this.cardListList.find((entry) => entry.id === id);
    if (!list) return null;
    const moved = moveCardTo(list, cardId, toIndex, now);
    Object.assign(list, reorderManual(moved, now));
    this.markCardLists();
    return { ...list, cardIds: [...list.cardIds] };
  }

  /**
   * Reorder the lists themselves; ids that no longer exist are skipped and any
   * list the caller did not mention keeps its relative place at the end.
   *
   * The stored order of `cardLists.lists` is the display order, so this is a
   * whole-array rewrite rather than a new field: a second source of truth would
   * have to be reconciled by every reader.
   */
  reorderCardLists(ids: string[]): CardList[] {
    const remaining = new Map(this.cardListList.map((list) => [list.id, list]));
    const ordered: CardList[] = [];
    for (const id of ids) {
      const list = remaining.get(id);
      if (!list) continue;
      remaining.delete(id);
      ordered.push(list);
    }
    for (const list of this.cardListList) {
      if (remaining.delete(list.id)) ordered.push(list);
    }
    this.cardListList = ordered;
    this.markCardLists();
    return this.cardLists;
  }

  setQueueEdits(edits: QueueEdits | null): void {
    this.queueEditValue = edits;
    this.markCardLists();
  }

  /** Drop ids that no longer exist; returns how many entries were removed. */
  pruneCardLists(): number {
    const known = new Set(this.cards.keys());
    let removed = 0;
    let changed = false;
    for (const list of this.cardListList) {
      const result = pruneList(list, known);
      if (result.removed.length) {
        list.cardIds = result.list.cardIds;
        removed += result.removed.length;
        changed = true;
      }
    }
    if (changed) this.markCardLists();
    return removed;
  }

  private markCardLists(): void {
    this.cardListsDirty = true;
    this.touch();
  }

  private loadCardLists(report: LoadReport): void {
    const outcome = readSnapshot<{ lists?: CardList[]; queue?: QueueEdits | null }>(this.fs, this.cardListsPath);
    this.cardListList = [];
    this.queueEditValue = null;
    if (outcome.kind === "corrupt") {
      report.cardListsCorruptBackup = outcome.backup || null;
      report.cardListsCorruptError = outcome.error;
      return;
    }
    if (outcome.kind !== "ok" || !outcome.data) return;
    if (Array.isArray(outcome.data.lists)) {
      for (const raw of outcome.data.lists) {
        if (!raw || typeof raw !== "object" || typeof raw.id !== "string") continue;
        this.cardListList.push({
          id: raw.id,
          name: normalizeListName(String(raw.name ?? "")),
          cardIds: Array.isArray(raw.cardIds) ? raw.cardIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0) : [],
          order: raw.order === "due" || raw.order === "random" ? raw.order : "manual",
          scope: raw.scope === "due" ? "due" : "all",
          practice: raw.practice === true,
          pinned: raw.pinned === true,
          createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
        });
      }
    }
    const queue = outcome.data.queue;
    if (queue && typeof queue === "object" && typeof queue.day === "string") {
      this.queueEditValue = {
        day: queue.day,
        added: Array.isArray(queue.added) ? queue.added.filter((id: unknown): id is string => typeof id === "string") : [],
        removed: Array.isArray(queue.removed) ? queue.removed.filter((id: unknown): id is string => typeof id === "string") : [],
        ...(Array.isArray(queue.order)
          ? { order: queue.order.filter((id: unknown): id is string => typeof id === "string") }
          : {}),
      };
    }
    this.pruneCardLists();
  }

  private touch(): void {
    this.writer.schedule();
    this.emit();
  }

  /** Force the snapshot out now; used on unload. */
  save(): void {
    this.writer.flush();
  }

}

