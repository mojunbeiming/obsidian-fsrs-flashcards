/** Plugin settings, their defaults, and the persistence shape. */

import type { Card, QuestionKind } from "../sdk/src/types";
import type { Rating } from "../sdk/src/fsrs";
import type { ReviewEntry } from "../sdk/src/types";
import type { TreeOrder } from "./deckTree";
import type { NewOrder, ReviewOrder } from "../sdk/src/sort";
import { AI_DEFAULT_MAX_IMAGES } from "../sdk/src/ai/aiChat";

export interface FolderDeckRule {
  /** Vault-relative folder prefix, e.g. "学习/英语". */
  folder: string;
  /** Deck every card under that folder belongs to unless it says otherwise. */
  deck: string;
}

/**
 * Where a command-created card goes when the setting is blank.
 *
 * At the vault root rather than in the plugin folder, and the reason is not
 * tidiness: Obsidian does not index dot-directories, so anything under
 * `.obsidian/` is absent from `getMarkdownFiles()`. A card written there would be
 * saved, reported as created, and then never appear -- the worst kind of failure,
 * because everything looks like it worked.
 */
export const DEFAULT_INBOX_PATH = "Flashcards inbox.md";

/**
 * The question kinds the extractor offers when the user has not narrowed them.
 *
 * The same set the studio offers minus `custom`. A custom card's grading depends
 * on an accept-list or a grader choice that only the author can supply, so a
 * model asked for one would either invent a grader -- producing a card that
 * cannot be marked -- or leave it on self-assessment, which is a recall card
 * wearing a different name. Both are worse than not offering it.
 */
export const AI_EXTRACT_KINDS: QuestionKind[] = [
  "recall",
  "choice",
  "blank",
  "truefalse",
  "short",
  "essay",
];

export interface FlashcardSettings {
  /** Start the study pane with this deck only; empty means every deck. */
  deckFilter: string;
  /** New cards allowed per day. */
  newPerDay: number;
  /** Review cards allowed per day. */
  reviewsPerDay: number;
  /** Target recall probability the intervals are built around. */
  desiredRetention: number;
  /** Learning ladder, in minutes. */
  learningSteps: number[];
  /** Relearning ladder after a lapse, in minutes. */
  relearningSteps: number[];
  /** Ceiling on any interval. */
  maximumIntervalDays: number;
  /** Folders to scan, with an optional deck assigned by location. */
  folders: string[];
  folderDecks: FolderDeckRule[];
  /** Marker that starts the answer half of a card. */
  cardMarker: string;
  /** Parse {{c1::...}} cloze cards. */
  clozeEnabled: boolean;
  /** Filename tags that make a whole note a flashcard source. */
  noteTags: string[];
  /** Offer the "make a card from this selection" command. */
  enableSelectionCommand: boolean;
  /**
   * Where a card goes when it is created without a source note.
   *
   * Vault-relative, defaulting to a note at the vault root. It must NOT live
   * under the plugin folder: Obsidian does not index dot-directories, so a note
   * inside `.obsidian/` is invisible to `getMarkdownFiles()` and its cards are
   * never scanned -- they would be written and then silently never appear.
   */
  inboxPath: string;

  // -- v0.2 ---------------------------------------------------------------
  /**
   * Read the old `question :: answer` formats as cards.
   *
   * Off by default, and that is the point of v0.2: a card is made in the studio
   * and linked to its material by a marker, not recognised by punctuation. The
   * reader is kept -- and kept tested -- because a vault full of old cards is a
   * real thing to have, and because the edge cases in it were learned from a
   * real vault rather than imagined.
   */
  legacySyntax: boolean;
  /** The question kind the studio opens on. */
  defaultQuestionKind: QuestionKind;
  /** Rating an automatic "correct" maps to. 3 is Good. */
  correctRating: Rating;
  /** Rating an automatic "wrong" maps to. 1 is Again. */
  wrongRating: Rating;
  /** How long a mistake keeps a card on the wrong list. */
  wrongLookbackDays: number;
  /** Consecutive correct answers that retire a card from the wrong list. */
  wrongClearStreak: number;
  /**
   * Whether a wrong-answer sprint writes its answers into the schedule.
   *
   * Off by default: a sprint is a burst of drilling at its own pace, and feeding
   * that into FSRS would distort the intervals the scheduler is built on. With
   * it off the answers are still logged, so the drill shows up in the history.
   */
  wrongSprintWrites: boolean;
  /** Short answers must match exactly rather than loosely. */
  shortAnswerStrict: boolean;
  /** Bigram overlap at or above this counts as a short-answer match. */
  shortAnswerOverlap: number;
  /** Case matters when comparing typed answers. */
  blankCaseSensitive: boolean;
  /** Multi-select: missing one correct option is not counted as wrong. */
  choicePartialCredit: boolean;
  /** Question kinds the studio offers. */
  enabledKinds: QuestionKind[];
  /**
   * Show the due count in the status bar.
   *
   * On by default because it is the one entry point that is always visible and
   * says something useful while it is there. It is a setting rather than a fact
   * because a status bar is the most contended strip of screen in the app, and
   * someone with six plugins down there is entitled to say no.
   */
  statusBar: boolean;
  /**
   * How today's new cards are ordered.
   *
   * Defaults to `created`, which is what the plugin did before ordering was
   * configurable -- so nobody's queue is reshuffled by an upgrade. `position`
   * becomes useful once the manual order has been set up from the library.
   */
  newCardOrder: NewOrder;
  /**
   * How today's review cards are ordered.
   *
   * Defaults to `relative-overdueness`, likewise matching the previous
   * behaviour: the card furthest past its own forgetting curve first.
   */
  reviewCardOrder: ReviewOrder;
  /**
   * The note the card index is exported to and imported from.
   *
   * Vault-relative, and inside the vault on purpose: the plugin folder is what
   * does *not* travel, so an index that lives only there is lost on the second
   * machine. Same rule as the inbox note -- a dot-folder would be written and
   * never seen.
   */
  indexPath: string;
  /**
   * Whether a deck's own cards come before or after its subdecks.
   *
   * Not cosmetic: "decks first" keeps a tidy outline, "cards first" puts the
   * things you came to study above another level to open. Both are defensible,
   * so it is a choice rather than a decision made in the renderer.
   */
  treeDeckOrder: TreeOrder;
  /**
   * Where the media this plugin saves goes.
   *
   * `folder` (default) files each picture and recording under
   * `Flashcards/attachments/<note>-<passage>/`, named after the field it went
   * into. `attachment` is the old behaviour -- the vault's configured attachment
   * folder, under the name the file already had -- and exists because a user with
   * their own filing scheme should not have it rearranged for them.
   */
  mediaPlacement: "folder" | "attachment";

  // -- v0.2.5: partial credit -------------------------------------------
  /**
   * How much of a blank set must be right for each default rating.
   *
   * 100% is Easy, then Good, then Hard, and anything below Hard is Again.
   * They are settings rather than constants because "I missed one word out of
   * five" means different things to different decks.
   */
  blankEasyRatio: number;
  blankGoodRatio: number;
  blankHardRatio: number;
  /** The same table for short answers with key points or overlap. */
  shortEasyRatio: number;
  shortGoodRatio: number;
  shortHardRatio: number;
  /**
   * Below this fraction of the required key points, a short answer is wrong
   * even if optional points are present. 0 disables the gate.
   */
  shortRequiredPointFloor: number;

  // -- AI cards (v0.3) ---------------------------------------------------
  /**
   * Which provider this is configured for.
   *
   * There is no longer an on/off switch: the panel is available exactly when
   * this plus a key is filled in. "Off" and "not configured yet" were always the
   * same state from the user's side, and requiring a switch to be on *and* the
   * form to be filled produces a third empty state for no reason.
   */
  /**
   * Whether the configured model can read images.
   *
   * A per-user switch rather than a lookup: a hosted provider may offer a vision
   * model and a text model under the same key, and the plugin cannot tell which
   * one was named in the model field. Off means the panel says so instead of
   * spending a request on a 400.
   */
  aiSupportsImages: boolean;
  /** How many images one request may carry. */
  aiMaxImages: number;
  /**
   * Which question kinds the extractor is allowed to produce.
   *
   * A subset of `enabledKinds`, not a separate vocabulary: asking for a kind the
   * plugin has turned off would produce a card the studio then refuses to build.
   */
  aiKinds: QuestionKind[];
  /**
   * Let the model choose each card's kind from the material.
   *
   * On by default because a page of notes carries more than one shape of
   * question, and forcing them all into one kind produces cards that are
   * answerable but badly matched. Turning it off makes `aiKinds` the fixed
   * choice, which is what a user who knows what they want should get.
   */
  aiAutoKind: boolean;
  /** Deck the generated cards land in. Empty means the studio's current deck. */
  aiDeck: string;
  /** How many cards one request may produce. */
  aiMaxCards: number;
  /**
   * Let the recognition pass fill `explanation` in the same request.
   *
   * Off by default. The answer is the user's decision -- a question photographed
   * without its answer is normal -- and an explanation is prose about that answer,
   * so it is asked for separately, after the answer exists.
   */
  aiGenerateExplanation: boolean;
  /** Which sections the dedicated explanation request should produce. */
  aiExplanationParts: string[];
  /** What the AI studio opens with. Text needs nothing installed. */
  aiDefaultSource: "text" | "selection" | "folder" | "image";
  /** Vault context budget: files, total characters, characters per file. */
  aiContextMaxFiles: number;
  aiContextMaxChars: number;
  aiContextPerFileChars: number;
  /** Finished runs kept in memory for the process panel. */
  aiTraceKeepRuns: number;
}

/** The sections an explanation may contain, in the order they are written. */
export const EXPLANATION_PARTS = ["解析", "要点", "理解", "记忆技巧"] as const;

export const DEFAULT_SETTINGS: FlashcardSettings = {
  deckFilter: "",
  newPerDay: 20,
  reviewsPerDay: 200,
  desiredRetention: 0.9,
  learningSteps: [1, 10],
  relearningSteps: [10],
  maximumIntervalDays: 36500,
  folders: [],
  folderDecks: [],
  cardMarker: "::",
  clozeEnabled: true,
  noteTags: ["flashcards", "flashcard", "anki"],
  enableSelectionCommand: true,
  inboxPath: "Flashcards inbox.md",
  legacySyntax: false,
  defaultQuestionKind: "recall",
  correctRating: 3,
  wrongRating: 1,
  wrongLookbackDays: 60,
  wrongClearStreak: 2,
  wrongSprintWrites: false,
  shortAnswerStrict: false,
  shortAnswerOverlap: 0.8,
  blankCaseSensitive: false,
  choicePartialCredit: false,
  enabledKinds: ["recall", "choice", "blank", "truefalse", "short", "essay", "custom"],
  indexPath: "Flashcards index.md",
  treeDeckOrder: "cards-first",
  mediaPlacement: "folder",
  statusBar: true,
  newCardOrder: "created",
  reviewCardOrder: "relative-overdueness",
  blankEasyRatio: 1,
  blankGoodRatio: 0.75,
  blankHardRatio: 0.4,
  shortEasyRatio: 1,
  shortGoodRatio: 0.75,
  shortHardRatio: 0.4,
  shortRequiredPointFloor: 0,
  // AI cards. The address, protocol and model are deliberately **empty**: an
  // empty field means "use the provider's own", so the only thing a user has to
  // fill in is the key — which is what makes the feature available at all.
  aiSupportsImages: false,
  aiMaxImages: AI_DEFAULT_MAX_IMAGES,
  aiKinds: AI_EXTRACT_KINDS,
  aiAutoKind: true,
  aiDeck: "",
  aiMaxCards: 20,
  aiGenerateExplanation: false,
  aiExplanationParts: ["解析", "要点"],
  aiDefaultSource: "text",
  aiContextMaxFiles: 30,
  aiContextMaxChars: 40_000,
  aiContextPerFileChars: 8_000,
  aiTraceKeepRuns: 10,
};

/** Everything persisted for this plugin, in one file. */
export interface FlashcardData {
  schemaVersion: number;
  settings: FlashcardSettings;
  /** Scheduling state, keyed by card id in a plain object so JSON round-trips. */
  cards: Record<string, Card>;
}

export const SCHEMA_VERSION = 1;

export function defaultData(): FlashcardData {
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { ...DEFAULT_SETTINGS },
    cards: {},
  };
}

/**
 * Merge stored settings over the defaults.
 *
 * Field by field rather than a bare spread: a settings file written by an older
 * version is missing keys entirely, and a missing `learningSteps` would
 * otherwise reach the scheduler as `undefined` and take the study pane down.
 * An explicit field list also means a typo in a settings file cannot introduce
 * an unknown key that later code silently reads.
 */
export function mergeSettings(stored: unknown): FlashcardSettings {
  if (!stored || typeof stored !== "object") return { ...DEFAULT_SETTINGS };
  const raw = stored as Partial<FlashcardSettings>;

  const pick = <K extends keyof FlashcardSettings>(key: K): FlashcardSettings[K] => {
    const value = raw[key];
    if (value === undefined || value === null) return DEFAULT_SETTINGS[key];
    const fallback = DEFAULT_SETTINGS[key];
    if (Array.isArray(fallback)) {
      if (!Array.isArray(value)) return fallback;
      // Copied, so the defaults object is never aliased and later mutated.
      return [...value] as FlashcardSettings[K];
    }
    if (typeof value !== typeof fallback) return fallback;
    return value as FlashcardSettings[K];
  };

  // A ratio table is meaningless if the boundaries cross. A hand-edited
  // data.json or a half-applied update falls back to the defaults as a unit,
  // rather than leaving Easy below Good and grading nonsense.
  const trio = (easyKey: "blankEasyRatio" | "shortEasyRatio", goodKey: "blankGoodRatio" | "shortGoodRatio", hardKey: "blankHardRatio" | "shortHardRatio") => {
    const easy = pick(easyKey);
    const good = pick(goodKey);
    const hard = pick(hardKey);
    const valid =
      [easy, good, hard].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) &&
      easy >= good &&
      good >= hard;
    if (valid) return { easy, good, hard };
    return {
      easy: DEFAULT_SETTINGS[easyKey],
      good: DEFAULT_SETTINGS[goodKey],
      hard: DEFAULT_SETTINGS[hardKey],
    };
  };
  const blankRatio = trio("blankEasyRatio", "blankGoodRatio", "blankHardRatio");
  const shortRatio = trio("shortEasyRatio", "shortGoodRatio", "shortHardRatio");
  const floorValue = pick("shortRequiredPointFloor");
  const floor = Number.isFinite(floorValue) && floorValue >= 0 && floorValue <= 1 ? floorValue : 0;

  return {
    deckFilter: pick("deckFilter"),
    newPerDay: pick("newPerDay"),
    reviewsPerDay: pick("reviewsPerDay"),
    desiredRetention: pick("desiredRetention"),
    learningSteps: pick("learningSteps"),
    relearningSteps: pick("relearningSteps"),
    maximumIntervalDays: pick("maximumIntervalDays"),
    folders: pick("folders"),
    folderDecks: pick("folderDecks"),
    cardMarker: pick("cardMarker"),
    clozeEnabled: pick("clozeEnabled"),
    noteTags: pick("noteTags"),
    enableSelectionCommand: pick("enableSelectionCommand"),
    inboxPath: pick("inboxPath"),
    legacySyntax: pick("legacySyntax"),
    defaultQuestionKind: pick("defaultQuestionKind"),
    correctRating: pick("correctRating"),
    wrongRating: pick("wrongRating"),
    wrongLookbackDays: pick("wrongLookbackDays"),
    wrongClearStreak: pick("wrongClearStreak"),
    wrongSprintWrites: pick("wrongSprintWrites"),
    shortAnswerStrict: pick("shortAnswerStrict"),
    shortAnswerOverlap: pick("shortAnswerOverlap"),
    blankCaseSensitive: pick("blankCaseSensitive"),
    choicePartialCredit: pick("choicePartialCredit"),
    enabledKinds: pick("enabledKinds"),
    indexPath: pick("indexPath"),
    treeDeckOrder: pick("treeDeckOrder"),
    mediaPlacement: pick("mediaPlacement"),
    statusBar: pick("statusBar"),
    newCardOrder: pick("newCardOrder"),
    reviewCardOrder: pick("reviewCardOrder"),
    blankEasyRatio: blankRatio.easy,
    blankGoodRatio: blankRatio.good,
    blankHardRatio: blankRatio.hard,
    shortEasyRatio: shortRatio.easy,
    shortGoodRatio: shortRatio.good,
    shortHardRatio: shortRatio.hard,
    shortRequiredPointFloor: floor,
    // The AI block. The two lists are filtered against the kinds the plugin
    // actually knows, so a hand-edited `data.json` cannot put a string where a
    // `QuestionKind` belongs and have it reach the studio's form.
    aiSupportsImages: raw.aiSupportsImages === true,
    aiMaxImages:
      typeof raw.aiMaxImages === "number" && Number.isFinite(raw.aiMaxImages)
        ? Math.max(1, Math.min(20, Math.floor(raw.aiMaxImages)))
        : DEFAULT_SETTINGS.aiMaxImages,
    aiKinds: asKinds(raw.aiKinds, DEFAULT_SETTINGS.aiKinds),
    aiAutoKind: raw.aiAutoKind !== false,
    aiDeck: typeof raw.aiDeck === "string" ? raw.aiDeck : DEFAULT_SETTINGS.aiDeck,
    aiMaxCards:
      typeof raw.aiMaxCards === "number" && Number.isFinite(raw.aiMaxCards)
        ? Math.max(1, Math.min(50, Math.floor(raw.aiMaxCards)))
        : DEFAULT_SETTINGS.aiMaxCards,
    aiGenerateExplanation: raw.aiGenerateExplanation === true,
    aiExplanationParts: asExplanationParts(raw.aiExplanationParts, DEFAULT_SETTINGS.aiExplanationParts),
    aiDefaultSource: asSource(raw.aiDefaultSource),
    aiContextMaxFiles: clampNumber(raw.aiContextMaxFiles, 1, 200, DEFAULT_SETTINGS.aiContextMaxFiles),
    aiContextMaxChars: clampNumber(raw.aiContextMaxChars, 1_000, 400_000, DEFAULT_SETTINGS.aiContextMaxChars),
    aiContextPerFileChars: clampNumber(raw.aiContextPerFileChars, 200, 200_000, DEFAULT_SETTINGS.aiContextPerFileChars),
    aiTraceKeepRuns: clampNumber(raw.aiTraceKeepRuns, 1, 50, DEFAULT_SETTINGS.aiTraceKeepRuns),
  };
}

/** The studio start source, falling back to text for anything unrecognized. */
function asSource(value: unknown): "text" | "selection" | "folder" | "image" {
  return value === "selection" || value === "folder" || value === "image" ? value : "text";
}

/** A stored number, clamped; a non-number falls back. */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value)))
    : fallback;
}

/** A stored explanation section list, keeping only the sections this plugin writes. */
function asExplanationParts(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const known = new Set<string>(EXPLANATION_PARTS);
  const kept = value.filter((entry): entry is string => typeof entry === "string" && known.has(entry));
  // An empty result falls back rather than standing: a request that asks for no
  // sections would generate nothing and look like a broken model.
  return kept.length ? [...new Set(kept)] : [...fallback];
}

/** A stored kind list, keeping only the kinds this plugin knows, or the default. */
function asKinds(value: unknown, fallback: QuestionKind[]): QuestionKind[] {
  if (!Array.isArray(value)) return [...fallback];
  const known = new Set(ALL_QUESTION_KINDS);
  const kept = value.filter((entry): entry is QuestionKind => typeof entry === "string" && known.has(entry as QuestionKind));
  // An empty result falls back rather than standing: "no kinds allowed" is not a
  // state the studio can render, and returning it would make the extractor
  // produce nothing with no explanation.
  return kept.length ? [...new Set(kept)] : [...fallback];
}

/** Every kind the plugin can store, for validating a hand-edited settings file. */
const ALL_QUESTION_KINDS: QuestionKind[] = [
  "recall",
  "choice",
  "blank",
  "truefalse",
  "short",
  "essay",
  "custom",
];

export type { Card, ReviewEntry };