/**
 * The card centre: review, author, browse, drill.
 *
 * Obsidian supplies the workspace, the theming and the keyboard plumbing; this
 * view owns the whole flashcard interface. Four tabs share one pane because they
 * are four views of the same collection, and switching between them is how a
 * study session actually goes: answer a card, notice a question is badly
 * written, make a better one, check what is due, drill what keeps going wrong.
 *
 * Behaviours worth calling out, because they are where a study UI usually goes
 * wrong:
 *
 * * **The rating row is hidden until the card has been answered.** Grading a card
 *   you have not read is worse than no feedback at all -- it teaches the
 *   scheduler that you could not recall something you never saw.
 * * **An automatic grade is a suggestion, not a verdict.** Every kind that can
 *   grade itself still shows all four buttons, with the implied one highlighted
 *   and bound to Enter. A person who answered correctly and was marked wrong must
 *   be able to say so in one keypress.
 * * **A card scheduled a minute out is not re-requested in a loop.** When the
 *   queue is empty but a learning step is pending, the pane waits with a visible
 *   countdown and re-checks once.
 * * **A card that vanishes mid-review (undone or deleted elsewhere) is not an
 *   error.** A 404 means "move on".
 */

import {
  ItemView,
  MarkdownView,
  Menu,
  Modal,
  Notice,
  TFile,
  TFolder,
  WorkspaceLeaf,
  normalizePath,
  setIcon,
  type App,
} from "obsidian";
import { iconName } from "../sdk/src/icons";
import { confirmAction, promptText } from "../sdk/src/uiDialogs";
import type SfcFlashcards from "./main";
import { DomainPanel } from "./gameView";
import { DiagnosePanel } from "./diagnoseView";
import { chooseReason } from "./reasonModal";
import { buildSkillTree, nodeForCard } from "../sdk/src/skills";
import type { SpeechPhase } from "../sdk/src/speech";
import {
  RATINGS,
  RATING_LABELS,
  RATING_TEXT,
  Scheduler,
  type CardMemory,
  type IntervalPreview,
  type Rating,
} from "../sdk/src/fsrs";
import { buildQueue, emptyReason, isDue, type EmptyReason, type QueuePlan } from "../sdk/src/queue";
import { dayOfInstant, daysBetween } from "../sdk/src/clock";
import {
  getApi,
  PLUGIN_IDS,
  TODO_API_VERSION,
  type TodoApi,
  type TodoCalendarEntry,
  type TodoTaskGroups,
  type TodoTaskSummary,
} from "../sdk/src/api";
import { monthGrid, monthLabel, weekdayLabels, shiftSpan, dayLabel } from "../sdk/src/calendar";
import { CalendarDayModal } from "./calendarDayModal";
import { TaskDraftInboxModal } from "./taskDraftInbox";
import { formatBytes, formatDuration } from "../sdk/src/interval";
import { splitFrontBack, renderMarkdown } from "./render";
import { renderExplanation } from "./explanationRender";
import { renderConsolidationPulse, renderDomainHud, renderExpeditionCard, renderSessionReport } from "./gameHud";
import { SLOT_CLOSE, SLOT_OPEN, cutSlot, removeSlot, resolvedSlots, slotsOf, splitTemplate } from "./clozeDraft";
import { deckNames } from "./vault";
import {
  ALL_KINDS,
  KIND_LABEL,
  MIN_OPTIONS,
  draftToContent,
  emptyDraft,
  newBlank,
  previewOf,
  validateDraft,
  type StudioDraft,
} from "./studio";
import {
  CORRECT_RATING,
  WRONG_RATING,
  answerRuleFrom,
  isOverrideFor,
  judge,
  optionLetter,
  ratingForResult,
  ratioRuleFor,
  type AnswerRule,
  type JudgeResult,
  type RatioRule,
  type Response,
} from "./question";
import { answerBodyText, correctAnswerText as correctAnswerTextOf } from "./answerFace";
import { clipResponse, sprintIds, wrongCards, wrongSummary, type WrongEntry } from "./wrong";
import {
  daySalt,
  isArranged,
  orderLabel,
  type AgentSorter,
  type NewOrder,
  type ReviewOrder,
} from "../sdk/src/sort";
import {
  buildDeckTree,
  deckMovePlan,
  deckPaths,
  moveDeck,
  moveRefusalMessage,
  normalizeDeckPath,
  walkDeckTree,
  type DeckNode,
} from "./deckTree";
import { imageFilesOf, insertPickedFiles, pickFiles, recordAudio } from "./capture";
import {
  AI_CARD_KINDS_LABEL,
  buildAnalyzePrompts,
  materialSummaryLine,
  parseAnalyzeReply,
  type AiAnalyzeResult,
  type AiCardCandidate,
} from "./aiCards";
import { validateMaterial, type AiMaterial } from "./aiMaterial";
import {
  AI_FIELD_LABEL,
  answerReady,
  applyFieldValue,
  buildExplanationPrompts,
  parseFieldReply,
  type AiFieldTarget,
} from "./aiFields";
import { FieldAiModal } from "./fieldAiModal";
import { aiBackendFor, hostGate, openHostEntry } from "./aiBridge";
import { createDomainRun } from "./aiRun";
import { AI_IMAGE_TYPES } from "../sdk/src/ai/aiChat";
import type { AiImageData as AiImage, AiImageType } from "../sdk/src/ai/aiChat";
import { shouldKeepCard, type AnswerState } from "./reviewState";
import { resolveMediaTarget, type MediaSource, type MediaTarget } from "./media";
import { studiedLabel } from "./statusBar";
import { SortModal } from "./sortModal";
import { ReorderModal } from "./reorderModal";
import { LinkPickerModal, type LinkChoice } from "./linkPickerModal";
import { detectSurface, menuFor, type MenuInput, type MenuSurface } from "./contextMenus";
import { cardListQueue, pruneList } from "./cardLists";
import { addToToday, applyQueueEdits, normalizeEdits, removeFromToday } from "./queueEdits";
import {
  completeSessionCard,
  nextSessionCard,
  reshuffleSession,
  rewindSession,
  sessionRemaining,
  startSession,
  type Session,
} from "./session";
import {
  activityByDay,
  overviewStats,
  recentTrend,
  weekGrid,
  yearGrid,
  type DayActivity,
  type OverviewStats,
} from "./overview";
import { CardListEditorModal, CardPickerModal, ListChooserModal, TodayListEditorModal } from "./cardListModal";
import { CardPreviewModal } from "./cardPreviewModal";
import { makeSortable } from "./sortable";
import {
  cardStatus,
  filterCards,
  sortCards,
  statusCounts,
  STATUS_KEYS,
  STATUS_LABEL,
  type CardSort,
  type CardStatusKey,
} from "./cardQuery";
import { blockTextAt, findBlockTokens } from "./marker";
import {
  MEDIA_ROOT,
  findOrphanMedia,
  insertAt,
  passageKey,
  referencedText,
  type MediaFile,
} from "./embed";
import type { Card, CardContent, CardLink, CardList, QuestionKind } from "../sdk/src/types";

export const VIEW_TYPE_STUDY = "sfc-flashcards-study";

/** How long to wait before re-checking an empty queue, in seconds. */
const LEARNING_WAIT_SECONDS = 20;

/** Which page of the pane is showing. */
type StudyTab = "home" | "lists" | "studio" | "library" | "wrong" | "domain" | "diagnose";

const TABS: { id: StudyTab; label: string }[] = [
  { id: "home", label: "主页" },
  { id: "lists", label: "卡列表" },
  { id: "studio", label: "制卡" },
  { id: "library", label: "卡片库" },
  { id: "wrong", label: "错题" },
  { id: "domain", label: "认知域" },
  { id: "diagnose", label: "诊断" },
];

/** The three places a question can come from, in the words the form uses. */
const PROMPT_SOURCE_LABEL: Record<CardContent["promptSource"], string> = {
  live: "关联段落",
  inline: "手写",
  mixed: "关联段落+手写",
};

const STATE_LABEL: Record<Card["state"], string> = {
  new: "新卡",
  learning: "学习中",
  relearning: "重学中",
  review: "复习中",
};

/** What the answer side says, per kind. */
function kindOf(card: Card): QuestionKind {
  return card.questionKind ?? card.content?.kind ?? "recall";
}

/** Heat cell classes, spelled out so no class name is built by interpolation. */
const HEAT_LEVEL_CLASS = [
  "sfc-heat-level-0",
  "sfc-heat-level-1",
  "sfc-heat-level-2",
  "sfc-heat-level-3",
  "sfc-heat-level-4",
];
function heatCellClass(cell: { pad: boolean; level: number; future: boolean }): string {
  if (cell.pad) return "sfc-heat-cell sfc-heat-pad";
  const level = HEAT_LEVEL_CLASS[cell.level] ?? HEAT_LEVEL_CLASS[0];
  return `sfc-heat-cell ${level}${cell.future ? " sfc-heat-future" : ""}`;
}

/** A timestamp the wrong list can be read at a glance. */
function formatWhen(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const date = new Date(at);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const day = dayOfInstant(at);
  return day === dayOfInstant(Date.now()) ? `今天 ${time}` : `${day} ${time}`;
}

/**
 * A rating read out of the settings file, or the fallback when it is not one.
 *
 * The settings pane only offers the four buttons, but `data.json` is a text file
 * a user can edit, and a `correctRating` of 7 would otherwise index straight past
 * the labels and render a button with no text on it.
 */
function asRating(value: unknown, fallback: Rating): Rating {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : fallback;
}

/**
 * Bytes to base64, in chunks.
 *
 * `String.fromCharCode(...bytes)` on a whole screenshot overflows the argument
 * list and throws `RangeError: Maximum call stack size exceeded` -- a failure
 * that reads as "the model request is broken" and is actually about how the
 * bytes were encoded. 32 KiB per chunk is comfortably under every engine's
 * limit and costs nothing measurable.
 */
function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return btoa(binary);
}

/**
 * A deep enough copy of a draft to edit independently.
 *
 * `{...draft}` would share the option and blank arrays, so editing a generated
 * card in the form would also edit the copy held on the panel -- and then
 * "丢弃" would not discard the change. Only the four fields that hold objects
 * are copied; everything else is a primitive.
 */
function cloneDraft(draft: StudioDraft): StudioDraft {
  return {
    ...draft,
    tags: [...draft.tags],
    options: draft.options.map((option) => ({ ...option })),
    blanks: draft.blanks.map((blank) => ({ ...blank, answers: [...blank.answers] })),
    keyPoints: draft.keyPoints.map((point) => ({ ...point })),
    accept: [...draft.accept],
  };
}

export class StudyView extends ItemView {
  private currentId: string | null = null;
  private preview: IntervalPreview | null = null;
  private revealed = false;
  private shownAt = 0;
  private answered = 0;
  private planned = 0;
  private timer: number | null = null;
  /** True while one refresh is already scheduled for the next frame. */
  private refreshQueued = false;
  private busy = false;
  private lastEmpty: EmptyReason | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Counts from the most recent plan, so an empty queue can explain itself. */
  private lastCounts: { new: number; learning: number; review: number; total: number } | null = null;

  // -- tabs -------------------------------------------------------------
  private tab: StudyTab = "home";

  // -- answering --------------------------------------------------------
  /** What the user has picked or typed for the current card. */
  private reply: Response = { kind: "none" };
  /** The automatic verdict. Null means "not graded yet". */
  private verdict: JudgeResult | null = null;
  /** The rating Enter accepts, highlighted in the row. */
  private defaultRating: Rating = 3;

  // -- review session ----------------------------------------------------
  /**
   * The current play session. `due` follows the dynamic today queue; `list`
   * and `sprint` walk a fixed order. One structure for all three means the
   * banner, completion page, undo and logging cannot drift apart per source.
   */
  private session: Session | null = null;
  /** Home dashboard cache, keyed by review count plus the civil day. */
  private homeCache: { key: string; activity: Map<string, DayActivity>; stats: OverviewStats } | null = null;
  /** Month shown by the home calendar, as YYYY-MM-01. */
  private homeMonth = "";
  private homeWorkbenchSeq = 0;
  private homeWorkbenchLoading = false;
  private homeGroups: TodoTaskGroups | null = null;
  private homeCalendar: TodoCalendarEntry[] = [];
  private homeWorkbenchError = "";
  private homeTaskBody: HTMLElement | null = null;
  private homeCalendarBody: HTMLElement | null = null;
  private homeTodoApi: TodoApi | null = null;

  // -- card list detail --------------------------------------------------
  private listDetailId: string | null = null;
  private listFilter: CardStatusKey | "all" = "all";
  private listQuery = "";
  private listSort: CardSort = "list";
  private listSelected = new Set<string>();
  private listHomeQuery = "";
  private listHomeSort: "recent" | "name" | "count" = "recent";
  private listUndo: { listId: string; ids: string[] } | null = null;

  // -- library selection -------------------------------------------------
  private selecting = false;
  private selected = new Set<string>();
  private selectionAnchor: string | null = null;
  private selectionCountEl: HTMLElement | null = null;
  /** Panel sections the user has collapsed in this pane. */
  private collapsed = new Set<string>();

  // -- studio -----------------------------------------------------------
  private draft: StudioDraft | null = null;
  private draftErrors: string[] = [];
  /** Set once the rating-label visibility has been checked, so it logs once. */
  private ratingLabelChecked = false;
  /** Set while a recording is running, so the button can stop it. */
  private recording: AbortController | null = null;
  private previewTimer: number | null = null;
  /** Where the blank-template caret goes after a re-render, if anywhere. */
  private pendingTemplateCaret: number | null = null;
  /**
   * The card being edited, if the studio was opened from an existing card.
   *
   * Saving with this set updates that card in place and keeps its schedule;
   * clearing it turns the same draft into a new card. The distinction lives in
   * one field rather than in two save paths, so "edit" and "duplicate" cannot
   * drift apart in what they validate.
   */
  private editingId: string | null = null;
  /** The card the studio was opened from, for the "editing" banner. */
  private editingPreview = "";
  /** Link choice in the studio: keep the current link, retarget, or detach. */
  private draftLinkMode: "keep" | "selection" | "none" | null = null;

  // -- AI card making ----------------------------------------------------
  /**
   * The material the next AI request will read.
   *
   * Held as vault paths rather than as encoded blobs: a screenshot is several
   * megabytes and base64 makes it a third larger again, so encoding is deferred
   * to the moment of the request and dropped with it. Holding the bytes here
   * would keep every picture the user ever tried alive for the life of the pane.
   */
  private aiImages: { path: string; markdown: string; label: string }[] = [];
  /** Kinds the request may produce when auto-detection is off for this run. */
  private aiKinds: QuestionKind[] | null = null;
  /** Which material the next request reads. Text needs nothing installed. */
  private aiSource: "text" | "selection" | "image" = "text";
  /** The typed material, or the snapshot of a selection the user chose. */
  private aiText = "";
  /** The last reply, so the preview survives a redraw. */
  private aiResult: AiAnalyzeResult | null = null;
  /** True while the dedicated explanation request is running. */
  private aiExplanationBusy = false;
  /**
   * Whether the material contained an answer, as the last reply reported it.
   *
   * False keeps "generate explanation" disabled until the user confirms the
   * answer: a model asked to explain an unconfirmed answer explains its guess.
   */
  private aiAnswerPresent = true;
  /** Candidates dropped by the user, keyed by the reply's own index. */
  private aiDropped = new Set<number>();
  private aiBusy = false;
  private aiError = "";
  /** Which panel section the user has collapsed. */
  private aiCollapsed = false;

  // -- library filters --------------------------------------------------
  private query = "";
  private libraryDeck = "";
  private libraryKind: QuestionKind | "all" = "all";
  private libraryState = "all";
  /**
   * Which decks are open.
   *
   * Kept across redraws on purpose: answering a card redraws the pane, and a
   * tree that collapsed itself every time would make the library unusable for
   * the one thing it is for -- working through a deck.
   */
  private expandedDecks = new Set<string>();
  private treeInitialised = false;
  /** Set on a tab change so the page body plays its entry animation once. */
  private animateNextRender = false;
  /**
   * Ordering chosen for this session only.
   *
   * Deliberately not persisted. "I want a different order today" is a different
   * request from "I want a different order from now on", and a session override
   * that survived a reload would turn every experiment into a permanent change
   * nobody remembers making. The modal offers both, and only the second one
   * writes to the settings.
   */
  private sessionOrder: { newOrder: NewOrder; reviewOrder: ReviewOrder } | null = null;
  /**
   * Counts reshuffles within one session.
   *
   * Added to the day salt, so "换一个随机顺序" moves the order immediately while
   * the same day plus the same count still produces the same order -- which is
   * what keeps a rebuilt queue from moving the card the user was about to see.
   */
  private reshuffles = 0;
  /** What a drag started in this tree, for the browsers that hide `dataTransfer`. */
  private dragging: { kind: "card" | "deck"; id?: string; path?: string } | null = null;
  /** The parts of the library that are re-rendered without rebuilding the form. */
  private libraryList: HTMLElement | null = null;
  private libraryCount: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: SfcFlashcards) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_STUDY;
  }

  getDisplayText(): string {
    return "卡片中心";
  }

  getIcon(): string {
    // The same registered name the ribbon uses, so the tab and the ribbon button
    // are recognisably the same thing.
    return iconName("gallery-vertical-end");
  }

  async onOpen(): Promise<void> {
    this.registerDomEvent(document, "keydown", (event: KeyboardEvent) => this.onKey(event));
    this.registerDomEvent(this.contentEl, "contextmenu", (event: MouseEvent) => this.onContextMenu(event));
    this.unsubscribe = this.plugin.store.subscribe(() => {
      // The store can change from another pane or from a scan. Re-render only
      // when the card actually changed, so a background scan does not yank the
      // card out from under a reader mid-answer.
      if (!this.busy && this.currentId && !this.plugin.store.card(this.currentId)) {
        void this.advance();
      }
    });
    // The home tab is a dashboard, not a card: do not pull a card into
    // `currentId` on open, or keyboard shortcuts would grade something invisible.
    this.render();
  }

  async onClose(): Promise<void> {
    this.clearTimer();
    if (this.previewTimer != null) window.clearTimeout(this.previewTimer);
    this.previewTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  refresh(): void {
    if (this.tab !== "lists") {
      this.render();
      return;
    }
    // A background scan must never take the card out of the user's hands. If
    // they have picked an option, typed, revealed or been graded, the right
    // response to "the vault changed" is to leave the card exactly where it is;
    // only an untouched card is safe to replace.
    const card = this.currentId ? this.plugin.store.card(this.currentId) : null;
    if (shouldKeepCard(this.currentId, card !== null, this.answerState())) {
      this.scheduleReviewRefresh();
      return;
    }
    void this.advance();
  }

  /** The answer state, as the pure predicate sees it. */
  private answerState(): AnswerState {
    return { verdict: this.verdict, revealed: this.revealed, reply: this.reply };
  }

  /**
   * Re-read the live parts of the current card without rebuilding it.
   *
   * `render()` empties the pane, which would drop focus and replay the entry
   * animation; this only touches the metadata strip. Queued on a frame so that
   * a burst of scan events costs one repaint, not one per event.
   */
  private scheduleReviewRefresh(): void {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    window.requestAnimationFrame(() => {
      this.refreshQueued = false;
      if (this.tab !== "lists") return;
      const card = this.currentId ? this.plugin.store.card(this.currentId) : null;
      if (!card) {
        // Deleted while the frame was queued: advancing is now correct.
        void this.advance();
        return;
      }
      if (!shouldKeepCard(this.currentId, true, this.answerState())) {
        void this.advance();
        return;
      }
      const meta = this.containerEl.querySelector<HTMLElement>(".sfc-meta");
      if (meta) this.paintCardMeta(meta, card);
    });
  }

  /** Show the studio, e.g. because a command was run from a note. */
  openStudio(): void {
    this.tab = "studio";
    // The source is reset from the setting on every open rather than kept from
    // the last run: `acceptAiFiles` used to leave the panel on "image" forever,
    // so a user who added one screenshot opened an image-only form next time.
    const preferred = this.plugin.store.settings.aiDefaultSource;
    this.aiSource = preferred === "selection" && this.selectionInfo() ? "selection" : "text";
    this.render();
  }

  /** Load an AI workspace draft into this studio, where saving already lives. */
  openDraftInStudio(draft: StudioDraft): void {
    this.draft = draft;
    this.editingId = null;
    this.editingPreview = "";
    this.draftErrors = [];
    this.draftLinkMode = null;
    this.tab = "studio";
    this.render();
  }

  /**
   * Open the studio with the selection already snapshotted as the material.
   *
   * A separate entry point from `openStudio` because the editor menu promises
   * "识别选中内容": the text is taken now, while the editor still has it, rather
   * than re-read at request time when the selection may have moved.
   */
  openAiStudioWithSelection(): void {
    this.tab = "studio";
    const info = this.selectionInfo();
    if (info) {
      this.aiText = info.quote;
      this.aiSource = "text";
    } else {
      this.aiSource = "selection";
    }
    this.aiCollapsed = false;
    this.render();
  }

  /**
   * Open the studio on a blank card, with the current selection as the
   * template.
   *
   * The selection is prefilled, not written: the user still cuts the holes and
   * presses save, and only then does a marker appear in the note. That keeps
   * "abandoned form" from leaving anything behind.
   */
  /** Command palette entry points; they only route to the methods below. */
  openCardListsTab(): void {
    this.tab = "lists";
    this.render();
  }

  newCardListCommand(): void {
    this.tab = "lists";
    this.render();
    void this.openNewCardList();
  }

  reviewTodayListCommand(): void {
    this.startTodaySession();
  }

  reviewSomeCardListCommand(): void {
    const lists = this.plugin.store.cardLists;
    if (lists.length === 1) {
      this.startCardListSession(lists[0]);
      return;
    }
    this.tab = "lists";
    this.render();
    this.plugin.notify(lists.length ? "请选择一个卡列表开始复习。" : "还没有卡列表，先新建一个。", 5000);
  }

  openClozeStudio(): void {
    const selection = this.selectionInfo();
    if (!selection) {
      this.plugin.notify("先在笔记里选中要挖空的一段内容。", 5000);
      return;
    }
    const draft = emptyDraft("blank");
    draft.promptSource = "live";
    draft.template = selection.quote;
    this.draft = draft;
    this.editingId = null;
    this.editingPreview = "";
    this.draftLinkMode = null;
    this.draftErrors = [];
    this.tab = "studio";
    this.render();
    this.plugin.notify("选中题干里要挖掉的字，点「挖空」，再保存。", 6000);
  }

  /** Jump straight to one card, e.g. when another plugin links to it. */
  showCard(cardId: string): void {
    const card = this.plugin.store.card(cardId);
    if (!card) {
      this.plugin.notify("这张卡已经不在卡片集合里了。");
      return;
    }
    // An explicit jump stays in the due queue rather than becoming a drill:
    // after this card, the rest of today's list continues.
    this.exitSession();
    this.session = startSession({ kind: "due", label: "今日列表" });
    this.tab = "lists";
    this.currentId = cardId;
    this.resetAnswer();
    this.shownAt = Date.now();
    this.preview = this.scheduler().preview(memoryOf(card), new Date());
    this.render();
  }

  // -- context menu -----------------------------------------------------

  /**
   * One proxy for the whole pane, dispatching by the module under the cursor.
   *
   * `detectSurface` owns the "is this ours" decision, and when it says no the
   * event is left completely alone -- Obsidian's own menu (and the browser's
   * cut/copy menu inside a text field) must keep working.
   */
  private onContextMenu(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const surface = detectSurface(target, this.containerEl);
    if (!surface) return;
    // Only claim the event when a menu was actually opened; otherwise the
    // browser's own menu (and the copy/paste menu in a field) keeps working.
    if (this.openSurfaceMenu(event, surface)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /**
   * Open the module menu at an event or at a visible button.
   *
   * Both entry points share this function so the right-click menu and the
   * narrow-pane "..." button can never drift apart in their contents.
   */
  private openSurfaceMenu(anchor: MouseEvent | HTMLElement, surface: { kind: MenuSurface; id?: string }): boolean {
    const entries = menuFor(surface.kind, this.menuInput(surface));
    if (!entries.length) return false;
    const menu = new Menu();
    let group = -1;
    for (const entry of entries) {
      if (entry.group !== group) {
        if (group !== -1) menu.addSeparator();
        group = entry.group;
      }
      menu.addItem((item) => {
        item.setTitle(entry.title);
        if (entry.icon) item.setIcon(entry.icon);
        if (entry.disabled) item.setDisabled(true);
        item.onClick(() => void this.runMenuAction(entry.action, surface.id));
      });
    }
    if (anchor instanceof MouseEvent) menu.showAtMouseEvent(anchor);
    else {
      const rect = anchor.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 2 });
    }
    return true;
  }

  /**
   * The always-present "..." button.
   *
   * It exists at every width and is only *hidden by CSS* on wide rows; that is
   * the difference between "the buttons move into a menu on a narrow pane" and
   * "the buttons disappear on a narrow pane".
   */
  private addRowMenu(actions: HTMLElement, surface: { kind: MenuSurface; id?: string }): void {
    const more = actions.createEl("button", {
      cls: "sfc-btn sfc-small sfc-row-menu",
      attr: { type: "button", "aria-label": "更多操作", title: "更多操作" },
    });
    setIcon(more, "ellipsis");
    more.onclick = (event) => {
      event.stopPropagation();
      this.openSurfaceMenu(more, surface);
    };
  }

  private menuInput(surface: { kind: MenuSurface; id?: string }): MenuInput {
    const input: MenuInput = {
      canReveal: this.currentId !== null && !this.verdict && !this.revealed,
      randomOrder:
        this.sessionOrder?.reviewOrder === "random" ||
        (!this.sessionOrder && this.plugin.store.settings.reviewCardOrder === "random"),
    };
    if (surface.kind === "library-deck" && surface.id) {
      const cards = this.plugin.store.allCards;
      input.deck = {
        path: surface.id,
        hasCards: cards.some((card) => normalizeDeckPath(card.deck) === surface.id),
        childCount: 0,
        canResetOrder:
          this.plugin.store.settings.newCardOrder === "position" &&
          cards.some((card) => normalizeDeckPath(card.deck) === surface.id),
      };
      return input;
    }
    if (!surface.id) return input;
    const card = this.plugin.store.card(surface.id);
    if (card) {
      const lastOnBlock =
        Boolean(card.links?.length) &&
        Boolean(card.file && card.block) &&
        this.plugin.store.cardsForBlock(card.file, card.block ?? "").length <= 1;
      input.card = {
        id: card.id,
        suspended: card.suspended,
        hasLinks: Boolean(card.links?.length),
        hasFile: Boolean(card.file),
        lastOnBlock,
        questionKind: card.content?.kind ?? kindOf(card),
      };
    }
    return input;
  }

  private async runMenuAction(action: string, id?: string): Promise<void> {
    const card = id ? this.plugin.store.card(id) : null;
    switch (action) {
      case "study":
      case "restudy":
        if (card) this.studySingle(card.id);
        return;
      case "edit":
        if (card) this.openCardForEdit(card.id);
        return;
      case "ai-explain":
        if (card) this.openAiFieldForCard(card.id, "explanation");
        return;
      case "ai-keypoints":
        if (card) this.openAiFieldForCard(card.id, "keyPoints");
        return;
      case "ai-memory":
        if (card) {
          this.openAiFieldForCard(card.id, "explanation", "给一个顺口、好记的口诀或谐音，写进解析。");
        }
        return;
      case "link":
        if (card) this.openLinkPicker(card.id);
        return;
      case "unlink":
        if (
          card &&
          (await confirmAction(this.app, {
            title: "解除关联？",
            message: "笔记里的 ^标记 会保留，同一段落的其它卡片不受影响。",
            cta: "解除关联",
          }))
        ) {
          void this.applyCardLinks(card.id, null);
        }
        return;
      case "source":
        if (card?.file) void this.plugin.openSource(card.file);
        return;
      case "filter-deck":
        if (card) {
          this.tab = "library";
          this.libraryDeck = normalizeDeckPath(card.deck);
          this.render();
        }
        return;
      case "move-deck":
        if (card) this.openCardDeckPicker(card);
        else if (id) this.openDeckPicker(id);
        return;
      case "tags":
        if (card) {
          const value = await promptText(this.app, {
            title: "标签（逗号分隔）",
            value: (card.tags ?? []).join(", "),
            multiline: false,
            requireValue: false,
          });
          if (value !== null) {
            this.plugin.store.updateCard(card.id, {
              tags: value.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean),
              now: dayOfInstant(Date.now()),
            });
            this.plugin.store.flush();
            this.render();
          }
        }
        return;
      case "suspend":
        if (card) {
          this.plugin.store.setSuspended(card.id, !card.suspended);
          this.render();
        }
        return;
      case "bury":
        if (card) {
          this.plugin.store.bury(card.id, dayOfInstant(Date.now()));
          this.plugin.notify("今天不再出现。");
          this.render();
        }
        return;
      case "copy-id":
        if (card) {
          void navigator.clipboard?.writeText(card.id);
          this.plugin.notify("已复制卡片 id。");
        }
        return;
      case "copy-prompt":
        if (card) {
          void navigator.clipboard?.writeText(card.preview ?? card.content?.promptInline ?? "");
          this.plugin.notify("已复制题面。");
        }
        return;
      case "delete":
        if (card) void this.removeCardWithMarkerNotice(card);
        return;
      case "delete-marker": {
        if (!card?.links?.length || !card.file || !card.block) return;
        const link = card.links[0];
        if (!link) return;
        if (
          !(await confirmAction(this.app, {
            title: `删除笔记里的 ^${link.blockId} 吗？`,
            // `\\n` in the old template was a literal backslash-n on screen: the
            // message is a real newline now that a modal renders it.
            message: "这张卡会同时解除关联。这个标记已没有别的卡片在用了。",
            cta: "删除标记",
            warning: true,
          }))
        ) {
          return;
        }
        const source = this.app.vault.getAbstractFileByPath(link.file);
        if (source instanceof TFile) {
          const before = await this.app.vault.read(source);
          const escaped = link.blockId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const after = before.replace(
            new RegExp(`[ \\t]*\\^${escaped}(?![A-Za-z0-9_\\u4e00-\\u9fff-])`),
            "",
          );
          if (after !== before) await this.app.vault.modify(source, after);
        }
        this.plugin.store.setCardLinks(card.id, [], dayOfInstant(Date.now()));
        this.plugin.store.flush();
        await this.plugin.recheckLinksFor(link.file);
        this.plugin.notify("已删除段落标记并解除关联。", 5000);
        this.render();
        return;
      }
      case "reveal":
        this.reveal();
        return;
      case "undo":
        void this.undo();
        return;
      case "new-card":
        this.tab = "studio";
        this.render();
        return;
      case "rescan":
        void this.plugin.rescan(true);
        return;
      case "expand-all":
        this.setAllDecksExpanded(true);
        return;
      case "collapse-all":
        this.setAllDecksExpanded(false);
        return;
      case "rename-deck":
        if (id) {
          const value = await promptText(this.app, { title: "新的牌组名", value: id, multiline: false });
          if (value !== null && value.trim() && value.trim() !== id) {
            this.plugin.store.moveDeckCards(id, value.trim(), dayOfInstant(Date.now()));
            this.plugin.store.flush();
            this.render();
          }
        }
        return;
      case "reset-order":
        this.openReorder(id ?? "");
        return;
      case "delete-empty-deck":
        this.plugin.notify("空牌组没有卡片，移动或删除卡片后它会自然消失。");
        return;
      case "open-settings":
        this.plugin.openSettings();
        return;
      case "shuffle":
        this.reshuffles += 1;
        this.sessionOrder = {
          newOrder: this.sessionOrder?.newOrder ?? this.plugin.store.settings.newCardOrder,
          reviewOrder: "random",
        };
        this.currentId = null;
        void this.advance();
        return;
      case "open-library":
        this.tab = "library";
        this.render();
        return;
      case "undismiss-wrong":
        if (card) {
          this.plugin.dismissCard(card.id, true);
          this.render();
        }
        return;
      case "restore-wrong":
        if (card) {
          this.plugin.dismissCard(card.id, false);
          this.render();
        }
        return;
      default:
        this.plugin.notify("这个操作还没有接线。");
    }
  }

  private setAllDecksExpanded(open: boolean): void {
    const tree = buildDeckTree(this.plugin.store.allCards, { order: this.plugin.store.settings.treeDeckOrder });
    if (open) walkDeckTree(tree, (node) => this.expandedDecks.add(node.path));
    else this.expandedDecks.clear();
    this.treeInitialised = true;
    this.renderLibraryRows();
  }

  private openCardDeckPicker(card: Card): void {
    const tree = buildDeckTree(this.plugin.store.allCards, { order: this.plugin.store.settings.treeDeckOrder });
    const choices: { value: string; label: string }[] = [{ value: "", label: "Default（顶层）" }];
    for (const path of deckPaths(tree)) choices.push({ value: path, label: path });
    new DeckPickerModal(this.app, `把「${card.preview || card.id}」移到`, choices, card.deck, (value) => {
      this.plugin.store.updateCard(card.id, {
        deck: normalizeDeckPath(value || null),
        now: dayOfInstant(Date.now()),
      });
      this.plugin.store.flush();
      this.render();
    }).open();
  }

  // -- keyboard ---------------------------------------------------------
  private onKey(event: KeyboardEvent): void {
    // Never steal keys from the editor or from a text field.
    const target = event.target as HTMLElement | null;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
      return;
    }
    if (!this.containerEl.isShown()) return;
    if (this.busy) return;
    // The other tabs are forms and lists; their controls have their own keys.
    if (!this.reviewActive()) return;

    if (this.verdict || this.revealed) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void this.rate(this.defaultRating);
        return;
      }
      const index = ["1", "2", "3", "4"].indexOf(event.key);
      if (index >= 0) {
        event.preventDefault();
        void this.rate(RATINGS[index]);
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "u") {
        event.preventDefault();
        void this.undo();
      } else if (key === "b") {
        event.preventDefault();
        void this.act("bury");
      } else if (key === "@") {
        event.preventDefault();
        void this.act("suspend");
      }
      return;
    }

    // Nothing graded yet, so the keys belong to the question type.
    const card = this.currentCard();
    const kind = card ? kindOf(card) : "recall";
    if (kind === "truefalse") {
      const key = event.key.toLowerCase();
      if (key === "t" || key === "f") {
        event.preventDefault();
        this.submit({ kind: "boolean", value: key === "t" });
        return;
      }
    }
    if (kind === "choice") {
      if (event.key === "Enter") {
        event.preventDefault();
        const selected = this.reply.kind === "choice" ? this.reply.selected : [];
        if (selected.length) this.submit({ kind: "choice", selected });
        return;
      }
      const digit = Number(event.key);
      const options = card?.content?.options ?? [];
      if (Number.isInteger(digit) && digit >= 1 && digit <= 9 && digit <= options.length) {
        event.preventDefault();
        this.pickOption(digit - 1);
        return;
      }
    }
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      this.reveal();
    }
  }

  // -- the loop ---------------------------------------------------------
  /**
   * The ordering in force right now: the session override if there is one, the
   * settings otherwise.
   *
   * `salt` folds the day and the session's reshuffle count into one number, which
   * is what makes the random orders stable within a day and different across days
   * without any stored state.
   */
  private sortFor(): AgentSorter {
    const settings = this.plugin.store.settings;
    return {
      newOrder: this.sessionOrder?.newOrder ?? settings.newCardOrder,
      reviewOrder: this.sessionOrder?.reviewOrder ?? settings.reviewCardOrder,
      salt: daySalt(dayOfInstant(Date.now())) + this.reshuffles,
    };
  }

  private currentCard(): Card | null {
    return this.currentId ? this.plugin.store.card(this.currentId) : null;
  }

  /**
   * The automatic queue for today, before the user's same-day edits.
   *
   * One place builds it so the review loop, the home dashboard and the today
   * list can never disagree about how many cards are waiting.
   */
  private duePlan(): QueuePlan {
    const store = this.plugin.store;
    const settings = store.settings;
    const now = Date.now();
    const day = dayOfInstant(now);
    const filter = settings.deckFilter.trim();
    const decks = filter ? filter.split(",").map((part) => part.trim()).filter(Boolean) : [];
    const plan = buildQueue({
      cards: store.allCards,
      reviews: store.reviewEntries,
      options: {
        day,
        now,
        newLimit: settings.gameMode ? this.plugin.game.newPerDay() : settings.newPerDay,
        reviewLimit: settings.reviewsPerDay,
        decks,
        sorter: this.sortFor(),
        answeredToday: store.stillNewToday(day),
      },
    });
    this.planned = Math.max(this.planned, this.answered + plan.counts.total);
    this.lastCounts = plan.counts;
    return plan;
  }

  /** The due queue merged with today's manual additions/removals/order. */
  private todayQueueIds(): string[] {
    const day = dayOfInstant(Date.now());
    const plan = this.duePlan();
    return applyQueueEdits(plan.order, normalizeEdits(this.plugin.store.queueEdits, day), this.plugin.store.allCards, day);
  }

  private nextCardId(): string | null {
    const store = this.plugin.store;
    const day = dayOfInstant(Date.now());
    if (this.session && this.session.kind !== "due") {
      const id = nextSessionCard(this.session, store.allCards, day);
      this.planned = this.session.order.length;
      this.lastCounts = null;
      this.lastEmpty = null;
      return id && store.card(id) ? id : null;
    }
    const plan = this.duePlan();
    const ids = applyQueueEdits(plan.order, normalizeEdits(store.queueEdits, day), store.allCards, day);
    for (const candidate of ids) {
      if (store.card(candidate)) return candidate;
    }
    this.lastEmpty = decideEmpty(plan, day);
    return null;
  }
  private async advance(): Promise<void> {
    this.clearTimer();
    this.resetAnswer();
    const id = this.nextCardId();
    if (!id) {
      this.currentId = null;
      this.preview = null;
      this.render();
      // A fixed session that ran out of cards shows its completion page; only
      // the dynamic due queue waits for a learning step to come back around.
      if (this.session && this.session.kind !== "due") return;
      if (this.lastEmpty === "learning-soon") this.scheduleRetry(LEARNING_WAIT_SECONDS);
      return;
    }
    const card = this.plugin.store.card(id);
    if (!card) {
      this.currentId = null;
      this.render();
      window.setTimeout(() => void this.advance(), 0);
      return;
    }
    this.currentId = id;
    this.shownAt = Date.now();
    this.preview = this.scheduler().preview(memoryOf(card), new Date());
    this.render();
  }
  private scheduler(): Scheduler {
    const settings = this.plugin.store.settings;
    return new Scheduler({
      desiredRetention: settings.desiredRetention,
      learningSteps: settings.learningSteps,
      relearningSteps: settings.relearningSteps,
      maximumIntervalDays: settings.maximumIntervalDays,
    });
  }

  private scheduleRetry(seconds: number): void {
    this.clearTimer();
    let left = seconds;
    const tick = () => {
      const node = this.containerEl.querySelector(".sfc-countdown");
      if (node) node.setText(`下一个学习步骤还有 ${left} 秒`);
      left -= 1;
      if (left <= 0) {
        this.clearTimer();
        void this.advance();
      }
    };
    tick();
    this.timer = window.setInterval(tick, 1000);
  }

  private clearTimer(): void {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Every per-card answer field, back to "nothing answered yet". */
  private resetAnswer(): void {
    this.reply = { kind: "none" };
    this.verdict = null;
    this.revealed = false;
    this.defaultRating = this.plugin.store.settings.correctRating;
  }

  private reveal(): void {
    if (!this.currentId || this.revealed || this.verdict) return;
    this.revealed = true;
    this.render();
  }

  /**
   * Grade an answer the question type can judge.
   *
   * The verdict is stored, never acted on: the rating it implies becomes the
   * default, and the four buttons stay live below it. That is the whole design --
   * a mechanical grader that cannot be overruled turns one strict rule into a
   * corrupted interval.
   */
  private submit(response: Response): void {
    const card = this.currentCard();
    const content = card?.content;
    if (!card || !content || this.verdict) return;
    this.reply = response;
    const result = judge(content, response, this.answerRule());
    this.verdict = result;
    // Partial credit maps through the ratio table; a fully right or wrong
    // answer keeps the configured binary rating, so ordinary cards do not
    // change schedule because this feature arrived.
    this.defaultRating =
      result.correct === null
        ? this.plugin.store.settings.correctRating
        : ratingForResult(result, this.ratingRule(), this.ratioRule(content.kind));
    this.render();
  }

  private submitTyped(text: string): void {
    this.submit({ kind: "text", text });
  }

  private pickOption(index: number): void {
    const content = this.currentCard()?.content;
    if (!content || this.verdict) return;
    if (content.multi !== true) {
      // Single choice judges on the click: one option is the whole answer, so a
      // separate "submit" step would only be a second chance to change your mind.
      this.submit({ kind: "choice", selected: [index] });
      return;
    }
    const selected = new Set(this.reply.kind === "choice" ? this.reply.selected : []);
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    this.reply = { kind: "choice", selected: [...selected].sort((a, b) => a - b) };
    // In place, deliberately: a full render would drop focus and make the click
    // look like it did nothing until the next frame.
    this.paintOptions();
  }

  private answerRule(): AnswerRule {
    return answerRuleFrom(this.plugin.store.settings);
  }

  private ratingRule(): { correctRating: Rating; wrongRating: Rating } {
    const settings = this.plugin.store.settings;
    return {
      correctRating: asRating(settings.correctRating, CORRECT_RATING),
      wrongRating: asRating(settings.wrongRating, WRONG_RATING),
    };
  }

  /** The partial-credit table for a question kind. */
  private ratioRule(kind: QuestionKind): RatioRule {
    return ratioRuleFor(this.answerRule(), kind === "blank" ? "blank" : "short");
  }

  /** Whether a card is on screen, so the speak commands can enable themselves. */
  canSpeak(): boolean {
    return this.currentCard() !== null;
  }

  /** The cards the current session will still show: what a batch warm-up would cover. */
  speechWarmTarget(): { label: string; cards: Card[] } | null {
    const session = this.session;
    if (!session) return null;
    const byId = new Map(this.plugin.store.allCards.map((card) => [card.id, card]));
    const cards: Card[] = [];
    for (const id of session.order) {
      const card = byId.get(id);
      if (card) cards.push(card);
    }
    return cards.length ? { label: session.label, cards } : null;
  }

  /** Read one face of the card on screen; the service stops the previous clip. */
  speakCurrent(phase: SpeechPhase): void {
    const card = this.currentCard();
    if (!card) return;
    void this.plugin.speech.speakCard(card, phase);
  }

  private async rate(rating: Rating): Promise<void> {
    const card = this.currentCard();
    if (!card || this.busy) return;
    // Nothing has been answered yet: rating now would be grading a card nobody
    // has read.
    if (!this.verdict && !this.revealed) return;
    this.busy = true;
    const cardId = card.id;
    const durationMs = Date.now() - this.shownAt;
    const verdict = this.verdict;
    try {
      const result = this.plugin.answerCard(cardId, rating, durationMs, {
        judgedBy: !verdict || verdict.correct === null ? "self" : "auto",
        response: clipResponse(verdict?.responseText),
        override: verdict
          ? isOverrideFor(verdict, rating, this.ratingRule(), this.ratioRule(kindOf(card)))
          : false,
        ...(this.session ? { sprint: this.session.kind === "sprint", practice: this.session.practice } : {}),
        ...(this.session?.listId ? { listId: this.session.listId } : {}),
      });
      if (this.session && this.session.kind !== "due") completeSessionCard(this.session, cardId);
      // A practice session has no new interval to report, and the banner says so.
      if (result && !this.session?.practice) this.plugin.notify(`下次复习：${result.intervalLabel}`, 1500);
      await this.collectReason(cardId, rating);
      // Reading the answer here (not in the render path) keeps it in step with
      // grading: the next card does not appear until the explanation is done.
      await this.plugin.speech.autoAnswer(card);
      this.answered += 1;
      this.homeCache = null;
      this.currentId = null;
      await this.advance();
    } catch (error) {
      this.plugin.notify(`这次作答没能保存：${describe(error)}`, 8000);
    } finally {
      this.busy = false;
    }
  }

  private async undo(): Promise<void> {
    const lastId = this.session?.lastId ?? null;
    const result = this.plugin.store.undoLast();
    if (!result.undone) {
      this.plugin.notify("没有可撤销的作答");
      return;
    }
    if (this.session && lastId) rewindSession(this.session, lastId);
    this.answered = Math.max(0, this.answered - 1);
    this.plugin.notify("已撤销");
    this.currentId = null;
    await this.advance();
  }

  private async act(action: "suspend" | "bury"): Promise<void> {
    if (!this.currentId) return;
    const id = this.currentId;
    if (action === "suspend") this.plugin.store.setSuspended(id, true);
    else this.plugin.store.bury(id, dayOfInstant(Date.now()));
    this.plugin.notify(action === "suspend" ? "已暂停" : "今天不再出现");
    this.currentId = null;
    await this.advance();
  }

  // -- rendering --------------------------------------------------------
  render(): void {
    const root = this.containerEl.children[1] as HTMLElement;
    root.empty();
    root.addClass("sfc-study");
    this.renderTabs(root);
    // The page body, in its own container so the entry animation can be applied
    // to it alone. Applying it to `root` would also animate the tab bar, which
    // then appears to jump every time the user switches tabs.
    const page = root.createDiv({ cls: "sfc-page", attr: { "data-tab": this.tab } });
    // Only on an actual tab change: a re-render caused by typing in the search
    // box must not replay the animation, or every keystroke flashes the page.
    if (this.animateNextRender) page.addClass("sfc-enter");
    this.animateNextRender = false;
    switch (this.tab) {
      case "home":
        this.renderHome(page);
        return;
      case "lists":
        this.renderLists(page);
        return;
      case "studio":
        this.renderStudio(page);
        return;
      case "library":
        this.renderLibrary(page);
        return;
      case "wrong":
        this.renderWrong(page);
        return;
      case "domain":
        this.domainPanel().render(page);
        return;
      case "diagnose":
        this.diagnosePanel().render(page);
        return;
    }
  }

  private renderTabs(root: HTMLElement): void {
    const bar = root.createDiv({ cls: "sfc-tabs" });
    const wrongCount = this.wrongEntries().length;
    for (const tab of TABS) {
      const active = tab.id === this.tab;
      const button = bar.createEl("button", {
        cls: active ? "sfc-tab sfc-tab-active" : "sfc-tab",
        text: tab.label,
      });
      if (tab.id === "wrong" && wrongCount > 0) {
        button.createSpan({ cls: "sfc-tab-count", text: String(wrongCount) });
      }
      button.onclick = () => this.switchTab(tab.id);
    }
  }

  /** The domain panel is created lazily and reused across renders. */
  private diagnosePanelInstance: DiagnosePanel | null = null;

  private diagnosePanel(): DiagnosePanel {
    if (!this.diagnosePanelInstance) this.diagnosePanelInstance = new DiagnosePanel(this.plugin);
    return this.diagnosePanelInstance;
  }

  private domainPanelInstance: DomainPanel | null = null;

  private domainPanel(): DomainPanel {
    if (!this.domainPanelInstance) this.domainPanelInstance = new DomainPanel(this.plugin);
    return this.domainPanelInstance;
  }

  /** Public entry: bring the domain tab to the front. */
  showDomain(): void {
    this.switchTab("domain");
  }

  /** Open the diagnosis tab; used by the command and by other panes. */
  showDiagnose(): void {
    this.switchTab("diagnose");
  }

  /**
   * Ask for a reason code after a wrong answer.
   *
   * The label is attached to the review record that was just appended, not to
   * the card: the same card can fail for different reasons on different days,
   * and only a per-answer label can tell a knowledge gap from a slip.
   */
  private async collectReason(cardId: string, rating: Rating): Promise<void> {
    if (rating >= 3 || !this.plugin.store.settings.reviewCollectReason) return;
    const entry = this.plugin.store.reviews[this.plugin.store.reviews.length - 1];
    if (!entry || entry.cardId !== cardId) return;
    const choice = await chooseReason(this.app);
    if (!choice) return;
    const tree = buildSkillTree(this.plugin.store.allCards, this.plugin.store.cardLists);
    const node = nodeForCard(tree, cardId);
    this.plugin.store.recordReason({
      reviewId: entry.id,
      cardId,
      ...(node ? { nodeId: node.id } : {}),
      code: choice.code,
      ...(choice.sub ? { sub: choice.sub } : {}),
      at: new Date().toISOString(),
      source: "answer",
    });
  }

  /**
   * Drill an explicit set of cards outside the normal queue.
   *
   * The diagnosis page hands over a training group's card ids here, so "practise
   * this weak group" does not have to create a card list just to schedule it.
   */
  startCards(ids: string[], label: string): void {
    if (!ids.length) return;
    this.exitSession();
    this.session = startSession({ kind: "list", label, order: [...ids] });
    this.planned = ids.length;
    this.answered = 0;
    this.tab = "lists";
    this.animateNextRender = true;
    void this.advance();
  }

  private switchTab(tab: StudyTab): void {
    if (this.tab === tab) return;
    if (tab !== "lists") this.listDetailId = null;
    this.tab = tab;
    // Set before rendering, consumed by the render itself. Kept as a flag rather
    // than passed down so every other call site of `render` stays still.
    this.animateNextRender = true;
    // The lists tab owns both the list manager and the running session; its
    // render decides which one to show, so no tab needs a queue side effect.
    this.render();
  }
  // -- review session / today list --------------------------------------
  private reviewActive(): boolean {
    return this.session !== null || this.currentId !== null;
  }

  private renderSession(root: HTMLElement): void {
    if (this.session) this.renderSessionBanner(root);
    const card = this.currentCard();
    if (card) {
      const cardPanel = root.createDiv({ cls: "sfc-panel sfc-review-panel" });
      const cardBody = cardPanel.createDiv({ cls: "sfc-panel-body" });
      this.renderCard(cardBody, card);
      if (!this.session || this.session.kind === "due") this.renderTodayPreview(root);
      return;
    }
    if (this.session && this.session.kind !== "due") {
      this.renderSessionDone(root);
      return;
    }
    this.renderEmpty(root);
  }

  /**
   * The next cards in today's queue, with a remove button on each.
   *
   * This is the today list, visible from the review loop: removing a card here
   * only means "not today", and the button says so.
   */
  private renderTodayPreview(root: HTMLElement): void {
    const ids = this.todayQueueIds().filter((id) => id !== this.currentId);
    if (!ids.length) return;
    const box = root.createDiv({ cls: "sfc-panel sfc-today-preview" });
    const head = box.createDiv({ cls: "sfc-panel-head" });
    head.createSpan({ cls: "sfc-panel-title", text: "今日列表" });
    head.createSpan({ cls: "sfc-muted sfc-small", text: `${ids.length} 张待复习` });
    const actions = head.createDiv({ cls: "sfc-panel-actions" });
    const edit = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "编辑" });
    edit.onclick = () => this.openTodayListEditor();
    const body = box.createDiv({ cls: "sfc-panel-body" });
    for (const id of ids.slice(0, 5)) {
      const card = this.plugin.store.card(id);
      if (!card) continue;
      const row = body.createDiv({ cls: "sfc-upcoming-row" });
      row.createSpan({ cls: "sfc-upcoming-rank", text: "" });
      const text = row.createSpan({ cls: "sfc-upcoming-text", text: card.preview || card.content?.promptInline || card.id });
      text.onclick = () => void this.openCardInQueue(card.id);
      const remove = row.createEl("button", {
        cls: "sfc-icon",
        attr: { type: "button", "aria-label": "今天不再出现", title: "今天不再出现" },
      });
      setIcon(remove, "x");
      remove.onclick = (event) => {
        event.stopPropagation();
        this.removeTodayCard(card.id);
      };
    }
  }

  private async openCardInQueue(id: string): Promise<void> {
    const card = this.plugin.store.card(id);
    if (!card) return;
    this.session = startSession({ kind: "due", label: "今日列表" });
    this.currentId = id;
    this.resetAnswer();
    this.tab = "lists";
    this.shownAt = Date.now();
    this.preview = this.scheduler().preview(memoryOf(card), new Date());
    this.render();
  }

  private removeTodayCard(id: string): void {
    const day = dayOfInstant(Date.now());
    const edits = normalizeEdits(this.plugin.store.queueEdits, day);
    this.plugin.store.setQueueEdits(removeFromToday(edits, id));
    this.plugin.store.flush();
    this.plugin.notify("今天不再出现；到期时间不变。", 4000);
    this.render();
  }
  /**
   * The ordering in force, and the way to change it.
   *
   * One button rather than two dropdowns in the header: the pane has four tabs
   * and a progress bar already, and the common case is someone who set an order
   * once and wants to see what it is. The detail lives in the modal, which is
   * also where "just for today" and "make it the default" can be told apart --
   * a distinction that has nowhere to live in a dropdown.
   */
  private renderSortBar(root: HTMLElement): void {
    const sorter = this.sortFor();
    const bar = root.createDiv({ cls: "sfc-sort-bar" });
    const button = bar.createEl("button", { cls: "sfc-btn sfc-small sfc-sort-button" });
    button.createSpan({ cls: "sfc-muted", text: "新卡" });
    button.createSpan({ text: orderLabel(sorter.newOrder) });
    button.createSpan({ cls: "sfc-muted", text: "· 复习" });
    button.createSpan({ text: orderLabel(sorter.reviewOrder) });
    button.onclick = () => this.openSortModal();

    if (this.sessionOrder) {
      // Said out loud when the session differs from the settings: without it the
      // next reload looks like the order changed on its own.
      bar.createSpan({ cls: "sfc-muted sfc-small", text: "本次已临时更改" });
      const reset = bar.createEl("button", { cls: "sfc-btn sfc-small", text: "恢复默认" });
      reset.onclick = () => {
        this.sessionOrder = null;
        this.refresh();
      };
    }
    if (sorter.newOrder === "position" && !isArranged(this.plugin.store.allCards)) {
      // The mode is on and has nothing to act on. That looks like a bug unless
      // it is said out loud, along with where to fix it.
      bar.createSpan({
        cls: "sfc-muted sfc-small",
        text: "还没有安排过顺序，可到卡片库「手动排序」",
      });
    }
  }

  /** Choose the ordering: for this session, or as the new default. */
  private openSortModal(): void {
    const sorter = this.sortFor();
    new SortModal(this.app, {
      newOrder: sorter.newOrder,
      reviewOrder: sorter.reviewOrder,
      random: sorter.newOrder === "random" || sorter.reviewOrder === "random",
    }, {
      apply: (choice, persist) => {
        if (persist) {
          this.plugin.store.updateSettings({
            newCardOrder: choice.newOrder,
            reviewCardOrder: choice.reviewOrder,
          });
          this.sessionOrder = null;
        } else {
          this.sessionOrder = { ...choice };
        }
        this.plugin.notify(
          persist
            ? `已设为默认：新卡${orderLabel(choice.newOrder)}，复习${orderLabel(choice.reviewOrder)}。`
            : `本次生效：新卡${orderLabel(choice.newOrder)}，复习${orderLabel(choice.reviewOrder)}。`,
          6000,
        );
        this.refresh();
      },
      reshuffle: () => {
        // Moves the salt, so the random orders change now while staying stable
        // for the rest of the session and the day.
        this.reshuffles += 1;
        this.plugin.notify("已换一个随机顺序。", 4000);
        void this.advance();
      },
    }).open();
  }

  private renderSessionBanner(root: HTMLElement): void {
    const session = this.session;
    if (!session) return;
    const remaining = session.kind === "due" ? Math.max(0, this.todayQueueIds().length) : sessionRemaining(session);
    const banner = root.createDiv({ cls: "sfc-panel sfc-session-banner" });
    const head = banner.createDiv({ cls: "sfc-panel-head" });
    head.createSpan({ cls: "sfc-panel-title", text: session.label });
    head.createSpan({ cls: "sfc-muted sfc-small", text: `剩余 ${remaining} 张` });
    if (session.practice) head.createSpan({ cls: "sfc-badge sfc-warn", text: "练习模式" });
    head.createDiv({ cls: "sfc-panel-actions" });
    banner.createDiv({
      cls: "sfc-muted sfc-small",
      text:
        session.kind === "sprint"
          ? "手动挑出来的卡片不受到期日限制；作答按设置决定是否写回调度。"
          : session.practice
            ? "练习模式：作答会记进历史，但不会改变复习间隔。"
            : "列表里的卡片按设定的顺序复习；到期的排期照常更新。",
    });
    // The game layer is a mode, so it is asked for here rather than being
    // built into the banner: with it off the banner is byte-for-byte what it
    // was before this feature existed.
    // Only a due-queue session has a meaningful node. A card-list, sprint or
    // wrong-answer session used to be attributed to the first deckFilter entry,
    // which put another node's name and stability on the HUD (and into
    // game.json). Those sessions now simply do not show the expedition.
    if (
      session.kind === "due" &&
      this.plugin.store.settings.gameMode &&
      this.plugin.store.settings.gameHud
    ) {
      const deck = this.plugin.game.sessionDeck() ?? this.plugin.store.settings.deckFilter.split(",")[0].trim();
      if (deck) this.plugin.game.ensureExpedition(deck);
      renderExpeditionCard(banner, this.plugin.game.snapshot());
      renderDomainHud(banner, this.plugin.game.live());
    }
    const exit = banner.createDiv({ cls: "sfc-actions" }).createEl("button", { cls: "sfc-btn sfc-small", text: "退出" });
    exit.onclick = () => {
      this.exitSession();
      this.render();
    };
  }

  private exitSession(): void {
    this.session = null;
    this.currentId = null;
    this.answered = 0;
    this.planned = 0;
  }

  private restartSession(reshuffle: boolean): void {
    const session = this.session;
    if (!session) return;
    let order = [...session.order];
    if (session.kind === "list" && session.listId) {
      const list = this.plugin.store.cardLists.find((entry) => entry.id === session.listId);
      if (list) order = cardListQueue(list, this.plugin.store.allCards, { day: dayOfInstant(Date.now()), now: Date.now(), salt: Date.now() });
    }
    this.session = startSession({
      kind: session.kind,
      label: session.label,
      order,
      ...(session.listId ? { listId: session.listId } : {}),
      practice: session.practice,
    });
    if (reshuffle) reshuffleSession(this.session, this.plugin.store.allCards, Date.now());
    this.answered = 0;
    this.planned = order.length;
    void this.advance();
  }

  private renderSessionDone(root: HTMLElement): void {
    const session = this.session;
    if (!session) return;
    const box = root.createDiv({ cls: "sfc-panel sfc-session-done" });
    const body = box.createDiv({ cls: "sfc-panel-body" });
    body.createEl("h4", { text: "这一轮复习完成" });
    body.createDiv({
      cls: "sfc-muted",
      text: `${session.label}  本轮回答 ${session.done.size} 张${session.practice ? "  练习模式未写调度" : ""}。`,
    });
    if (this.plugin.store.settings.gameMode) {
      const report = this.plugin.game.finishSession();
      if (report) renderSessionReport(body, report);
    }
    const row = body.createDiv({ cls: "sfc-actions" });
    const again = row.createEl("button", { cls: "sfc-btn sfc-primary", text: "再复习一遍" });
    again.onclick = () => this.restartSession(false);
    const shuffle = row.createEl("button", { cls: "sfc-btn", text: "随机顺序重来" });
    shuffle.onclick = () => this.restartSession(true);
    const back = row.createEl("button", { cls: "sfc-btn", text: "返回卡列表" });
    back.onclick = () => {
      this.exitSession();
      this.render();
    };
  }
  private renderCard(root: HTMLElement, card: Card): void {
    root.setAttribute("data-review-card-id", card.id);
    const meta = root.createDiv({ cls: "sfc-meta" });
    this.paintCardMeta(meta, card);

    // The two faces are separate on purpose: a question and an answer that look
    // alike are read as one block, and the moment of checking your answer
    // disappears into the page.
    const questionFace = root.createDiv({ cls: "sfc-face sfc-face-question" });
    const faceLabel = questionFace.createDiv({ cls: "sfc-face-label" });
    faceLabel.createSpan({ text: "题目" });
    const faceTools = faceLabel.createDiv({ cls: "sfc-face-tools" });
    const speakQuestion = faceTools.createEl("button", { cls: "sfc-btn sfc-btn-quiet", text: "朗读题目" });
    speakQuestion.onclick = () => this.speakCurrent("question");
    const speakAnswer = faceTools.createEl("button", { cls: "sfc-btn sfc-btn-quiet", text: "朗读答案" });
    speakAnswer.onclick = () => this.speakCurrent("answer");
    const question = questionFace.createDiv({ cls: "sfc-question" });
    void this.promptText(card).then((text) => {
      question.empty();
      void renderMarkdown(this.app, this, question, text, card.file);
    });
    if (!this.revealed && !this.verdict) {
      questionFace.createDiv({ cls: "sfc-reveal-hint", text: "空格 / 点下方按钮显示答案" });
    }

    this.renderInteraction(root, card);
    // Reading happens once per card: the guard lives in the service, not here,
    // because this render runs again on reveal and on grading.
    void this.plugin.speech.autoSpeak(card);

    if (this.verdict || this.revealed) {
      this.renderVerdict(root, card);
      this.renderRatingRow(root, card);
    }
  }

  /** The metadata strip, which is the only part of a card a scan can change. */
  private paintCardMeta(meta: HTMLElement, card: Card): void {
    meta.empty();
    meta.createSpan({ cls: "sfc-chip", text: KIND_LABEL[kindOf(card)] });
    meta.createSpan({ cls: `sfc-badge sfc-${card.state}`, text: STATE_LABEL[card.state] });
    meta.createSpan({ cls: "sfc-muted", text: card.deck });
    if (card.orphaned || card.linkState === "missing") {
      // A blank card with a template still works from its snapshot after the
      // passage moves, so "the source is gone" would overstate it. Say what
      // actually happened: the holes are showing the saved copy.
      const drifted = card.content?.kind === "blank" && Boolean(card.content.template);
      meta.createSpan({ cls: "sfc-badge sfc-warn", text: drifted ? "定位已漂移（用快照）" : "来源已失效" });
    }
    for (const tag of card.tags.slice(0, 6)) meta.createSpan({ cls: "sfc-tag", text: `#${tag}` });
  }

  /**
   * The question side.
   *
   * A v0.2 card decides what it shows (`cardPrompt`: the live passage, the typed
   * question, or both). A card migrated from v0.1 has content too -- the
   * migration fills in a `live` prompt with nothing in it -- but it has no links
   * and no typed question, so the honest reading of it is still "the front half
   * of the line it was parsed from". Falling through to `cardPrompt` for those
   * would show the stored *preview*, which is the answer side.
   */
  private async promptText(card: Card): Promise<string> {
    const content = card.content;
    const authored = !!content && ((content.promptInline ?? "").trim().length > 0 || (card.links ?? []).length > 0);
    if (authored) {
      const sides = await this.plugin.cardPrompt(card.id);
      const prompt = (sides?.prompt ?? "").trim();
      if (prompt) return prompt;
    }
    const sides = await this.plugin.cardSides(card.id);
    return sides?.front ?? card.preview ?? "";
  }

  private async answerBody(card: Card): Promise<string> {
    const stored = (card.content?.answer ?? "").trim();
    if (stored) return stored;
    const sides = await this.plugin.cardSides(card.id);
    return answerBodyText(card, sides?.back);
  }

  /** The answer a mechanical grader would have accepted, in one line. */
  private correctAnswerText(card: Card): string {
    return correctAnswerTextOf(card);
  }

  /** The control the current question kind is answered with. */
  private renderInteraction(root: HTMLElement, card: Card): void {
    const content = card.content;
    const kind = kindOf(card);
    const done = this.verdict !== null || this.revealed;

    if (kind === "choice") {
      // An empty option list is a data problem, not a recall card. Saying so is
      // the difference between "I can fix this in ten seconds" and "the plugin
      // is broken": the old fall-through rendered a plain 显示答案 button on a
      // card the user had explicitly built as multiple choice.
      if ((content?.options ?? []).length > 0) this.renderOptions(root, content as CardContent, done, card);
      else this.renderMissingOptions(root, card);
      return;
    }
    if (kind === "truefalse") {
      if (!done) this.renderTrueFalse(root);
      return;
    }
    if (kind === "blank") {
      const markers = slotsOf(content?.template ?? "");
      const blanks = (content?.blanks ?? []).filter((blank) =>
        blank.answers.some((answer) => answer.trim().length > 0),
      );
      // With a template the inputs stay on screen after grading too, painted
      // green/red in place -- the result belongs on the hole, not in a summary
      // somewhere below it.
      if (content && markers.length && blanks.length) this.renderClozeInputs(root, content, done);
      else if (!done && content && blanks.length) this.renderTypedInput(root, content, kind);
      // A blank card migrated from v0.1 has neither answers nor a template.
      // Showing a 判卷 button there produced a button whose only possible
      // output was 自行判卷; asking the reader to show the answer and self-grade
      // is the honest control.
      else this.renderRevealOnly(root);
      return;
    }
    const typed =
      kind === "short" || (kind === "custom" && content?.custom?.grader === "accept");
    if (typed) {
      if (!done && content) this.renderTypedInput(root, content, kind);
      return;
    }
    if (done) return;
    // recall / essay / custom-with-self-grading: the four buttons are the
    // grading, so the only control is "show me the answer".
    this.renderRevealOnly(root);
  }

  /** The one control a self-graded card has. */
  private renderRevealOnly(root: HTMLElement): void {
    const row = root.createDiv({ cls: "sfc-actions" });
    const reveal = row.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "显示答案" });
    reveal.createEl("kbd", { text: "空格" });
    reveal.onclick = () => this.reveal();
  }

  /**
   * A template rendered inline: `[text] 0 [text] 1 `.
   *
   * Every hole gets its own input, and each carries `data-slot`, so answers are
   * keyed by ordinal instead of fill order -- filling the second hole first
   * must produce the same verdict as filling them left to right.
   */
  private renderClozeInputs(root: HTMLElement, content: CardContent, done = false): void {
    const template = content.template ?? "";
    const slots = slotsOf(template);
    const blankSlots = resolvedSlots(template, content.blanks ?? []);
    const initial = new Map<number, string>();
    if (this.reply.kind === "blanks") for (const value of this.reply.values) initial.set(value.slot, value.text);
    const holder = root.createDiv({ cls: "sfc-cloze" });
    const inputs: HTMLInputElement[] = [];
    for (const segment of splitTemplate(template)) {
      if (segment.kind === "text") {
        const span = holder.createSpan({ cls: "sfc-cloze-text" });
        if (segment.text) void renderMarkdown(this.app, this, span, segment.text, this.currentCard()?.file ?? "");
        continue;
      }
      const ordinal = slots.indexOf(segment.slot);
      // Explicit slots may be stored out of array order; resolve back to the
      // row that belongs to this marker rather than assuming array position.
      const blank = (content.blanks ?? [])[blankSlots.indexOf(segment.slot)];
      const expected = blank?.answers.find((answer) => answer.trim().length > 0) ?? "";
      const input = holder.createEl("input", {
        cls: "sfc-blank-input",
        attr: {
          type: "text",
          "data-slot": String(segment.slot),
          placeholder: blank?.cue || `第 ${ordinal + 1} 空`,
          // The box starts at the expected answer's width so a long term does
          // not end up in a six-character box; the CSS minimum keeps it sane.
          size: String(Math.max(6, Math.min(28, expected.length + 2))),
        },
      });
      input.value = initial.get(segment.slot) ?? "";
      if (done) {
        const item = this.verdict?.items?.[ordinal];
        if (item) {
          // Two classes rather than a ternary inside addClass: the static UI
          // guard reads literal class names, and it should see both states.
          if (item.correct) input.addClass("sfc-blank-ok");
          else input.addClass("sfc-blank-bad");
          if (!item.correct) {
            input.setAttribute("aria-invalid", "true");
            holder.createSpan({
              cls: "sfc-blank-expected",
              text: `你的：${item.given || "（空）"}  正确：${item.expected}`,
            });
          }
        }
        input.readOnly = true;
      } else {
        input.oninput = () => {
          this.reply = this.clozeResponse();
        };
        input.onkeydown = (event) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          const index = inputs.indexOf(input);
          if (index >= 0 && index < inputs.length - 1) {
            inputs[index + 1].focus();
            return;
          }
          const answer = this.clozeResponse();
          if (answer.kind === "blanks") this.submit(answer);
        };
      }
      inputs.push(input);
    }

    if (!done) {
      const row = root.createDiv({ cls: "sfc-actions" });
      const submit = row.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "判卷" });
      submit.createEl("kbd", { text: "回车" });
      submit.onclick = () => {
        const answer = this.clozeResponse();
        if (answer.kind === "blanks") this.submit(answer);
      };
      // Typing is the whole interaction; take the caret only when this pane
      // already owns the keyboard.
      if (this.ownsFocus()) window.setTimeout(() => inputs[0]?.focus(), 0);
    }
  }

  /** Read the live cloze inputs back into a slot-keyed response. */
  private clozeResponse(): Response {
    const values = Array.from(this.containerEl.querySelectorAll<HTMLInputElement>(".sfc-blank-input"))
      .map((input) => ({ slot: Number(input.dataset.slot), text: input.value }))
      .filter((value) => Number.isInteger(value.slot));
    return { kind: "blanks", values };
  }

  private renderOptions(root: HTMLElement, content: CardContent, done: boolean, card: Card): void {
    const options = content.options ?? [];
    const list = root.createDiv({ cls: "sfc-options" });
    options.forEach((option, index) => {
      const row = list.createEl("button", {
        cls: "sfc-option",
        // The index lives on the element, so one listener can serve every
        // option and the row itself is never the thing holding state.
        attr: { type: "button", "data-option-index": String(index) },
      });
      row.createSpan({ cls: "sfc-option-letter", text: optionLetter(index) });
      const label = row.createSpan({ cls: "sfc-option-text" });
      // Options are Markdown like every other text field; plain text made
      // "**bold**" and "[[links]]" show their punctuation instead.
      void renderMarkdown(this.app, this, label, option.text, card.file);
    });
    // One delegated listener, attached once. Rebuilding the rows is what used
    // to eat a multi-select click's feedback (and its focus) before the user
    // could see it.
    list.onclick = (event) => {
      const target = event.target as HTMLElement | null;
      const hit = target?.closest<HTMLElement>("[data-option-index]");
      if (!hit || !list.contains(hit)) return;
      const index = Number(hit.dataset.optionIndex);
      if (!Number.isInteger(index)) return;
      this.pickOption(index);
    };
    this.paintOptions();
    if (!done) {
      const row = root.createDiv({ cls: "sfc-actions" });
      row.createDiv({
        cls: "sfc-muted sfc-small",
        text: content.multi === true ? "多选：点选后按回车提交" : "单选：点一下即判卷",
      });
      if (content.multi === true) {
        // Enter is the shortcut, not the only way in: a multi-select question
        // needs a control a mouse can press.
        const submit = row.createEl("button", {
          cls: "sfc-btn sfc-small sfc-primary sfc-option-submit",
          text: "提交作答",
          attr: { type: "button" },
        });
        submit.onclick = () => {
          const picked = this.reply.kind === "choice" ? this.reply.selected : [];
          if (picked.length) this.submit({ kind: "choice", selected: picked });
        };
      }
    }
  }

  /** Repaint option state in place; never reconstructs the rows. */
  private paintOptions(): void {
    const content = this.currentCard()?.content;
    const options = content?.options ?? [];
    const picked = this.reply.kind === "choice" ? this.reply.selected : [];
    const verdict = this.verdict;
    this.containerEl.querySelectorAll<HTMLElement>(".sfc-option").forEach((row) => {
      const index = Number(row.dataset.optionIndex);
      const option = options[index];
      if (!option || !Number.isInteger(index)) return;
      const isPicked = picked.includes(index);
      row.classList.toggle("sfc-option-picked", isPicked);
      row.setAttribute("aria-pressed", String(isPicked));
      // Three states, not two: a missed correct option is a different mistake
      // from a picked wrong one, and they need different fixes.
      row.classList.toggle("sfc-option-correct", !!verdict && option.correct && isPicked);
      row.classList.toggle("sfc-option-missed", !!verdict && option.correct && !isPicked);
      row.classList.toggle("sfc-option-wrong", !!verdict && !option.correct && isPicked);
    });
    const submit = this.containerEl.querySelector<HTMLButtonElement>(".sfc-option-submit");
    if (submit) submit.disabled = picked.length === 0;
  }

  /** A choice card whose options never made it into the structured field. */
  private renderMissingOptions(root: HTMLElement, card: Card): void {
    const box = root.createDiv({ cls: "sfc-warn-block" });
    box.createDiv({ cls: "sfc-warn-title", text: "这张卡没有选项数据" });
    box.createDiv({
      cls: "sfc-muted sfc-small",
      text: "选项只写在题干文字里时无法判卷。请把选项填进卡片编辑页的「选项」栏。",
    });
    const row = root.createDiv({ cls: "sfc-actions" });
    const fix = row.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "去编辑" });
    fix.onclick = () => this.openCardForEdit(card.id);
  }

  private renderTrueFalse(root: HTMLElement): void {
    const row = root.createDiv({ cls: "sfc-actions" });
    for (const value of [true, false]) {
      const button = row.createEl("button", { cls: "sfc-btn sfc-primary", text: value ? "真" : "假" });
      button.createEl("kbd", { text: value ? "T" : "F" });
      button.onclick = () => this.submit({ kind: "boolean", value });
    }
  }

  private renderTypedInput(root: HTMLElement, content: CardContent, kind: QuestionKind): void {
    const cue = kind === "blank" ? (content.blanks?.[0]?.cue ?? "") : "";
    const input = root.createEl("input", {
      cls: "sfc-answer-input",
      attr: { type: "text", placeholder: cue || "在这里作答，回车判卷" },
    });
    input.value = this.reply.kind === "text" ? this.reply.text : "";
    input.oninput = () => {
      this.reply = { kind: "text", text: input.value };
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      this.submitTyped(input.value);
    };
    const row = root.createDiv({ cls: "sfc-actions" });
    const submit = row.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "判卷" });
    submit.createEl("kbd", { text: "回车" });
    submit.onclick = () => this.submitTyped(input.value);
    // Typing is the whole interaction, so the caret belongs in the box -- but
    // only when this pane already owns the keyboard. Otherwise a background scan
    // would pull the caret out of the note the user is writing.
    if (this.ownsFocus()) window.setTimeout(() => input.focus(), 0);
  }

  /** Does this pane own the keyboard right now? */
  private ownsFocus(): boolean {
    const active = document.activeElement;
    return !active || active === document.body || this.containerEl.contains(active);
  }

  private renderVerdict(root: HTMLElement, card: Card): void {
    const verdict = this.verdict;
    const head = root.createDiv({ cls: "sfc-verdict" });
    const label = head.createSpan({ cls: "sfc-verdict-label" });
    if (verdict?.correct === true) label.addClass("sfc-verdict-ok");
    else if (verdict?.correct === false) label.addClass("sfc-verdict-bad");
    label.setText(verdict?.correct === true ? "判对了" : verdict?.correct === false ? "判错了" : "自行判卷");

    const correct = this.correctAnswerText(card);
    if (verdict?.correct === false && correct) {
      head.createSpan({ cls: "sfc-correct", text: `正确答案：${correct}` });
    }
    const ratio = verdict?.ratio;
    if (typeof ratio === "number" && Number.isFinite(ratio)) {
      head.createSpan({ cls: "sfc-ratio", text: `得分 ${Math.round(ratio * 100)}%` });
    }

    // Why the verdict came out the way it did. A mechanical grader will always
    // have edge cases; showing the evidence is more honest than raising the
    // threshold until the edge cases stop being visible.
    const items = verdict?.items ?? [];
    if (items.length) {
      const table = root.createDiv({ cls: "sfc-verdict-items" });
      for (const item of items.slice(0, 12)) {
        const row = table.createDiv({ cls: "sfc-verdict-item" });
        row.createSpan({
          cls: `sfc-item-mark ${item.correct ? "sfc-verdict-ok" : "sfc-verdict-bad"}`,
          text: item.correct ? "" : "",
        });
        row.createSpan({ cls: "sfc-item-label", text: item.label });
        row.createSpan({ cls: "sfc-item-given", text: item.given || "（空）" });
        if (!item.correct) row.createSpan({ cls: "sfc-item-expected", text: `应为：${item.expected}` });
        if (typeof item.ratio === "number" && Number.isFinite(item.ratio) && item.ratio < 1) {
          row.createSpan({ cls: "sfc-item-ratio", text: `${Math.round(item.ratio * 100)}%` });
        }
      }
    }

    const answerFace = root.createDiv({ cls: "sfc-face sfc-face-answer" });
    if (verdict?.correct === true) answerFace.addClass("is-good");
    else if (verdict?.correct === false) answerFace.addClass("is-bad");
    answerFace.createDiv({ cls: "sfc-face-label", text: "答案" });
    const answer = answerFace.createDiv({ cls: "sfc-answer" });
    const holder = answer.createDiv({ cls: "sfc-answer-body" });
    // The answer side is re-read from the note so an edit shows up without a
    // rescan, and so nothing is duplicated into the plugin's own state.
    void this.answerBody(card).then((text) => {
      holder.empty();
      if (text) void renderMarkdown(this.app, this, holder, text, card.file);
      else holder.createSpan({ cls: "sfc-muted", text: "这张卡没有答案内容。" });
    });

    const points = card.content?.keyPoints ?? [];
    if (points.length) {
      const list = root.createDiv({ cls: "sfc-points" });
      for (const point of points) {
        const row = list.createDiv({ cls: "sfc-point-row" });
        row.createSpan({ text: point.required ? "★" : "☆" });
        row.createSpan({ text: point.text });
      }
    }

    const explanation = (card.content?.explanation ?? "").trim();
    if (explanation) {
      const box = answerFace.createDiv({ cls: "sfc-explanation" });
      void renderExplanation(this.app, this, box, explanation, card.file);
    }
    if (this.plugin.store.settings.gameMode && this.plugin.game.lastDelta) {
      renderConsolidationPulse(root, this.plugin.game.lastDelta.deltaS, this.plugin.game.lastDelta.rating);
    }
    const extra = (card.content?.body ?? "").trim();
    if (extra) {
      const box = root.createDiv({ cls: "sfc-extra" });
      void renderMarkdown(this.app, this, box, extra, card.file);
    }

    root.createDiv({ cls: "sfc-stats sfc-muted" }).setText(
      `复习 ${card.reps} 次 · 遗忘 ${card.lapses} 次 · 间隔 ${Math.round(card.intervalDays)} 天 · ` +
        `用时 ${formatDuration(Date.now() - this.shownAt)}`,
    );
  }

  /**
   * Report once, to the console and on screen, if a rating button shows no word.
   *
   * The label is the button's own text now, so this is a backstop rather than the
   * main defence: it fires only if a rule somewhere sets the button's colour to
   * its own background, or hides its text nodes. The numbers it prints are what
   * identifies such a rule.
   */
  private checkRatingLabel(row: HTMLElement): void {
    const button = row.querySelector<HTMLElement>("button.sfc-btn");
    if (!button || !button.isConnected) return;
    const style = window.getComputedStyle(button);
    const text = (button.textContent ?? "").trim();
    const words = text.replace(/[\d\s.:-]+/g, "");
    const box = button.getBoundingClientRect();
    const speechless =
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number.parseFloat(style.opacity) === 0 ||
      box.width < 1 ||
      box.height < 1 ||
      // Nothing but the interval and the key hint survived.
      words.length === 0;
    if (!speechless) return;
    const detail = {
      text,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      fontSize: style.fontSize,
      color: style.color,
      backgroundColor: style.backgroundColor,
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      width: box.width,
      height: box.height,
      className: button.className,
    };
    console.warn("[sfc-flashcards] 评分按钮上没有文字了，样式被外部规则改掉了。", detail);
    // Said on screen too, once: a console-only report is one the user has to
    // already suspect something to go looking for.
    new Notice(
      "评分按钮上没有文字了（忘记/困难/良好/简单）。" +
        "详情已输出到控制台（Ctrl+Shift+I → Console），把那条发给我就能定位。",
      15000,
    );
  }

  private renderRatingRow(root: HTMLElement, card: Card): void {
    const labels = this.preview ?? { again: "-", hard: "-", good: "-", easy: "-" };
    const row = root.createDiv({ cls: "sfc-actions sfc-rating" });
    // The stylesheet is written so the label cannot be clipped or wrapped, so if
    // it is not on screen then something outside this plugin removed it -- a
    // theme rule winning the cascade is the usual reason. Rather than leave four
    // buttons reading "1 min" with no explanation, say once (in the console, with
    // the numbers needed to identify the culprit) that the label is missing.
    if (!this.ratingLabelChecked) {
      this.ratingLabelChecked = true;
      window.setTimeout(() => this.checkRatingLabel(row), 0);
    }
    RATINGS.forEach((rating, index) => {
      const label = RATING_LABELS[rating];
      // The label is the button's *own text*, not a span inside it.
      //
      // That is deliberate, and it cost a real bug to learn: as a child span it
      // could be hidden by any rule that matches spans inside buttons -- in one
      // environment it was, leaving four buttons reading "1 min" with no word on
      // them, and nothing in this plugin's own stylesheet explained it. A direct
      // text node cannot be hidden without hiding the button, and the button
      // itself is obviously visible.
      const button = row.createEl("button", {
        cls: `sfc-btn sfc-${label}`,
        text: RATING_TEXT[rating],
      });
      if (rating === this.defaultRating) button.addClass("sfc-rating-default");
      button.createSpan({ cls: "sfc-btn-interval", text: labels[label as keyof IntervalPreview] });
      button.createEl("kbd", { text: String(index + 1) });
      button.onclick = () => void this.rate(rating);
    });
    root.createDiv({
      cls: "sfc-muted sfc-small",
      text: `按回车接受默认档「${RATING_TEXT[this.defaultRating]}」，或按 1-4 另选一档。`,
    });

    const secondary = root.createDiv({ cls: "sfc-secondary" });
    const add = (label: string, hint: string, handler: () => void) => {      const button = secondary.createEl("button", { cls: "sfc-btn sfc-small", text: label });
      button.createEl("kbd", { text: hint });
      button.onclick = handler;
    };
    add("撤销", "U", () => void this.undo());
    add("暂停", "@", () => void this.act("suspend"));
    add("今天不再出现", "B", () => void this.act("bury"));
    // Reachable while the card is on screen, which is when a wrong question or a
    // misleading answer is actually noticed -- not later, from the library.
    const edit = secondary.createEl("button", { cls: "sfc-btn sfc-small", text: "编辑这张卡" });
    edit.onclick = () => this.openCardForEdit(card.id);
    const open = secondary.createEl("button", { cls: "sfc-btn sfc-small", text: "打开笔记" });
    open.onclick = () => void this.plugin.openSource(card.file);
  }

  private renderEmpty(root: HTMLElement): void {
    root.removeAttribute("data-review-card-id");
    const box = root.createDiv({ cls: "sfc-empty" });

    if (this.lastEmpty === "learning-soon") {
      box.createEl("h4", { text: "学习步骤马上回来" });
      box.createDiv({ cls: "sfc-muted sfc-countdown", text: "等待中……" });
      return;
    }
    if (this.lastEmpty === "quota-reached") {
      box.createEl("h4", { text: "今天到此为止" });
      box.createDiv({
        cls: "sfc-muted",
        text: "今天的新卡额度已经用完。复习卡和学习步骤仍然照常计算。",
      });
    } else {
      box.createEl("h4", { text: "全部完成" });
      const counts = this.lastCounts;
      const decks = this.plugin.store.settings.deckFilter.trim();
      box.createDiv({
        cls: "sfc-muted",
        text: decks
          ? `${decks} 里暂时没有到期的卡片。`
          : "暂时没有到期的卡片。到「制卡」页把一段笔记做成卡片，这里就会有内容。",
      });
      if (counts) {
        box.createDiv({
          cls: "sfc-muted sfc-small",
          text: `当前可学：新卡 ${counts.new} · 学习 ${counts.learning} · 复习 ${counts.review}`,
        });
      }
    }

    if (this.plugin.store.settings.gameMode) {
      const report = this.plugin.game.finishSession();
      if (report) renderSessionReport(box, report);
    }

    const row = box.createDiv({ cls: "sfc-actions" });
    const again = row.createEl("button", { cls: "sfc-btn", text: "再查一次" });
    again.onclick = () => void this.advance();
    const rescan = row.createEl("button", { cls: "sfc-btn", text: "重新扫描全库" });
    rescan.onclick = () => {
      void this.plugin.rescan(true).then((report) => {
        this.plugin.notify(
          `已扫描 ${report.files} 篇笔记 · 新增 ${report.added} · 更新 ${report.updated} · ` +
            `失效 ${report.orphaned}`,
          5000,
        );
        void this.advance();
      });
    };
    const settings = row.createEl("button", { cls: "sfc-btn", text: "设置" });
    settings.onclick = () => this.plugin.openSettings();
  }

  // -- studio -----------------------------------------------------------
  /** The kinds the picker offers, in the order the studio asks for them. */
  private enabledKinds(): QuestionKind[] {
    const enabled = this.plugin.store.settings.enabledKinds.filter((kind) => ALL_KINDS.includes(kind));
    return enabled.length ? enabled : [...ALL_KINDS];
  }

  private studioKind(): QuestionKind {
    const preferred = this.plugin.store.settings.defaultQuestionKind;
    const enabled = this.enabledKinds();
    return enabled.includes(preferred) ? preferred : enabled[0];
  }

  private draftOrInit(): StudioDraft {
    if (!this.draft) this.draft = emptyDraft(this.studioKind());
    return this.draft;
  }

  /**
   * Load an existing card into the studio.
   *
   * The card keeps its id and its schedule; only the content, deck and tags are
   * editable. That is deliberate: "I want to fix a typo in the question" must not
   * cost the user the intervals they have already earned on it, and a plugin that
   * resets a card because its text changed teaches people not to fix anything.
   */
  openCardForEdit(cardId: string): void {
    const card = this.plugin.store.card(cardId);
    if (!card) {
      this.plugin.notify("这张卡已经不在卡片集合里了。");
      return;
    }
    const content = card.content;
    const draft = emptyDraft(content?.kind ?? kindOf(card));
    if (content) {
      draft.promptSource = content.promptSource;
      draft.promptInline = content.promptInline ?? "";
      draft.answer = content.answer ?? "";
      draft.explanation = content.explanation ?? "";
      draft.body = content.body ?? "";
      draft.options = content.options?.length
        ? content.options.map((option) => ({ ...option }))
        : draft.options;
      draft.multi = content.multi ?? false;
      draft.shuffle = content.shuffle ?? false;
      draft.blanks = content.blanks?.length ? content.blanks.map((blank) => ({ ...blank })) : draft.blanks;
      draft.template = content.template ?? "";
      draft.allBlanks = content.allBlanks === true;
      draft.tf = typeof content.tf === "boolean" ? content.tf : null;
      draft.keyPoints = content.keyPoints?.map((point) => ({ ...point })) ?? [];
      draft.accept = content.custom?.accept ? [...content.custom.accept] : [];
      draft.grader = content.custom?.grader ?? "self";
    }
    draft.deck = card.deck;
    draft.tags = [...(card.tags ?? [])];

    this.draft = draft;
    this.editingId = card.id;
    this.editingPreview = card.preview || card.id;
    this.draftLinkMode = null;
    this.draftErrors = [];
    this.tab = "studio";
    this.render();
  }

  private renderStudio(root: HTMLElement): void {
    const draft = this.draftOrInit();
    const head = root.createDiv({ cls: "sfc-header" });
    const left = head.createDiv({ cls: "sfc-header-main" });
    left.createEl("h4", { text: this.editingId ? "编辑卡片" : "制卡" });
    left.createSpan({ cls: "sfc-muted sfc-small", text: KIND_LABEL[draft.kind] });

    if (this.editingId) {
      // Which card is being edited has to be on screen, not just in the title:
      // the difference between "I am changing this card" and "I am making
      // another one" is the difference between one card and two, and it is not
      // recoverable by looking at the form.
      const banner = head.createDiv({ cls: "sfc-editing-banner" });
      banner.createSpan({ cls: "sfc-muted sfc-small", text: `正在编辑：${this.editingPreview}` });
      const detach = banner.createEl("button", { cls: "sfc-btn sfc-small", text: "改成新建" });
      detach.onclick = () => {
        this.editingId = null;
        this.editingPreview = "";
        this.render();
      };
    }

    const selection = this.selectionInfo();
    if (selection) {
      head.createSpan({
        cls: "sfc-linked",
        text: `已关联：${selection.file.basename} 第 ${selection.fromLine + 1} 行`,
      });
    }

    if (this.draftErrors.length) this.renderDraftErrors(root);
    // AI generation is a conversation, not a form. The ribbon/command opens the
    // chat, which can see the note and stages results in the draft inbox; this
    // studio stays a manual editor. The retired panel call remains only until
    // its helpers are deleted in the same cleanup as the old AI settings.
    this.renderAiPanel(root, draft);
    this.renderKindPicker(root, draft);
    this.renderDraftForm(root, draft);
    this.renderPreview(root);
    this.renderDraftActions(root, selection);
  }

  /**
   * The AI card-making panel.
   *
   * Sits above the form on purpose. The extraction is the *first* step of making
   * a card from a picture, and a control below the fields it fills would be
   * discovered by scrolling past the thing it is for.
   *
   * Two properties this panel deliberately keeps:
   *
   * * **Nothing is written until 保存.** The extraction produces drafts that go
   *   through the same `saveDraft` every hand-typed card uses, so there is one
   *   write path and one validator. A second path for generated cards is how the
   *   two would drift into disagreeing about what a valid card is.
   * * **A failed extraction leaves the material in place.** The images stay on
   *   the panel with a 重试 button, because re-picking six screenshots after a
   *   timeout is the moment a user decides the feature is not worth it.
   */
  private renderAiPanel(root: HTMLElement, draft: StudioDraft): void {
    // Retired: the DSH Agent chat owns generation. The body stays compiled for
    // the trace/run helpers until the old AI settings are removed.
    void root;
    void draft;
    return;
    const panel = root.createDiv({ cls: "sfc-ai-card sfc-panel" });
    const gate = hostGate(this.app);
    if (!gate.ok) {
      // Not an error state: it is "the host is not installed/configured yet",
      // and the panel is where that gets said instead of hiding the button.
      panel.createDiv({ cls: "sfc-panel-head" }).createDiv({ cls: "sfc-panel-title", text: "AI 制卡" });
      const gateBody = panel.createDiv({ cls: "sfc-panel-body" });
      gateBody.createDiv({ cls: "sfc-muted sfc-small", text: gate.message });
      const gateRow = gateBody.createDiv({ cls: "sfc-actions" });
      const gateOpen = gateRow.createEl("button", { cls: "sfc-btn sfc-primary", text: "打开 AI Host", attr: { type: "button" } });
      gateOpen.onclick = () => this.openAiSettings();
      return;
    }

    const head = panel.createDiv({ cls: "sfc-panel-head" });
    head.createDiv({ cls: "sfc-panel-title", text: "AI 制卡" });
    const headActions = head.createDiv({ cls: "sfc-panel-actions" });
    const toggle = headActions.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: this.aiCollapsed ? "展开" : "收起",
      attr: { type: "button" },
    });
    toggle.onclick = () => {
      this.aiCollapsed = !this.aiCollapsed;
      this.render();
    };
    if (this.aiCollapsed) return;

    const body = panel.createDiv({ cls: "sfc-panel-body" });
    // The workspace is the real entry point now; this panel stays as a quick
    // fallback and says so, instead of the two views growing two sets of rules.
    const entry = body.createDiv({ cls: "sfc-actions" });
    const workspace = entry.createEl("button", {
      cls: "sfc-btn sfc-primary",
      text: "打开 AI 制卡工作台",
      attr: { type: "button" },
    });
    workspace.onclick = () => void this.plugin.activateAiStudio();
    entry.createSpan({
      cls: "sfc-muted sfc-small",
      text: "独立页：笔记库上下文、运行过程、草稿编辑都在那里。",
    });
    this.renderAiSource(body);
    this.renderAiKinds(body);
    if (this.aiError) {
      const box = body.createDiv({ cls: "sfc-ai-problem" });
      box.createDiv({ text: this.aiError });
    }
    this.renderAiActions(body);
    if (this.aiResult) this.renderAiResults(body, draft);
  }

  /**
   * Which material the next request will read.
   *
   * The three sources exist because they need different things: text needs
   * nothing, a selection needs an open editor and is snapshotted so a later click
   * cannot change what is sent, and images need a model that reads pictures --
   * which is why the image branch alone carries the capability notice.
   */
  private renderAiSource(body: HTMLElement): void {
    const settings = this.plugin.store.settings;
    const row = body.createDiv({ cls: "sfc-ai-source sfc-seg" });
    const options: { id: "text" | "selection" | "image"; label: string }[] = [
      { id: "text", label: "文本" },
      { id: "selection", label: "选区" },
      { id: "image", label: "图片" },
    ];
    for (const option of options) {
      const active = this.aiSource === option.id;
      const button = row.createEl("button", {
        cls: active ? "sfc-btn sfc-small is-active" : "sfc-btn sfc-small",
        text: option.label,
        attr: { type: "button", "aria-pressed": String(active) },
      });
      button.onclick = () => {
        this.aiSource = option.id;
        this.aiError = "";
        this.render();
      };
    }

    if (this.aiSource === "text") {
      const area = body.createEl("textarea", { cls: "sfc-ai-text" });
      area.placeholder = "粘贴或输入要制卡的内容：知识点、背诵文本、题目都可以。";
      area.value = this.aiText;
      area.rows = 6;
      const count = body.createDiv({ cls: "sfc-muted sfc-small", text: `${this.aiText.length} 字` });
      area.oninput = () => count.setText(`${area.value.length} 字`);
      area.onblur = () => {
        this.aiText = area.value;
      };
      return;
    }

    if (this.aiSource === "selection") {
      const info = this.selectionInfo();
      if (!info) {
        body.createDiv({
          cls: "sfc-muted sfc-small",
          text: "编辑器里还没有选中内容。选中一段笔记后回到这里，或改用「文本」粘贴。",
        });
        return;
      }
      body.createDiv({
        cls: "sfc-muted sfc-small",
        text: `当前选中：${info.file.basename} 第 ${info.fromLine + 1} 行，共 ${info.quote.length} 字。`,
      });
      const actions = body.createDiv({ cls: "sfc-actions" });
      const use = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "使用这段选区", attr: { type: "button" } });
      use.onclick = () => {
        this.aiText = info.quote;
        this.aiSource = "text";
        this.render();
      };
      if (this.aiText.trim()) {
        actions.createSpan({ cls: "sfc-muted sfc-small", text: `已有素材 ${this.aiText.length} 字，点「识别并制卡」即可。` });
      }
      return;
    }

    if (!settings.aiSupportsImages) {
      const box = body.createDiv({ cls: "sfc-ai-problem" });
      box.createDiv({ cls: "sfc-small", text: "当前模型不支持图片，所以「图片」这一种来源不可用；文本和选区不受影响。" });
      box.createDiv({
        cls: "sfc-muted sfc-small",
        text: "要用图片制卡，在设置里打开「模型能读图片」，并把模型换成支持图片输入的（例如 gpt-4o、claude-3-5 系列、qwen2.5-vl）。",
      });
      const actions = body.createDiv({ cls: "sfc-actions" });
      const open = actions.createEl("button", { cls: "sfc-btn", text: "打开设置", attr: { type: "button" } });
      open.onclick = () => this.openAiSettings();
      return;
    }
    this.renderAiDropzone(body);
    if (this.aiImages.length) this.renderAiThumbs(body);
  }

  /**
   * The material the next request reads, or null when there is none yet.
   *
   * A selection travels as its snapshot: between choosing it and pressing the
   * button the user may click into the pane, and re-reading the editor then would
   * send whatever happened to be selected -- the failure this feature exists to
   * avoid.
   */
  private currentMaterial(): AiMaterial | null {
    if (this.aiSource === "image") {
      return this.aiImages.length ? { kind: "image", count: this.aiImages.length } : null;
    }
    const text = this.aiText.trim();
    if (!text) return null;
    return { kind: "text", text };
  }
  /** Open the host's AI entry, which is where the provider and key now live. */
  private openAiSettings(): void {
    openHostEntry(this.app);
  }


  /** Where material arrives: paste, drop, or the file picker. */
  private renderAiDropzone(body: HTMLElement): void {
    const zone = body.createDiv({ cls: "sfc-ai-drop" });
    zone.createDiv({ cls: "sfc-ai-drop-title", text: "把图片拖到这里，或直接粘贴截图" });
    zone.createDiv({
      cls: "sfc-muted sfc-small",
      text: "支持 PNG / JPEG / WebP / GIF；一次最多 " + String(this.plugin.store.settings.aiMaxImages) + " 张。",
    });
    const row = zone.createDiv({ cls: "sfc-actions" });
    const pick = row.createEl("button", { cls: "sfc-btn sfc-small", text: "选择图片", attr: { type: "button" } });
    pick.disabled = this.aiBusy;
    pick.onclick = () => void this.pickAiImages();

    // Paste and drop are attached to the zone rather than to the whole pane: a
    // pane-wide drop handler would swallow files dropped anywhere, including
    // into the deck tree, where dropping a screenshot means nothing.
    zone.setAttr("tabindex", "0");
    zone.onpaste = (event) => {
      const files = imageFilesOf(event);
      if (!files.length) return;
      event.preventDefault();
      void this.acceptAiFiles(files);
    };
    zone.ondragover = (event) => {
      event.preventDefault();
      zone.addClass("sfc-ai-drop-active");
    };
    zone.ondragleave = () => zone.removeClass("sfc-ai-drop-active");
    zone.ondrop = (event) => {
      event.preventDefault();
      zone.removeClass("sfc-ai-drop-active");
      const files = imageFilesOf(event);
      if (!files.length) {
        new Notice("这里只接受图片（PNG / JPEG / WebP / GIF）。", 8000);
        return;
      }
      void this.acceptAiFiles(files);
    };
  }

  /** The images the next request will read. */
  private renderAiThumbs(body: HTMLElement): void {
    const list = body.createDiv({ cls: "sfc-ai-thumbs" });
    this.aiImages.forEach((image, index) => {
      const cell = list.createDiv({ cls: "sfc-ai-thumb" });
      const file = this.app.vault.getAbstractFileByPath(image.path);
      if (file instanceof TFile) {
        // `getResourcePath` rather than an object URL: the file is already in the
        // vault and Obsidian already knows how to serve it, so there is nothing
        // to create or revoke, and the thumbnail cannot outlive the file.
        cell.createEl("img", {
          cls: "sfc-ai-thumb-img",
          attr: { alt: image.label, src: this.app.vault.getResourcePath(file) },
        });
      }
      cell.createDiv({ cls: "sfc-muted sfc-small", text: image.label });
      const remove = cell.createEl("button", {
        cls: "sfc-btn sfc-small",
        text: "移除",
        attr: { type: "button", "aria-label": `移除第 ${index + 1} 张图片 ${image.label}` },
      });
      remove.onclick = () => {
        this.aiImages.splice(index, 1);
        this.render();
      };
    });
  }

  /** Auto-detect, or a fixed set of kinds. */
  private renderAiKinds(body: HTMLElement): void {
    const settings = this.plugin.store.settings;
    const row = body.createDiv({ cls: "sfc-ai-kinds" });
    const auto = row.createEl("label", { cls: "sfc-check" });
    const box = auto.createEl("input", { attr: { type: "checkbox" } });
    box.checked = settings.aiAutoKind;
    box.onchange = () => {
      this.plugin.store.updateSettings({ aiAutoKind: box.checked });
      this.plugin.store.flush();
      this.render();
    };
    auto.createSpan({ text: "自动识别题型" });
    if (settings.aiAutoKind) {
      row.createSpan({ cls: "sfc-muted sfc-small", text: `会从 ${settings.aiKinds.map((kind) => KIND_LABEL[kind]).join(" / ")} 里选` });
      return;
    }
    // A fixed choice is an explicit one, so it is offered as a picker rather
    // than as a sentence. The selection is per-run: changing what one extraction
    // asks for should not silently change every future one.
    const chosen = this.aiKinds ?? settings.aiKinds;
    const picker = body.createDiv({ cls: "sfc-ai-kind-picker sfc-seg" });
    for (const kind of settings.aiKinds) {
      const active = chosen.includes(kind);
      const button = picker.createEl("button", {
        cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
        text: AI_CARD_KINDS_LABEL[kind],
        attr: { type: "button", "aria-pressed": String(active) },
      });
      button.onclick = () => {
        const next = new Set(chosen);
        if (next.has(kind)) next.delete(kind);
        else next.add(kind);
        // Never empty: "no kinds" is not a request, and sending it would produce
        // a reply with nothing in it and no explanation.
        this.aiKinds = next.size ? settings.aiKinds.filter((entry) => next.has(entry)) : [kind];
        this.render();
      };
    }
  }

  private renderAiActions(body: HTMLElement): void {
    const row = body.createDiv({ cls: "sfc-actions" });
    const generate = row.createEl("button", {
      cls: "sfc-btn sfc-primary",
      text: this.aiBusy ? "正在识别…" : this.aiResult ? "重新识别" : "识别并制卡",
      attr: { type: "button" },
    });
    const material = this.currentMaterial();
    const problems = material
      ? validateMaterial(material, { maxImages: this.plugin.store.settings.aiMaxImages })
      : ["还没有可识别的素材。"];
    // Not disabled for missing material: the textarea commits on blur, so a button
    // that was disabled for "empty" would stay disabled after the user pasted into
    // it. Clicking with nothing there answers with the same sentence the hint shows.
    generate.disabled = this.aiBusy;
    generate.onclick = () => void this.runAiExtraction();
    if (this.aiBusy) {
      row.createSpan({
        cls: "sfc-muted sfc-small",
        text: this.aiSource === "image" ? "模型正在读图并识别，可能要几十秒。" : "模型正在识别内容，可能要几十秒。",
      });
      return;
    }
    if (problems.length) {
      row.createSpan({ cls: "sfc-muted sfc-small", text: problems[0] });
    } else {
      row.createSpan({ cls: "sfc-muted sfc-small", text: "识别类型并自动填进制卡表单；保存前不会写笔记。" });
    }
  }

  /** The drafts the reply produced, each with its verdict. */
  private renderAiResults(body: HTMLElement, draft: StudioDraft): void {
    const result = this.aiResult;
    if (!result) return;
    const kept = result.candidates.filter((candidate) => !this.aiDropped.has(candidate.index));
    const savable = kept.filter((candidate) => !candidate.problems.length && !candidate.unreadable);

    if (result.warnings.length) {
      const warn = body.createDiv({ cls: "sfc-ai-problem" });
      for (const message of result.warnings) warn.createDiv({ cls: "sfc-small", text: message });
    }
    if (!result.candidates.length) {
      body.createDiv({
        cls: "sfc-muted sfc-small",
        text: "模型没有给出可用的卡片。可以换一张更清楚的图片，或在设置里换一个模型。",
      });
      return;
    }

    // Recognized first, then filled: the verdict is what makes the filled form
    // reviewable rather than a fait accompli, and the answer gate hangs off it.
    const material = result.material;
    const banner = body.createDiv({ cls: "sfc-ai-recognized" });
    banner.createDiv({
      cls: "sfc-small",
      text: materialSummaryLine(material, result.candidates[0]?.kind ?? draft.kind),
    });
    if (material?.summary) banner.createDiv({ cls: "sfc-muted sfc-small", text: `材料主题：${material.summary}` });
    if (material?.reasons.length) {
      banner.createDiv({ cls: "sfc-muted sfc-small", text: `判断依据：${material.reasons.join("；")}` });
    }
    if (!this.aiAnswerPresent) {
      const gate = body.createDiv({ cls: "sfc-ai-problem" });
      gate.createDiv({
        cls: "sfc-small",
        text: "这份材料里没有答案。先在这里把答案填好（选择题勾正确项），再让 AI 生成解析。",
      });
    }
    const list = body.createDiv({ cls: "sfc-ai-preview" });
    for (const candidate of kept) {
      const row = list.createDiv({ cls: "sfc-ai-row" });
      const check = row.createEl("input", { attr: { type: "checkbox" } });
      check.checked = !candidate.problems.length && !candidate.unreadable;
      check.disabled = candidate.problems.length > 0 || candidate.unreadable;
      check.setAttr("aria-label", `选择第 ${candidate.index} 张卡片`);
      const info = row.createDiv({ cls: "sfc-ai-row-info" });
      const title = info.createDiv({ cls: "sfc-ai-row-title" });
      title.createSpan({ cls: "sfc-badge", text: KIND_LABEL[candidate.kind] });
      title.createSpan({ text: candidate.preview });
      const meta = info.createDiv({ cls: "sfc-muted sfc-small" });
      if (candidate.unreadable) meta.setText("模型说这张读不出来，已跳过。");
      else if (candidate.problems.length) meta.setText(`还不能保存：${candidate.problems.join("；")}`);
      else if (!candidate.answerPresent) meta.setText(`第 ${candidate.index} 张：材料里没有答案，填入后请先确认答案`);
      else meta.setText(`第 ${candidate.index} 张 · 已通过校验`);

      const tools = row.createDiv({ cls: "sfc-ai-row-tools" });
      const edit = tools.createEl("button", {
        cls: "sfc-btn sfc-small",
        text: "填入表单",
        attr: { type: "button" },
      });
      edit.onclick = () => this.adoptAiDraft(candidate);
      const drop = tools.createEl("button", {
        cls: "sfc-btn sfc-small",
        text: "丢弃",
        attr: { type: "button" },
      });
      drop.onclick = () => {
        this.aiDropped.add(candidate.index);
        this.render();
      };
    }

    const actions = body.createDiv({ cls: "sfc-actions" });
    const saveAll = actions.createEl("button", {
      cls: "sfc-btn sfc-primary",
      text: `保存选中的 ${savable.length} 张`,
      attr: { type: "button" },
    });
    saveAll.disabled = !savable.length || this.aiBusy;
    saveAll.onclick = () => void this.saveAiCards(list, draft);
    actions.createSpan({
      cls: "sfc-muted sfc-small",
      text: "会按制卡页当前的牌组、标签与关联设置保存。",
    });

    // The explanation is a separate request on purpose: the answer is the user's
    // decision, and this is the moment to ask for prose about it.
    const explainRow = body.createDiv({ cls: "sfc-actions" });
    const explain = explainRow.createEl("button", {
      cls: "sfc-btn",
      text: this.aiExplanationBusy ? "正在生成解析" : "让 AI 生成解析",
      attr: { type: "button" },
    });
    // Same reason: the form edits the draft in place, so a disabled attribute set
    // before the user typed the answer would still be there when they click.
    explain.disabled = this.aiExplanationBusy;
    explain.onclick = () => void this.generateExplanation(draft);
    explainRow.createSpan({
      cls: "sfc-muted sfc-small",
      text: answerReady(draft)
        ? "依据卡片已有信息生成解析 / 要点 / 理解 / 记忆技巧，只填「解析」这一栏。"
        : "先确认答案，再生成解析。",
    });
  }


  /**
   * Add material to the panel.
   *
   * Each image is saved into the vault through `saveAttachment` before anything
   * else happens. That ordering is deliberate and has a cost -- a picked image
   * stays in the vault even if the request then fails -- and it buys two things:
   * the model is handed a real file rather than a blob held in memory, and the
   * picture that produced a card is still there when the card is reviewed. A
   * screenshot the user cannot find again is not material a card can cite.
   */
  private async acceptAiFiles(files: readonly File[]): Promise<void> {
    const settings = this.plugin.store.settings;
    const room = settings.aiMaxImages - this.aiImages.length;
    if (room <= 0) {
      new Notice(`一次最多 ${settings.aiMaxImages} 张图片。先移除一些再加入。`, 8000);
      return;
    }
    const accepted: File[] = [];
    for (const file of files) {
      if (accepted.length >= room) break;
      const type = file.type as AiImageType;
      if (!AI_IMAGE_TYPES.includes(type)) {
        // Named rather than skipped: a `.heic` from an iPhone is the common case
        // here, and "one of your six images was ignored" is not something the
        // user can see from a list of thumbnails.
        new Notice(`${file.name}：只支持 PNG / JPEG / WebP / GIF 图片，已跳过。`, 10000);
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return;
    if (files.length > room) new Notice(`只加入了前 ${room} 张（上限 ${settings.aiMaxImages} 张）。`, 8000);

    try {
      const saved = await insertPickedFiles(this.app, accepted, {
        sourcePath: this.sourcePath(),
        media: this.mediaTarget(this.mediaFolderKey(), "AI素材"),
      });
      this.aiSource = "image";
      for (const item of saved) {
        this.aiImages.push({ path: item.path, markdown: item.markdown, label: item.path.split("/").pop() ?? item.path });
      }
      // A new image invalidates the previous reply: keeping cards made from the
      // old set on screen next to a thumbnail of a new picture is a list that
      // describes a request the user never made.
      this.aiResult = null;
      this.aiDropped.clear();
      this.aiError = "";
      this.render();
    } catch (error) {
      this.aiError = `保存图片失败：${describe(error)}`;
      this.render();
    }
  }

  private async pickAiImages(): Promise<void> {
    const files = await pickFiles(AI_IMAGE_TYPES.join(","), true);
    if (files.length) await this.acceptAiFiles(files);
  }

  /**
   * Read the picked images and ask the model for cards.
   *
   * Every failure ends on the panel rather than in a Notice alone: the notice
   * disappears, and what the user needs to retry is the state the notice was
   * about -- which images, which kinds, which error.
   */
  private async runAiExtraction(): Promise<void> {
    if (this.aiBusy) return;
    const settings = this.plugin.store.settings;
    const material = this.currentMaterial();
    const problems = material
      ? validateMaterial(material, { maxImages: settings.aiMaxImages })
      : ["还没有可识别的素材。"];
    if (!material || problems.length) {
      this.aiError = problems.join("；") || "还没有可识别的素材。";
      this.render();
      return;
    }
    this.aiBusy = true;
    this.aiError = "";
    this.render();
    const run = createDomainRun(this.app, { kind: "skill", title: "AI 识图制卡（面板）", skillId: "flashcards.makeCards" });
    run.trace.push("context.summary", material.kind === "image" ? `素材：${this.aiImages.length} 张图片` : "素材：文本");
    try {
      const images = material.kind === "image" ? await this.encodeAiImages() : [];
      if (material.kind === "image" && !images.length) throw new Error("没有读到任何图片内容。");
      const overview = buildAnalyzePrompts({
        source: material.kind === "image" ? "image" : "text",
        text: material.kind === "image" ? undefined : material.text,
        kinds: settings.aiAutoKind ? settings.aiKinds : this.aiKinds ?? settings.aiKinds,
        autoKind: settings.aiAutoKind,
        generateExplanation: settings.aiGenerateExplanation === true,
        maxCards: settings.aiMaxCards,
      });
      const backend = aiBackendFor(this.app);
      const reply = await backend.complete({
        messages: [
          { role: "system", text: overview.system },
          { role: "user", text: overview.user, images },
        ],
        ...(run.runId ? { runId: run.runId } : {}),
      });
      this.aiResult = parseAnalyzeReply(reply.text, { maxCards: settings.aiMaxCards });
      this.aiDropped.clear();
      if (!this.aiResult.candidates.length) {
        this.aiError = "模型没有返回可用的卡片。";
      } else {
        // The kinds in the reply must also be ones the studio offers, or the
        // draft's picker would show a kind with no chip selected.
        const allowed = new Set(this.enabledKinds());
        for (const candidate of this.aiResult.candidates) {
          if (!allowed.has(candidate.kind)) {
            candidate.problems.push(`这个插件没有启用「${KIND_LABEL[candidate.kind]}」题型`);
          }
        }
        // Auto-fill the first *usable* draft: several drafts remain a list to
        // choose from, but the form must never look as if the request produced
        // nothing -- and an unreadable or invalid draft must not be what looks.
        const firstUsable = this.aiResult.candidates.find(
          (candidate) => !candidate.problems.length && !candidate.unreadable,
        );
        if (firstUsable) this.applyCandidateToDraft(firstUsable);
      }
    } catch (error) {
      this.aiError = describe(error);
      run.fail(this.aiError);
    } finally {
      this.aiBusy = false;
      this.render();
    }
  }

  /** The picked images as base64 parts, read from the vault at request time. */
  private async encodeAiImages(): Promise<AiImage[]> {
    const out: AiImage[] = [];
    for (const image of this.aiImages) {
      const file = this.app.vault.getAbstractFileByPath(image.path);
      if (!(file instanceof TFile)) continue;
      const bytes = new Uint8Array(await this.app.vault.readBinary(file));
      const type = file.extension.toLowerCase();
      const mediaType: AiImageType =
        type === "png" ? "image/png" : type === "webp" ? "image/webp" : type === "gif" ? "image/gif" : "image/jpeg";
      out.push({ mediaType, base64: bytesToBase64(bytes), name: file.name });
    }
    return out;
  }

  /**
   * Load one generated card into the studio form.
   *
   * The draft replaces what is in the form, because the form *is* the card: two
   * ways of holding a card at once would need a rule for which one the 保存
   * button means, and that rule is the kind of thing that silently saves the
   * wrong half. The user's deck, tags and link choice are carried over, since
   * those are settings rather than material.
   */
  /**
   * Apply one candidate to the studio form without rendering or announcing it.
   *
   * Split from `adoptAiDraft` so the extraction pass can fill the form inside its
   * own render: a second render from here would land before the busy flag clears,
   * leaving the panel saying "正在识别" with the draft already filled.
   */
  private applyCandidateToDraft(candidate: AiCardCandidate): void {
    const current = this.draftOrInit();
    const next = cloneDraft(candidate.draft);
    next.deck = current.deck || candidate.draft.deck;
    next.tags = current.tags.length ? [...current.tags] : [...candidate.draft.tags];
    // An AI card carries its own question, so reading it from the linked passage
    // would show the user a different question than the one they just read.
    next.promptSource = candidate.draft.promptInline.trim() ? "inline" : current.promptSource;
    this.draft = next;
    this.draftErrors = [];
    this.aiAnswerPresent = candidate.answerPresent;
  }

  /**
   * Load one generated card into the studio form, on the user's click.
   *
   * The draft replaces what is in the form, because the form *is* the card: two
   * ways of holding a card at once would need a rule for which one the 保存
   * button means, and that rule is the kind of thing that silently saves the
   * wrong half. The user's deck, tags and link choice are carried over, since
   * those are settings rather than material.
   */
  private adoptAiDraft(candidate: AiCardCandidate): void {
    this.applyCandidateToDraft(candidate);
    this.render();
    new Notice(`已把第 ${candidate.index} 张放进制卡表单，改完点「保存」。`, 8000);
  }

  /**
   * One extra request for the explanation, after the answer is confirmed.
   *
   * Kept out of the extraction pass on purpose: the answer is the user's
   * decision, and an explanation generated before it exists is an explanation of
   * a guess. The local gate refuses before the request is built, so the refusal
   * costs nothing.
   */
  private async generateExplanation(draft: StudioDraft): Promise<void> {
    if (this.aiExplanationBusy) return;
    if (!answerReady(draft)) {
      this.aiError = "先确认答案（选择题勾正确项 / 填空填答案），再生成解析。";
      this.render();
      return;
    }
    const settings = this.plugin.store.settings;
    this.aiExplanationBusy = true;
    this.aiError = "";
    this.render();
    const run = createDomainRun(this.app, { kind: "skill", title: "AI 生成解析（面板）", skillId: "flashcards.makeCards" });
    try {
      const prompts = buildExplanationPrompts(draft, {
        parts: settings.aiExplanationParts,
        sourceExcerpt: this.aiText.trim() || undefined,
      });
      const backend = aiBackendFor(this.app);
      const reply = await backend.complete({
        messages: [
          { role: "system", text: prompts.system },
          { role: "user", text: prompts.user },
        ],
        ...(run.runId ? { runId: run.runId } : {}),
      });
      const parsed = parseFieldReply(reply.text, "explanation");
      if (!parsed.ok) throw new Error(parsed.reason);
      const applied = applyFieldValue(draft, "explanation", parsed.value);
      this.draft = applied.draft;
      this.draftErrors = applied.problems;
      new Notice("已把解析填进制卡表单，改完点「保存」。", 8000);
      run.finish("ok", "解析已填入表单");
    } catch (error) {
      this.aiError = describe(error);
      run.fail(this.aiError);
    } finally {
      this.aiExplanationBusy = false;
      this.render();
    }
  }

  /**
   * Save the ticked drafts, one at a time, through the ordinary save path.
   *
   * Sequential rather than parallel, and each one through `createFromDraft`,
   * because a card that fails must not take the others with it -- and the
   * user needs to know *which* ones landed. A batch that reported "saved 4 of 6"
   * without saying which two would leave them hunting through the library.
   */
  private async saveAiCards(list: HTMLElement, draft: StudioDraft): Promise<void> {
    const result = this.aiResult;
    if (!result) return;
    const boxes = Array.from(list.querySelectorAll<HTMLInputElement>("input[type=checkbox]"));
    const chosen: AiCardCandidate[] = [];
    let box = 0;
    for (const candidate of result.candidates) {
      if (this.aiDropped.has(candidate.index)) continue;
      if (boxes[box]?.checked && !candidate.problems.length && !candidate.unreadable) chosen.push(candidate);
      box += 1;
    }
    if (!chosen.length) {
      new Notice("没有勾选任何卡片。", 6000);
      return;
    }

    const settings = this.plugin.store.settings;
    const selection = this.selectionInfo();
    const deck = draft.deck || settings.aiDeck;
    const tags = [...new Set([...draft.tags, "ai"])];
    let saved = 0;
    const failures: string[] = [];
    for (const candidate of chosen) {
      const next = cloneDraft(candidate.draft);
      next.deck = deck;
      next.tags = tags;
      next.promptSource = draft.promptSource;
      try {
        const written = await this.plugin.createFromDraft({
          draft: next,
          file: selection?.file ?? null,
          ...(selection
            ? {
                selection: {
                  fromLine: selection.fromLine,
                  toLine: selection.toLine,
                  toCh: selection.toCh,
                  quote: selection.quote,
                },
              }
            : {}),
        });
        saved += written.ids.length;
      } catch (error) {
        failures.push(`第 ${candidate.index} 张：${describe(error)}`);
      }
    }

    if (saved) {
      this.plugin.notify(
        selection
          ? `已保存 ${saved} 张卡片，并关联到选中的段落。`
          : `已保存 ${saved} 张独立卡片。想在笔记里标出位置的话，选中一段内容后重新制卡即可关联。`,
        8000,
      );
    }
    if (failures.length) {
      this.aiError = `有 ${failures.length} 张没保存成功：${failures.join("；")}`;
      for (const message of failures) new Notice(message, 12000);
    } else {
      // Cleared only when everything landed: leaving the failures on screen is
      // the whole point of collecting them.
      this.aiResult = null;
      this.aiDropped.clear();
      this.aiImages = [];
      this.aiError = "";
      this.tab = "library";
    }
    this.render();
  }

  private renderKindPicker(root: HTMLElement, draft: StudioDraft): void {
    const row = root.createDiv({ cls: "sfc-kinds sfc-seg" });
    for (const kind of this.enabledKinds()) {
      const active = kind === draft.kind;
      const button = row.createEl("button", {
        cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
        attr: { type: "button", "aria-pressed": String(active) },
        text: KIND_LABEL[kind],
      });
      button.onclick = () => this.chooseKind(kind);
    }
  }

  private chooseKind(kind: QuestionKind): void {
    const draft = this.draftOrInit();
    if (draft.kind === kind) return;
    draft.kind = kind;
    // The problems belonged to the previous kind's fields; keeping them would
    // mark fields that are no longer on screen.
    this.draftErrors = [];
    this.render();
  }

  /** Every reason the draft cannot be saved yet, in one box. */
  private renderDraftErrors(root: HTMLElement): void {
    const box = root.createDiv({ cls: "sfc-errors" });
    box.createDiv({ cls: "sfc-errors-title", text: "还不能保存：" });
    for (const message of this.draftErrors) {
      box.createDiv({ cls: "sfc-error-line", text: message });
    }
  }

  private renderDraftForm(root: HTMLElement, draft: StudioDraft): void {
    const form = root.createDiv({ cls: "sfc-form sfc-panel" });

    this.renderField(
      form,
      "题干来源",
      "「关联段落」把选中的那段笔记当作题干，笔记改动后卡片跟着变；「手写」只用在制卡页写的内容；两者相加是阅读理解式的卡。",
      (cell) => {
        const row = cell.createDiv({ cls: "sfc-actions sfc-seg" });
        for (const source of ["live", "inline", "mixed"] as const) {
          const active = draft.promptSource === source;
          const button = row.createEl("button", {
            cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
            attr: { type: "button", "aria-pressed": String(active) },
            text: PROMPT_SOURCE_LABEL[source],
          });
          button.onclick = () => {
            draft.promptSource = source;
            this.render();
          };
        }
      },
    );

    // A blank card's question is the cloze template, so the field is always
    // present -- including for `live` cards, where the linked passage is
    // prefilled as an editable copy and the card still works if the link is
    // later broken.
    const isBlankTemplate = draft.kind === "blank";
    if (isBlankTemplate && draft.promptSource === "live" && !draft.template.trim()) {
      const selection = this.selectionInfo();
      if (selection) draft.template = selection.quote;
    }
    if (draft.promptSource !== "live" || isBlankTemplate) {
      const label = isBlankTemplate ? "题干与挖空" : "手写题干";
      const hint = isBlankTemplate
        ? "选中要挖掉的那一段，点「挖空」。每个空在下面都有一行答案，可以填多个可接受的说法。"
        : "支持 Markdown，可以用图片、公式和链接。";
      this.renderField(form, label, hint, (cell) => {
        this.markAiField(cell, "prompt");
        if (isBlankTemplate) {
          const area = this.textArea(
            cell,
            draft.template,
            "在这里写题干，然后选中要挖掉的内容",
            4,
            (value) => {
              draft.template = value;
            },
            "题干",
            {
              raw: true,
              tools: (tools, field) => this.blankTools(tools, field, draft),
            },
          );
          if (this.pendingTemplateCaret != null) {
            const caret = this.pendingTemplateCaret;
            this.pendingTemplateCaret = null;
            window.setTimeout(() => {
              area.focus();
              area.setSelectionRange(caret, caret);
            }, 0);
          }
        } else {
          this.textArea(
            cell,
            draft.promptInline,
            "在这里写题干",
            3,
            (value) => {
              draft.promptInline = value;
            },
            "手写题干",
          );
        }
      });
    }

    if (isBlankTemplate) {
      this.renderField(
        form,
        "空位与答案",
        "答案按题干里 n 的顺序排列；一行里用逗号分隔多个可接受答案。",
        (cell) => this.renderBlankEditor(cell, draft),
      );
    }

    this.renderField(form, "牌组", "留空就是 Default。可以从已有牌组里选，也可以直接写一个新的。", (cell) => {
      const listId = "sfc-decks";
      const input = this.textInput(cell, draft.deck, "默认牌组", (value) => {
        draft.deck = value;
      });
      input.setAttribute("list", listId);
      const data = cell.createEl("datalist", { attr: { id: listId } });
      for (const deck of deckNames(this.plugin.store.allCards)) {
        data.createEl("option", { value: deck });
      }
    });

    this.renderField(form, "标签", "用逗号分隔，例如 `英语, 动词`。", (cell) => {
      this.textInput(cell, draft.tags.join(", "), "英语, 动词", (value) => {
        draft.tags = value.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean);
      });
    });

    this.renderKindFields(form, draft);

    this.renderField(form, "解析", "判卷之后显示。写完能省掉很多「我为什么错了」。", (cell) => {
      this.markAiField(cell, "explanation");
      this.textArea(
        cell,
        draft.explanation,
        "为什么是这个答案",
        2,
        (value) => {
          draft.explanation = value;
        },
        "解析",
      );
    });

    this.renderField(form, "附加材料", "卡片的额外内容，判卷后和答案一起显示。", (cell) => {
      this.textArea(
        cell,
        draft.body,
        "补充阅读、例句、图示……",
        3,
        (value) => {
          draft.body = value;
        },
        "附加材料",
      );
    });
  }

  /** The fields that only exist for one question kind. */
  private renderKindFields(form: HTMLElement, draft: StudioDraft): void {
    switch (draft.kind) {
      case "choice":
        this.renderField(
          form,
          "选项",
          `至少 ${MIN_OPTIONS} 个选项，勾出正确的那些。多选可以勾多个。`,
          (cell) => {
          this.markAiField(cell, "options");
          this.renderOptionEditor(cell, draft);
        },
        );
        return;
      case "blank":
        // The blank editor always lives under the template field above, so
        // this kind contributes nothing here -- rendering it again produced two
        // identical answer lists, one of which edited a different array.
        return;
      case "truefalse":
        this.renderField(form, "答案", "这句话是真的还是假的。", (cell) => {
          const row = cell.createDiv({ cls: "sfc-actions sfc-seg" });
          for (const value of [true, false]) {
            const active = draft.tf === value;
            const button = row.createEl("button", {
              cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
              attr: { type: "button", "aria-pressed": String(active) },
              text: value ? "真" : "假",
            });
            button.onclick = () => {
              draft.tf = value;
              this.render();
            };
          }
        });
        return;
      case "short":
        this.renderField(form, "参考答案", "判卷时优先按它比对；第一行就是标准答案。", (cell) => {
      this.markAiField(cell, "answer");
          this.textInput(cell, this.shortReference(), "参考答案", (value) => {
            this.setShortAnswer(value, this.shortAlternatives());
          });
        });
        this.renderField(form, "可接受答案", "每行一个，都会算对。", (cell) => {
          this.textArea(
            cell,
            this.shortAlternatives(),
            "另一种说法\n再一种说法",
            3,
            (value) => {
              this.setShortAnswer(this.shortReference(), value);
            },
            "可接受答案",
          );
        });
        return;
      case "essay":
        this.renderField(form, "参考答案", "作文或解答的参考文本，判卷后显示，不参与打分。", (cell) => {
      this.markAiField(cell, "answer");
          this.textArea(
            cell,
            draft.answer,
            "参考解答",
            4,
            (value) => {
              draft.answer = value;
            },
            "参考答案",
          );
        });
        this.renderField(form, "要点", "每行一个；勾「必需」的要点会被判卷要求全部出现。", (cell) => {
          this.markAiField(cell, "keyPoints");
          this.renderPointEditor(cell, draft);
        },
        );
        return;
      case "custom":
        this.renderField(form, "判卷方式", "「自评」不自动判卷；「接受列表」按列表比对。", (cell) => {
          const row = cell.createDiv({ cls: "sfc-actions sfc-seg" });
          for (const grader of ["self", "accept"] as const) {
            const active = draft.grader === grader;
            const button = row.createEl("button", {
              cls: active ? "sfc-btn sfc-small sfc-kind is-active" : "sfc-btn sfc-small sfc-kind",
              attr: { type: "button", "aria-pressed": String(active) },
              text: grader === "self" ? "自评" : "接受列表",
            });
            button.onclick = () => {
              draft.grader = grader;
              this.render();
            };
          }
        });
        if (draft.grader === "accept") {
          this.renderField(form, "接受列表", "每行一个可接受的答案。", (cell) => {
            this.textArea(
              cell,
              draft.accept.join("\n"),
              "可接受的答案",
              3,
              (value) => {
                draft.accept = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
              },
              "接受列表",
            );
          });
        }
        return;
      default:
        // recall: the plain question-and-answer card.
        this.renderField(form, "答案", "卡片的背面。支持 Markdown。", (cell) => {
      this.markAiField(cell, "answer");
          this.textArea(
            cell,
            draft.answer,
            "答案",
            4,
            (value) => {
              draft.answer = value;
            },
            "答案",
          );
        });
        return;
    }
  }

  private renderOptionEditor(cell: HTMLElement, draft: StudioDraft): void {
    const rows = cell.createDiv({ cls: "sfc-option-rows" });
    draft.options.forEach((option, index) => {
      const row = rows.createDiv({ cls: "sfc-option-row" });
      const input = row.createEl("input", {
        cls: "sfc-input",
        attr: { type: "text", placeholder: `选项 ${optionLetter(index)}` },
      });
      input.value = option.text;
      input.oninput = () => {
        option.text = input.value;
        this.schedulePreview();
      };
      const label = row.createEl("label", { cls: "sfc-check" });
      const check = label.createEl("input", { attr: { type: "checkbox" } });
      check.checked = option.correct;
      check.onchange = () => {
        option.correct = check.checked;
      };
      label.createSpan({ text: "正确" });
      const remove = row.createEl("button", {
        cls: "sfc-icon",
        attr: { type: "button", "aria-label": "删除这个选项", title: "删除这个选项" },
      });
      setIcon(remove, "x");
      remove.onclick = () => {
        draft.options.splice(index, 1);
        this.render();
      };
    });

    const actions = cell.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "添加选项" });
    add.onclick = () => {
      draft.options.push({ text: "", correct: false });
      this.render();
    };
    const multiLabel = actions.createEl("label", { cls: "sfc-check" });
    const multi = multiLabel.createEl("input", { attr: { type: "checkbox" } });
    multi.checked = draft.multi;
    multi.onchange = () => {
      draft.multi = multi.checked;
      this.render();
    };
    multiLabel.createSpan({ text: "多选" });
  }

  /** Bold / italic / cut-a-hole for the cloze template textarea. */
  private blankTools(tools: HTMLElement, area: HTMLTextAreaElement, draft: StudioDraft): void {
    const wrapSelection = (before: string, after: string): void => {
      const start = area.selectionStart ?? 0;
      const end = area.selectionEnd ?? 0;
      if (start === end) {
        this.plugin.notify("先在题干里选中要处理的那一段。", 4000);
        area.focus();
        return;
      }
      const next = `${area.value.slice(0, start)}${before}${area.value.slice(start, end)}${after}${area.value.slice(end)}`;
      area.value = next;
      draft.template = next;
      area.focus();
      area.setSelectionRange(start + before.length, end + before.length);
    };
    const bold = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "加粗", attr: { type: "button" } });
    bold.onclick = () => wrapSelection("**", "**");
    const italic = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "斜体", attr: { type: "button" } });
    italic.onclick = () => wrapSelection("*", "*");

    const cut = tools.createEl("button", { cls: "sfc-btn sfc-small sfc-cut", text: "挖空", attr: { type: "button" } });
    cut.onclick = () => {
      const start = area.selectionStart ?? 0;
      const end = area.selectionEnd ?? 0;
      if (start === end) {
        // Writing nothing is the point: a silent failure here would leave a
        // marker with no answer, which is the one state the validator refuses.
        this.plugin.notify("先在题干里选中要挖掉的那一段，再点挖空", 5000);
        area.focus();
        return;
      }
      const cutResult = cutSlot(area.value, start, end);
      draft.template = cutResult.template;
      while (draft.blanks.length <= cutResult.slot) draft.blanks.push(newBlank());
      const blank = draft.blanks[cutResult.slot];
      const piece = cutResult.removed.trim();
      if (piece) {
        if (!blank.answers.some((entry) => entry.trim().length > 0)) blank.answers = [piece];
        else if (!blank.answers.includes(piece)) blank.answers.push(piece);
      }
      // Re-rendering rebuilds the gap list; restoring the caret afterwards is
      // what lets the user cut the next hole without hunting for the sentence.
      this.pendingTemplateCaret = start + `${SLOT_OPEN}${cutResult.slot}${SLOT_CLOSE}`.length;
      this.render();
    };
  }

  private renderBlankEditor(cell: HTMLElement, draft: StudioDraft): void {
    const rows = cell.createDiv({ cls: "sfc-blank-rows" });
    draft.blanks.forEach((blank, index) => {
      const row = rows.createDiv({ cls: "sfc-blank-row" });
      const number = typeof blank.slot === "number" ? blank.slot + 1 : index + 1;
      row.createSpan({ cls: "sfc-blank-index", text: `#${number}` });
      const answer = row.createEl("input", {
        cls: "sfc-input",
        attr: { type: "text", placeholder: `第 ${number} 个空的可接受答案` },
      });
      answer.value = blank.answers.join(", ");
      answer.oninput = () => {
        blank.answers = answer.value.split(/[,，]/).map((entry) => entry.trim());
        this.schedulePreview();
      };
      const cue = row.createEl("input", {
        cls: "sfc-input sfc-input-cue",
        attr: { type: "text", placeholder: "提示（可空）" },
      });
      cue.value = blank.cue ?? "";
      cue.oninput = () => {
        blank.cue = cue.value;
      };
      const label = row.createEl("label", { cls: "sfc-check" });
      const sensitive = label.createEl("input", { attr: { type: "checkbox" } });
      sensitive.checked = blank.caseSensitive === true;
      sensitive.onchange = () => {
        blank.caseSensitive = sensitive.checked;
      };
      label.createSpan({ text: "区分大小写" });
      const remove = row.createEl("button", {
        cls: "sfc-icon",
        attr: { type: "button", "aria-label": "删除这个空", title: "删除这个空" },
      });
      setIcon(remove, "x");
      remove.onclick = () => {
        // Renumbering through `removeSlot` is what keeps the later answers
        // aligned; a plain splice would shift every answer after the hole.
        const slot = typeof blank.slot === "number" ? blank.slot : index;
        const next = removeSlot(draft.template, draft.blanks, slot);
        draft.template = next.template;
        draft.blanks = next.blanks;
        if (!draft.blanks.length) draft.blanks.push(newBlank());
        this.render();
      };
    });

    const actions = cell.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "添加空" });
    add.onclick = () => {
      draft.blanks.push(newBlank());
      this.render();
    };

    const allLabel = actions.createEl("label", { cls: "sfc-check" });
    const allBlanks = allLabel.createEl("input", { attr: { type: "checkbox" } });
    allBlanks.checked = draft.allBlanks;
    allBlanks.onchange = () => {
      draft.allBlanks = allBlanks.checked;
    };
    allLabel.createSpan({ text: "一张卡问所有空" });
  }

  private renderPointEditor(cell: HTMLElement, draft: StudioDraft): void {
    const rows = cell.createDiv({ cls: "sfc-blank-rows" });
    draft.keyPoints.forEach((point, index) => {
      const row = rows.createDiv({ cls: "sfc-blank-row" });
      const text = row.createEl("input", {
        cls: "sfc-input",
        attr: { type: "text", placeholder: `要点 ${index + 1}` },
      });
      text.value = point.text;
      text.oninput = () => {
        point.text = text.value;
      };
      const label = row.createEl("label", { cls: "sfc-check" });
      const required = label.createEl("input", { attr: { type: "checkbox" } });
      required.checked = point.required;
      required.onchange = () => {
        point.required = required.checked;
      };
      label.createSpan({ text: "必需" });
      const remove = row.createEl("button", {
        cls: "sfc-icon",
        attr: { type: "button", "aria-label": "删除这个要点", title: "删除这个要点" },
      });
      setIcon(remove, "x");
      remove.onclick = () => {
        draft.keyPoints.splice(index, 1);
        this.render();
      };
    });

    const actions = cell.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "添加要点" });
    add.onclick = () => {
      draft.keyPoints.push({ text: "", required: false });
      this.render();
    };
  }

  private renderField(
    parent: HTMLElement,
    label: string,
    hint: string,
    build: (cell: HTMLElement) => void,
  ): void {
    const field = parent.createDiv({ cls: "sfc-field" });
    field.createDiv({ cls: "sfc-field-label" }).setText(label);
    const cell = field.createDiv({ cls: "sfc-field-body" });
    build(cell);
    if (hint) field.createDiv({ cls: "sfc-field-hint", text: hint });
  }

  /**
   * Offer the per-section AI menu on an existing field body.
   *
   * A helper rather than a new parameter on every `renderField` call: the field
   * elements are created in a dozen places, and a signature change would touch
   * every one of them to add a menu to six. The whole field is marked, not just
   * the text box, because the label is what the user right-clicks when they are
   * thinking "this part".
   */
  private markAiField(cell: HTMLElement, target: AiFieldTarget): void {
    // Per-field AI is retired with the old in-pane path; the DSH chat owns
    // generation and the studio form stays a plain form.
    void cell;
    void target;
    void this.onFieldContextMenu;
  }

  private onFieldContextMenu(event: MouseEvent, target: AiFieldTarget): void {
    if (!hostGate(this.app).ok) return;
    event.preventDefault();
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(`AI 生成「${AI_FIELD_LABEL[target]}」`)
        .setIcon("sparkles")
        .onClick(() => this.openFieldAi(target)),
    );
    if (target === "explanation") {
      menu.addItem((item) =>
        item
          .setTitle("给记忆口诀")
          .setIcon("lightbulb")
          .onClick(() => this.openFieldAi(target, "给一个顺口、好记的口诀或谐音，写进解析。")),
      );
    }
    menu.showAtMouseEvent(event);
  }

  /** Open the one-field dialog for whatever the studio form currently holds. */
  private openFieldAi(target: AiFieldTarget, instruction = ""): void {
    const draft = this.draftOrInit();
    new FieldAiModal(this.app, {
      target,
      draft,
      instruction,
      sourceExcerpt: this.aiText.trim() || this.selectionInfo()?.quote,
      onApply: (value) => {
        const applied = applyFieldValue(this.draftOrInit(), target, value);
        this.draft = applied.draft;
        this.draftErrors = applied.problems;
        this.render();
      },
    }).open();
  }

  /** The library menu: open the card in the studio, then the field dialog. */
  private openAiFieldForCard(cardId: string, target: AiFieldTarget, instruction = ""): void {
    this.openCardForEdit(cardId);
    // Next tick: `openCardForEdit` re-renders the pane, and the dialog should
    // appear over the form that already shows the card it will edit.
    window.setTimeout(() => this.openFieldAi(target, instruction), 0);
  }

  private textInput(
    cell: HTMLElement,
    value: string,
    placeholder: string,
    onChange: (value: string) => void,
  ): HTMLInputElement {
    const input = cell.createEl("input", { cls: "sfc-input", attr: { type: "text", placeholder } });
    input.value = value;
    input.oninput = () => {
      onChange(input.value);
      this.schedulePreview();
    };
    return input;
  }

  /**
   * A Markdown field with the media affordances attached.
   *
   * Attaching them here rather than to one "body" field is what makes an image
   * usable in a question stem, an answer and an explanation -- which is where
   * they are actually wanted. Three ways in, because they are three different
   * gestures: the button for discovery, paste for a screenshot, drop for a file
   * the user is looking at. All three funnel into one insert path.
   *
   * `label` is not decoration: it names the file that gets saved
   * (`题干 20260304-153012.png`), which is the only thing in the media folder
   * that says which field a picture went into.
   */
  private textArea(
    cell: HTMLElement,
    value: string,
    placeholder: string,
    rows: number,
    onChange: (value: string) => void,
    label = "",
    options: { raw?: boolean; tools?: (tools: HTMLElement, area: HTMLTextAreaElement) => void } = {},
  ): HTMLTextAreaElement {
    const wrap = cell.createDiv({ cls: "sfc-field" });
    const area = wrap.createEl("textarea", { cls: "sfc-input sfc-textarea", attr: { placeholder } });
    area.rows = rows;
    area.value = value;
    area.oninput = () => {
      onChange(area.value);
      this.schedulePreview();
      scheduleFieldPreview();
    };

    // The preview is the point of this field: an inserted image is useless as a
    // line of `![[...]]` text, and reading the markup back is exactly what the
    // user cannot do in their head. So the field *shows* the rendered result and
    // keeps the raw text behind a toggle, rather than the other way round.
    const preview = wrap.createDiv({ cls: "sfc-field-preview" });
    let pending = 0;
    const render = (): void => {
      const text = area.value.trim();
      preview.empty();
      if (!text) {
        preview.createSpan({ cls: "sfc-muted sfc-small", text: "（还没有内容）" });
        return;
      }
      void renderMarkdown(this.app, this, preview, text, this.sourcePath()).catch(() => {
        /* a render failure must not take the form down */
      });
    };
    const scheduleFieldPreview = (): void => {
      if (pending) window.clearTimeout(pending);
      // Shorter than the card preview's debounce: this one is feedback on the
      // field the user is looking at, and 600ms of stale text reads as a lag.
      pending = window.setTimeout(render, 180);
    };

    const tools = wrap.createDiv({ cls: "sfc-media-tools" });
    const editButton = tools.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: "编辑原文",
      attr: { type: "button" },
    });
    editButton.onclick = () => {
      area.toggleClass("sfc-hidden", !area.hasClass("sfc-hidden"));
      editButton.setText(area.hasClass("sfc-hidden") ? "编辑原文" : "收起原文");
    };
    if (!options.raw) area.addClass("sfc-hidden");
    editButton.setText(options.raw ? "收起原文" : "编辑原文");
    render();

    const insertButton = tools.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: "插入图片",
      attr: { type: "button" },
    });
    insertButton.onclick = () => void this.insertInto(area, "image/*", onChange, label);

    const fileButton = tools.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: "插入文件",
      attr: { type: "button" },
    });
    fileButton.onclick = () => void this.insertInto(area, "", onChange, label);

    const recordButton = tools.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: "录音",
      attr: { type: "button" },
    });
    recordButton.onclick = () => void this.toggleRecording(area, recordButton, onChange, label);

    // A caller can attach its own tools; the cloze template uses it for
    // bold / italic / cut-a-hole, which belong to that field and nowhere else.
    options.tools?.(tools, area);

    tools.createSpan({ cls: "sfc-muted sfc-small", text: "也可以直接粘贴或拖入" });

    // Paste is the fast path for a screenshot, and the one gesture a text box
    // would otherwise swallow: without this the image goes nowhere and the user
    // sees a field that "does not accept images".
    area.addEventListener("paste", (event) => {
      const images = imageFilesOf(event);
      if (!images.length) return;
      event.preventDefault();
      void this.insertFiles(area, images, onChange, label);
    });
    area.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
    });
    area.addEventListener("drop", (event) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      void this.insertFiles(area, files, onChange, label);
    });
    return area;
  }

  /**
   * The folder the media for the card being drafted belongs in.
   *
   * The linked passage is the identity when there is one, because two cards made
   * from the same paragraph should share their pictures rather than duplicate
   * them. Without a passage, the note's path stands in -- media still lands in
   * one place instead of the vault root, and the folder name still says which
   * note it came from.
   */
  private mediaTarget(folderKey: string, label: string): MediaTarget | undefined {
    // The decision lives in `capture.ts` as a pure function, so the placement
    // setting's behaviour is tested rather than only observable by hand.
    return resolveMediaTarget(
      this.plugin.store.settings.mediaPlacement,
      this.mediaSource(),
      folderKey,
      label,
    );
  }

  /** The card being edited, when there is one; its block id names the folder. */
  private mediaSource(): MediaSource | null {
    const file = this.sourcePath();
    if (!file) return null;
    return { file };
  }

  /** Open a picker and insert whatever comes back. */
  private async insertInto(
    area: HTMLTextAreaElement,
    accept: string,
    onChange: (value: string) => void,
    label: string,
  ): Promise<void> {
    const files = await pickFiles(accept, true);
    if (files.length) await this.insertFiles(area, files, onChange, label);
  }

  /** Save files as attachments and put their embeds into the field. */
  private async insertFiles(
    area: HTMLTextAreaElement,
    files: File[],
    onChange: (value: string) => void,
    label: string,
  ): Promise<void> {
    try {
      const inserted = await insertPickedFiles(this.app, files, {
        sourcePath: this.sourcePath(),
        media: this.mediaTarget(this.mediaFolderKey(), label),
      });
      if (!inserted.length) return;
      let text = area.value;
      let caret = area.selectionStart ?? text.length;
      for (const item of inserted) {
        const next = insertAt(text, caret, item.markdown);
        text = next.text;
        caret = next.caret;
      }
      area.value = text;
      onChange(text);
      // Restoring the caret is what makes a second insert land after the first
      // rather than at the top of the field.
      area.focus();
      area.setSelectionRange(caret, caret);
      this.schedulePreview();
    } catch (error) {
      new Notice(`插入失败：${describe(error)}`, 10000);
    }
  }

  /** Start recording into the field, or stop a recording already running. */
  private async toggleRecording(
    area: HTMLTextAreaElement,
    button: HTMLButtonElement,
    onChange: (value: string) => void,
    label: string,
  ): Promise<void> {
    if (this.recording) {
      // The abort handler stops the recorder; `recordAudio` then resolves with
      // whatever was captured, so a short accidental press is not thrown away.
      this.recording.abort();
      return;
    }
    const controller = new AbortController();
    this.recording = controller;
    button.setText("停止录音");
    button.addClass("sfc-recording");
    try {
      const result = await recordAudio(this.app, {
        sourcePath: this.sourcePath(),
        signal: controller.signal,
        onTick: (seconds) => button.setText(`停止录音 ${seconds}s`),
        media: this.mediaTarget(this.mediaFolderKey(), label),
      });
      if (!result) {
        new Notice("没有录到内容。", 6000);
        return;
      }
      const next = insertAt(area.value, area.selectionStart ?? area.value.length, result.markdown);
      area.value = next.text;
      onChange(next.text);
      area.focus();
      area.setSelectionRange(next.caret, next.caret);
      this.schedulePreview();
      new Notice(`已插入录音（${result.seconds} 秒）：${result.path}`, 8000);
    } catch (error) {
      new Notice(describe(error), 12000);
    } finally {
      this.recording = null;
      button.setText("录音");
      button.removeClass("sfc-recording");
    }
  }

  private shortReference(): string {
    return (this.draftOrInit().answer.split(/\r?\n/)[0] ?? "").trim();
  }

  private shortAlternatives(): string {
    return this.draftOrInit().answer.split(/\r?\n/).slice(1).join("\n").trim();
  }

  /**
   * Short answers keep their alternatives in one field.
   *
   * `acceptedShortAnswers` already treats a multi-line answer as "each line is
   * an alternative, and the whole block is one too", so the reference answer and
   * its alternatives are the same stored value -- splitting them here is only a
   * way to show two boxes without a second source of truth to keep in step.
   */
  private setShortAnswer(reference: string, alternatives: string): void {
    this.draftOrInit().answer = [reference.trim(), alternatives.trim()].filter(Boolean).join("\n");
  }

  private renderPreview(root: HTMLElement): void {
    const box = root.createDiv({ cls: "sfc-preview" });
    box.createDiv({ cls: "sfc-field-label", text: "预览" });
    const body = box.createDiv({ cls: "sfc-preview-body" });
    const text = this.previewSource();
    if (!text.trim()) {
      body.createSpan({ cls: "sfc-muted", text: "还没有可以预览的题干。" });
      return;
    }
    void renderMarkdown(this.app, this, body, text, this.sourcePath());
  }

  /** What the preview shows: the same material the card will ask about. */
  private previewSource(): string {
    const draft = this.draftOrInit();
    const inline = draft.promptInline.trim();
    if (draft.promptSource === "inline") return inline;
    const live = this.selectionInfo()?.quote ?? "";
    if (draft.promptSource === "live") return live || inline;
    return [live, inline].filter(Boolean).join("\n\n");
  }

  private sourcePath(): string {
    return this.viewForSelection()?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
  }

  /**
   * What identifies "the material this card is made from" for the media folder.
   *
   * There is no block id yet at draft time -- the marker is written when the card
   * is saved -- so the key is the line the passage starts on plus a hash of its
   * opening words. Two cards made from one paragraph therefore share a folder,
   * which is the point: a picture of the passage is not owned by the question
   * about it, and making a second card must not duplicate the file.
   *
   * The marker-stripping that makes the second card land in the first card's
   * folder lives in `passageKey`, with its tests.
   */
  private mediaFolderKey(): string {
    const selection = this.selectionInfo();
    if (!selection) return "";
    return passageKey(selection.quote, selection.fromLine);
  }

  private schedulePreview(): void {
    if (this.previewTimer != null) window.clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => {
      this.previewTimer = null;
      const holder = this.containerEl.querySelector<HTMLElement>(".sfc-preview-body");
      if (!holder) return;
      holder.empty();
      const text = this.previewSource();
      if (!text.trim()) {
        holder.createSpan({ cls: "sfc-muted", text: "还没有可以预览的题干。" });
        return;
      }
      void renderMarkdown(this.app, this, holder, text, this.sourcePath());
    }, 200);
  }

  private renderDraftActions(
    root: HTMLElement,
    selection: { file: TFile; fromLine: number } | null,
  ): void {
    // The link decision is visible rather than a hidden consequence of which
    // button was pressed. Editing an existing card offers "keep" as well, so
    // saving a typo fix does not silently detach the card from its passage.
    const current = this.editingId ? this.plugin.store.card(this.editingId) : null;
    const hasLinks = Boolean(current?.links?.length);
    const fallback: "keep" | "selection" | "none" = this.editingId
      ? hasLinks
        ? "keep"
        : selection
          ? "selection"
          : "none"
      : selection
        ? "selection"
        : "none";
    const mode = this.draftLinkMode ?? fallback;
    this.draftLinkMode = mode;

    const linkRow = root.createDiv({ cls: "sfc-link-row" });
    if (this.editingId) {
      const select = linkRow.createEl("select", { cls: "dropdown sfc-link-select" });
      if (hasLinks) {
        select.createEl("option", {
          value: "keep",
          text: `保持现状（^${current?.links?.[0]?.blockId ?? ""}）`,
        });
      }
      select.createEl("option", {
        value: "selection",
        text: selection
          ? `改为关联到当前选区（${selection.file.basename} 第 ${selection.fromLine + 1} 行）`
          : "改为关联到当前选区（先在笔记里选中一段）",
      });
      select.createEl("option", { value: "none", text: "不关联（独立卡片）" });
      select.value = mode;
      select.onchange = () => {
        this.draftLinkMode = select.value as "keep" | "selection" | "none";
      };
    } else {
      const linkToggle = linkRow.createEl("input", { cls: "sfc-link-toggle", attr: { type: "checkbox" } });
      linkToggle.checked = mode === "selection";
      linkToggle.disabled = !selection;
      linkToggle.onchange = () => {
        this.draftLinkMode = linkToggle.checked ? "selection" : "none";
      };
      const linkLabel = linkRow.createEl("label", { cls: "sfc-link-label" });
      if (selection) {
        linkLabel.setText(`保存时关联到选中的段落（${selection.file.basename} 第 ${selection.fromLine + 1} 行）`);
      } else {
        linkLabel.setText("保存时关联到一段内容  先在笔记里选中一段，这个选项才会可用");
        linkLabel.addClass("sfc-muted");
      }
    }

    const row = root.createDiv({ cls: "sfc-actions" });
    const save = row.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "保存" });
    save.onclick = () => void this.saveDraft(mode);
    const saveNew = row.createEl("button", { cls: "sfc-btn", text: "保存为独立卡片" });
    saveNew.onclick = () => void this.saveDraft("none");
  }
  private async saveDraft(linkMode: "keep" | "selection" | "none"): Promise<void> {
    const draft = this.draftOrInit();
    const problems = validateDraft(draft).map((problem) => problem.message);
    if (problems.length) {
      // Refused before the note is touched, which is the whole reason validation
      // lives in a pure module: a rejected save must not leave a stray marker.
      this.draftErrors = problems;
      this.render();
      return;
    }

    // Editing an existing card: content, deck and tags change, id and schedule
    // do not. The link is changed only when the user asked for it.
    if (this.editingId) {
      const existing = this.plugin.store.card(this.editingId);
      const now = dayOfInstant(Date.now());
      const updated = this.plugin.store.updateCard(this.editingId, {
        deck: normalizeDeckPath(draft.deck || null),
        tags: draft.tags,
        content: draftToContent(draft),
        preview: previewOf(draft),
        now,
      });
      if (!updated) {
        this.draftErrors = ["这张卡已经不在卡片集合里了。"];
        this.render();
        return;
      }
      this.plugin.store.flush();

      if (linkMode === "selection") {
        const selection = this.selectionInfo();
        if (!selection) {
          this.draftErrors = ["要先在笔记里选中一段内容，才能关联到选区。"];
          this.render();
          return;
        }
        const attached = await this.plugin.attachCardToSelection(this.editingId, {
          file: selection.file,
          fromLine: selection.fromLine,
          toLine: selection.toLine,
          toCh: selection.toCh,
          quote: selection.quote,
        });
        if (!attached) {
          this.draftErrors = ["没能写入段落标记，卡片内容已更新，但关联没有改动。"];
          this.render();
          return;
        }
      } else if (linkMode === "none" && existing?.links?.length) {
        // Detaching keeps the `^marker`: one marker may anchor several cards,
        // and deleting it here would orphan the others without asking.
        this.plugin.store.setCardLinks(this.editingId, [], now);
        this.plugin.store.flush();
        if (existing.file) await this.plugin.recheckLinksFor(existing.file);
      }

      this.plugin.notify("已更新这张卡片。", 5000);
      this.draftErrors = [];
      this.editingId = null;
      this.editingPreview = "";
      this.draftLinkMode = null;
      this.draft = emptyDraft(draft.kind);
      this.tab = "library";
      this.render();
      return;
    }

    const withNote = linkMode === "selection";
    const selection = withNote ? this.selectionInfo() : null;
    if (withNote && !selection) {
      this.draftErrors = [];
      this.plugin.notify("请先在笔记里选中一段内容，或把关联改成「不关联」。", 6000);
      this.render();
      return;
    }
    try {
      const result = await this.plugin.createFromDraft({
        draft,
        file: selection?.file ?? null,
        ...(selection
          ? {
              selection: {
                fromLine: selection.fromLine,
                toLine: selection.toLine,
                toCh: selection.toCh,
                quote: selection.quote,
              },
            }
          : {}),
      });
      this.plugin.notify(
        result.blockId
          ? `已保存 ${result.ids.length} 张卡片，并关联到 ^${result.blockId}。`
          : `已保存 ${result.ids.length} 张独立卡片。` +
            `想在笔记里标出位置的话，选中一段内容后重新制卡即可关联。`,
        6000,
      );
      this.draftErrors = [];
      this.draftLinkMode = null;
      this.draft = emptyDraft(draft.kind);
      this.tab = "library";
      this.render();
    } catch (error) {
      this.draftErrors = [describe(error)];
      this.render();
    }
  }
  /**
   * The note selection this form would be saved against.
   *
   * `listSelections` rather than `getSelection`, because the marker is inserted
   * at the *last line* of the selection and the range is what says where that
   * is. A multi-line selection therefore links the whole passage, not just the
   * line the caret happens to be on.
   */
  private selectionInfo(): { file: TFile; fromLine: number; toLine: number; toCh: number; quote: string } | null {
    const view = this.viewForSelection();
    if (!view || !view.file) return null;
    const ranges = view.editor.listSelections();
    if (!ranges.length) return null;
    const range = ranges[0];
    const forward = range.anchor.line < range.head.line || range.anchor.line === range.head.line && range.anchor.ch <= range.head.ch;
    const start = forward ? range.anchor : range.head;
    const end = forward ? range.head : range.anchor;
    const quote = view.editor.getRange(start, end).trim();
    if (!quote) return null;
    return { file: view.file, fromLine: start.line, toLine: end.line, toCh: end.ch, quote };
  }

  /**
   * The markdown view the selection lives in.
   *
   * `getActiveViewOfType` alone is not enough: a click on a button in this pane
   * makes the *pane* the active leaf, so the active view would be this one and
   * the note's selection would look empty at exactly the moment the user asks
   * for it. The fallback walks the open markdown leaves instead.
   */
  private viewForSelection(): MarkdownView | null {
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file) return active;
    const current = this.app.workspace.getActiveFile();
    let first: MarkdownView | null = null;
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) continue;
      if (current && view.file?.path === current.path) return view;
      if (!first) first = view;
    }
    return first;
  }

  // -- library ----------------------------------------------------------
  // -- links ------------------------------------------------------------

  /** The `^block` passages in a note, as pickable link choices. */
  private async linkChoicesForFile(path: string): Promise<LinkChoice[]> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return [];
    let text = "";
    try {
      text = await this.app.vault.cachedRead(file);
    } catch {
      return [];
    }
    const choices: LinkChoice[] = [];
    for (const token of findBlockTokens(text)) {
      const block = blockTextAt(text, token.id);
      const excerpt = (block?.text ?? "").replace(/\s+/g, " ").trim();
      choices.push({
        label: `#${token.id}${excerpt ? `  ${excerpt.length > 60 ? `${excerpt.slice(0, 59)}` : excerpt}` : ""}`,
        link: {
          file: path,
          blockId: token.id,
          quote: (block?.text ?? "").trim(),
          role: "primary",
          ...(block ? { line: block.fromLine + 1 } : {}),
        },
        kind: "block",
      });
    }
    return choices;
  }

  /** Open the passage picker for one card. */
  private openLinkPicker(cardId: string): void {
    const card = this.plugin.store.card(cardId);
    if (!card) {
      this.plugin.notify("这张卡已经不在卡片集合里了。");
      return;
    }
    const active = this.app.workspace.getActiveFile();
    const selection = this.selectionInfo();
    void (async () => {
      const choices = active ? await this.linkChoicesForFile(active.path) : [];
      if (selection) {
        choices.unshift({
          label: `当前选中的段落（${selection.file.basename} 第 ${selection.fromLine + 1} 行）`,
          link: null,
          kind: "selection",
        });
      }
      new LinkPickerModal(this.app, {
        title: `把「${card.preview || card.id}」关联到`,
        choices,
        onChoose: (choice) => {
          if (choice.kind === "selection") {
            if (!selection) {
              this.plugin.notify("请先在笔记里选中一段内容。", 5000);
              return;
            }
            void this.plugin
              .attachCardToSelection(cardId, {
                file: selection.file,
                fromLine: selection.fromLine,
                toLine: selection.toLine,
                toCh: selection.toCh,
                quote: selection.quote,
              })
              .then((ok) => {
                if (ok) this.plugin.notify("已关联到选中的段落。", 4000);
                this.render();
              });
            return;
          }
          void this.applyCardLinks(cardId, choice.link);
        },
      }).open();
    })();
  }

  /**
   * Replace (or clear) a card's links and re-check the affected notes at once.
   *
   * `id`, schedule and review history are untouched: moving a card to a new
   * passage is an edit to where its material lives, not a new card.
   */
  private async applyCardLinks(cardId: string, link: CardLink | null): Promise<void> {
    const card = this.plugin.store.card(cardId);
    if (!card) {
      this.plugin.notify("这张卡已经不在卡片集合里了。");
      return;
    }
    const previousFile = card.file;
    const updated = this.plugin.store.setCardLinks(cardId, link ? [link] : [], dayOfInstant(Date.now()));
    if (!updated) {
      this.plugin.notify("没能更新关联：这张卡刚刚被别处改过，请重试。", 6000);
      this.render();
      return;
    }
    this.plugin.store.flush();
    const paths = new Set<string>();
    if (previousFile) paths.add(previousFile);
    for (const item of updated.links ?? []) paths.add(item.file);
    if (link) paths.add(link.file);
    for (const path of paths) await this.plugin.recheckLinksFor(path);
    this.plugin.notify(link ? "已更新关联。" : "已解除关联。笔记里的 ^标记 会保留。", 6000);
    this.render();
  }

  private renderLibrary(root: HTMLElement): void {
    const all = this.plugin.store.allCards;
    const head = root.createDiv({ cls: "sfc-header" });
    const left = head.createDiv({ cls: "sfc-header-main" });
    left.createEl("h4", { text: "卡片库" });
    this.libraryCount = left.createSpan({ cls: "sfc-muted sfc-small" });

    const filters = root.createDiv({ cls: "sfc-filters" });
    const search = filters.createEl("input", {
      cls: "sfc-input",
      attr: { type: "search", placeholder: "搜索题干…" },
    });
    search.value = this.query;
    // Only the list is rebuilt on a keystroke: re-rendering the whole page would
    // take the caret out of the box the user is typing in.
    search.oninput = () => {
      this.query = search.value;
      this.renderLibraryRows();
    };

    this.renderSelect(
      filters,
      this.libraryDeck,
      [{ value: "", label: "全部牌组" }, ...deckNames(all).map((deck) => ({ value: deck, label: deck }))],
      (value) => {
        this.libraryDeck = value;
        this.renderLibraryRows();
      },
    );
    this.renderSelect(
      filters,
      this.libraryKind,
      [
        { value: "all", label: "全部题型" },
        ...this.enabledKinds().map((kind) => ({ value: kind, label: KIND_LABEL[kind] })),
      ],
      (value) => {
        this.libraryKind = value as QuestionKind | "all";
        this.renderLibraryRows();
      },
    );
    this.renderSelect(
      filters,
      this.libraryState,
      [
        { value: "all", label: "全部状态" },
        { value: "new", label: "新卡" },
        { value: "learning", label: "学习中" },
        { value: "relearning", label: "重学中" },
        { value: "review", label: "复习中" },
        { value: "missing", label: "来源已失效" },
        { value: "suspended", label: "已暂停" },
      ],
      (value) => {
        this.libraryState = value;
        this.renderLibraryRows();
      },
    );

    const tools = filters.createDiv({ cls: "sfc-toolbar" });
    const choose = tools.createEl("button", { cls: "sfc-btn sfc-small", text: this.selecting ? "退出选择" : "选择" });
    choose.onclick = () => this.toggleSelecting();
    if (this.selecting) {
      this.selectionCountEl = tools.createSpan({ cls: "sfc-muted sfc-small", text: `已选 ${this.selected.size} 张` });
      const all = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "全选筛选结果" });
      all.onclick = () => this.selectAllFiltered();
      const add = tools.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "加入卡列表" });
      add.onclick = () => this.addSelectedToList();
      const study = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "立即复习" });
      study.onclick = () => this.startSelectedSession();
      const pause = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "暂停" });
      pause.onclick = () => this.batchSuspend(true);
      const resume = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "恢复" });
      resume.onclick = () => this.batchSuspend(false);
      const remove = tools.createEl("button", { cls: "sfc-btn sfc-small sfc-warn", text: "删除" });
      remove.onclick = () => void this.batchDelete();
    }

    this.libraryList = root.createDiv({ cls: "sfc-list sfc-panel sfc-stagger" });
    this.renderLibraryRows();
  }

  private renderSelect(
    cell: HTMLElement,
    value: string,
    options: { value: string; label: string }[],
    onChange: (value: string) => void,
  ): HTMLSelectElement {
    const select = cell.createEl("select", { cls: "dropdown" });
    for (const option of options) {
      const item = select.createEl("option", { text: option.label, value: option.value });
      if (option.value === value) item.selected = true;
    }
    select.onchange = () => onChange(select.value);
    return select;
  }

  // -- panels, home and card lists --------------------------------------

  /** A titled panel; every new page is built from these. */
  private panel(
    root: HTMLElement,
    title: string,
    buttons: { label: string; onClick: () => void }[] = [],
    collapseKey?: string,
  ): HTMLElement {
    const panel = root.createDiv({ cls: "sfc-panel" });
    const head = panel.createDiv({ cls: "sfc-panel-head" });
    if (collapseKey) {
      const toggle = head.createEl("button", {
        cls: "sfc-panel-toggle",
        text: this.collapsed.has(collapseKey) ? ">" : "v",
        attr: { type: "button", "aria-label": this.collapsed.has(collapseKey) ? "展开" : "折叠" },
      });
      toggle.onclick = () => {
        if (this.collapsed.has(collapseKey)) this.collapsed.delete(collapseKey);
        else this.collapsed.add(collapseKey);
        this.render();
      };
    }
    head.createSpan({ cls: "sfc-panel-title", text: title });
    const actions = head.createDiv({ cls: "sfc-panel-actions" });
    for (const button of buttons) {
      const node = actions.createEl("button", { cls: "sfc-btn sfc-small", text: button.label });
      node.onclick = button.onClick;
    }
    const body = panel.createDiv({ cls: "sfc-panel-body" });
    if (collapseKey && this.collapsed.has(collapseKey)) body.addClass("sfc-collapsed");
    return body;
  }

  private static stat(root: HTMLElement, label: string, value: string, hint = ""): void {
    const card = root.createDiv({ cls: "sfc-stat-card" });
    card.createDiv({ cls: "sfc-stat-card-value", text: value });
    card.createDiv({ cls: "sfc-stat-card-label", text: label });
    if (hint) card.createDiv({ cls: "sfc-stat-card-hint", text: hint });
  }

  private homeData(): { stats: OverviewStats; activity: Map<string, DayActivity> } {
    const day = dayOfInstant(Date.now());
    const key = `${this.plugin.store.reviewCount()}:${day}:${this.plugin.store.cardLists.length}:${this.plugin.store.allCards.length}`;
    if (this.homeCache?.key === key) return this.homeCache;
    const activity = activityByDay(this.plugin.store.reviewEntries);
    const stats = overviewStats({
      cards: this.plugin.store.allCards,
      activity,
      today: day,
      queue: this.duePlan(),
      now: Date.now(),
      listCount: this.plugin.store.cardLists.length,
    });
    this.homeCache = { key, activity, stats };
    return this.homeCache;
  }

  // -- home workbench: tasks and calendar ---------------------------------

  private renderHomeWorkbench(root: HTMLElement): void {
    const wrap = root.createDiv({ cls: "sfc-home-workbench" });
    const taskPanel = this.panel(wrap, "今日任务", [
      { label: "打开任务", onClick: () => this.openTodoPane() },
      { label: "AI 安排", onClick: () => this.askAgentForTasks() },
    ], "home-tasks");
    this.homeTaskBody = taskPanel;
    const calendarPanel = this.panel(wrap, "月历", [
      { label: "打开日历", onClick: () => this.openTodoCalendar() },
    ], "home-calendar");
    this.homeCalendarBody = calendarPanel;
    this.renderHomeTasks();
    this.renderHomeCalendar();
    void this.loadHomeWorkbench();
  }

  private async loadHomeWorkbench(): Promise<void> {
    if (this.homeWorkbenchLoading) return;
    this.homeWorkbenchLoading = true;
    const seq = ++this.homeWorkbenchSeq;
    this.homeTodoApi = getApi<TodoApi>(this.plugin.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    let groups: TodoTaskGroups | null = null;
    let calendar: TodoCalendarEntry[] = [];
    let error = "";
    if (this.homeTodoApi) {
      const month = this.homeMonth || dayOfInstant(Date.now()).slice(0, 7) + "-01";
      const cells = monthGrid(month, this.plugin.store.settings.calendarWeekStart);
      const start = cells[0]?.day ?? month;
      const end = cells[cells.length - 1]?.day ?? month;
      try {
        groups = await this.homeTodoApi.taskGroups();
        calendar = await this.homeTodoApi.calendar({ start, end });
      } catch (problem) {
        error = describe(problem);
      }
    } else {
      error = "未找到 Daily Todos 任务插件（需要 v3）。启用并更新后，任务与月历会出现在这里。";
    }
    if (seq !== this.homeWorkbenchSeq) return;
    this.homeWorkbenchLoading = false;
    this.homeGroups = groups;
    this.homeCalendar = calendar;
    this.homeWorkbenchError = error;
    this.renderHomeTasks();
    this.renderHomeCalendar();
  }

  private homeMonthValue(): string {
    if (this.homeMonth) return this.homeMonth;
    return dayOfInstant(Date.now()).slice(0, 7) + "-01";
  }

  private renderHomeTasks(): void {
    const body = this.homeTaskBody;
    if (!body) return;
    body.empty();
    if (!this.homeTodoApi) {
      body.createDiv({ cls: "sfc-muted sfc-small", text: this.homeWorkbenchError || "任务插件不可用。" });
      return;
    }
    if (this.homeWorkbenchError) {
      body.createDiv({ cls: "sfc-muted sfc-small", text: this.homeWorkbenchError });
      return;
    }
    const groups = this.homeGroups;
    if (!groups) {
      body.createDiv({ cls: "sfc-muted sfc-small", text: "正在读取任务…" });
      return;
    }
    const sections: { key: keyof TodoTaskGroups; label: string }[] = [
      { key: "overdue", label: "逾期" },
      { key: "today", label: "今天" },
      { key: "upcoming", label: "未来 7 天" },
    ];
    let shown = 0;
    for (const section of sections) {
      const rows = groups[section.key].filter((task) => !task.cancelled).slice(0, 5);
      if (!rows.length) continue;
      body.createDiv({ cls: "sfc-task-section", text: section.label + " · " + String(groups[section.key].length) });
      for (const task of rows) {
        this.renderHomeTaskRow(body, task);
        shown += 1;
      }
    }
    if (!shown) body.createDiv({ cls: "sfc-muted sfc-small", text: "今天没有任务。可以直接让 Agent 帮你安排。" });
    const pending = this.plugin.taskDrafts?.pending().length ?? 0;
    if (pending) {
      const open = body.createEl("button", { cls: "sfc-btn sfc-small sfc-task-draft-link", text: "AI 任务草稿 " + String(pending), attr: { type: "button" } });
      open.onclick = () => new TaskDraftInboxModal(this.app, this.plugin).open();
    }
  }

  private renderHomeTaskRow(parent: HTMLElement, task: TodoTaskSummary): void {
    const row = parent.createDiv({ cls: "sfc-task-row" + (task.done ? " is-done" : "") });
    const check = row.createEl("button", {
      cls: "sfc-task-check" + (task.done ? " is-done" : ""),
      text: task.done ? "✓" : "",
      attr: { type: "button", "aria-label": task.done ? "取消完成" : "完成" },
    });
    check.onclick = (event) => {
      event.stopPropagation();
      void this.toggleHomeTask(task);
    };
    const main = row.createDiv({ cls: "sfc-task-main" });
    main.createDiv({ cls: "sfc-task-title", text: task.description });
    const meta = main.createDiv({ cls: "sfc-muted sfc-small" });
    const bits: string[] = [];
    if (task.due) bits.push(task.due);
    else if (task.scheduled) bits.push("计划 " + task.scheduled);
    if (task.priority) bits.push(task.priority);
    if (task.recurrence) bits.push("重复");
    if (task.target) bits.push("目标 " + String(task.target));
    meta.setText(bits.join(" · ") || "无日期");
    row.onclick = () => void this.homeTodoApi?.focusTodo(task.id);
  }

  private async toggleHomeTask(task: TodoTaskSummary): Promise<void> {
    if (!this.homeTodoApi) return;
    const result = await this.homeTodoApi.toggleTask(task.id);
    if (!result.ok) new Notice(result.message || "任务更新失败。");
    await this.loadHomeWorkbench();
  }

  private homeCalendarCells(): ReturnType<typeof monthGrid> {
    return monthGrid(this.homeMonthValue(), this.plugin.store.settings.calendarWeekStart);
  }

  private renderHomeCalendar(): void {
    const body = this.homeCalendarBody;
    if (!body) return;
    body.empty();
    const month = this.homeMonthValue();
    const bar = body.createDiv({ cls: "sfc-home-calendar-bar" });
    const prev = bar.createEl("button", { cls: "sfc-btn sfc-small", text: "‹", attr: { type: "button", "aria-label": "上个月" } });
    prev.onclick = () => {
      this.homeMonth = shiftSpan("month", month, -1, this.plugin.store.settings.calendarWeekStart);
      this.renderHomeCalendar();
      void this.loadHomeWorkbench();
    };
    bar.createSpan({ cls: "sfc-home-calendar-label", text: monthLabel(month) });
    const next = bar.createEl("button", { cls: "sfc-btn sfc-small", text: "›", attr: { type: "button", "aria-label": "下个月" } });
    next.onclick = () => {
      this.homeMonth = shiftSpan("month", month, 1, this.plugin.store.settings.calendarWeekStart);
      this.renderHomeCalendar();
      void this.loadHomeWorkbench();
    };
    const today = bar.createEl("button", { cls: "sfc-btn sfc-small", text: "今天", attr: { type: "button" } });
    today.onclick = () => {
      this.homeMonth = dayOfInstant(Date.now()).slice(0, 7) + "-01";
      this.renderHomeCalendar();
      void this.loadHomeWorkbench();
    };
    if (this.homeTodoApi) {
      const open = bar.createEl("button", { cls: "sfc-btn sfc-small", text: "打开", attr: { type: "button" } });
      open.onclick = () => void this.openTodoCalendar();
    }
    const week = body.createDiv({ cls: "sfc-home-calendar-week" });
    for (const name of weekdayLabels(this.plugin.store.settings.calendarWeekStart)) week.createSpan({ cls: "sfc-muted sfc-small", text: name });
    const dueByDay = this.dueCardsByDay();
    const milestoneByDay = this.milestonesByDay();
    const grid = body.createDiv({ cls: "sfc-home-calendar-grid" });
    const todayDay = dayOfInstant(Date.now());
    const taskCounts = new Map<string, number>();
    for (const entry of this.homeCalendar) taskCounts.set(entry.day, (taskCounts.get(entry.day) ?? 0) + 1);
    for (const cell of this.homeCalendarCells()) {
      const button = grid.createEl("button", {
        cls: "sfc-home-calendar-cell" + (cell.inMonth ? "" : " is-outside") + (cell.day === todayDay ? " is-today" : ""),
        attr: { type: "button", "aria-label": dayLabel(cell.day) },
      });
      button.createSpan({ cls: "sfc-home-calendar-day", text: String(Number(cell.day.slice(8, 10))) });
      const marks = button.createDiv({ cls: "sfc-home-calendar-marks" });
      const taskCount = taskCounts.get(cell.day) ?? 0;
      const dueCount = dueByDay.get(cell.day) ?? 0;
      const milestones = milestoneByDay.get(cell.day) ?? 0;
      if (taskCount) marks.createSpan({ cls: "sfc-home-calendar-mark is-task", text: "任务 " + String(taskCount) });
      if (dueCount) marks.createSpan({ cls: "sfc-home-calendar-mark is-card", text: "卡 " + String(dueCount) });
      if (milestones) marks.createSpan({ cls: "sfc-home-calendar-mark is-milestone", text: "计划" });
      button.onclick = () => this.openHomeCalendarDay(cell.day);
    }
    if (this.homeWorkbenchError && !this.homeTodoApi) body.createDiv({ cls: "sfc-muted sfc-small", text: this.homeWorkbenchError });
  }

  private dueCardsByDay(): Map<string, number> {
    const map = new Map<string, number>();
    for (const card of this.plugin.store.allCards) {
      if (card.orphaned || card.suspended) continue;
      const day = card.due.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      map.set(day, (map.get(day) ?? 0) + 1);
    }
    return map;
  }

  private milestonesByDay(): Map<string, number> {
    const map = new Map<string, number>();
    const plan = this.plugin.plans.active();
    for (const milestone of plan?.milestones ?? []) map.set(milestone.day, (map.get(milestone.day) ?? 0) + 1);
    return map;
  }

  private openHomeCalendarDay(day: string): void {
    const entries = this.homeCalendar.filter((entry) => entry.day === day);
    const byId = new Map<string, TodoTaskSummary>();
    for (const entry of entries) byId.set(entry.task.id, entry.task);
    for (const group of Object.values(this.homeGroups ?? {})) {
      for (const task of group) if (task.due === day || task.scheduled === day || task.start === day) byId.set(task.id, task);
    }
    const cards = this.plugin.store.allCards.filter((card) => !card.orphaned && !card.suspended && card.due.slice(0, 10) === day);
    const milestones = (this.plugin.plans.active()?.milestones ?? []).filter((milestone) => milestone.day === day);
    new CalendarDayModal(this.app, { day, tasks: [...byId.values()], entries, cards, milestones }, {
      toggleTask: (id) => {
        void (async () => {
          if (!this.homeTodoApi) return;
          const result = await this.homeTodoApi.toggleTask(id);
          if (!result.ok) new Notice(result.message || "任务更新失败。");
          await this.loadHomeWorkbench();
        })();
      },
      openTask: (task) => void this.homeTodoApi?.focusTodo(task.id),
      openCalendar: () => void this.openTodoCalendar(),
      openStudy: () => void this.plugin.activateStudyView(),
      askAgent: (dayValue, data) => this.askAgentForDay(dayValue, data),
    }).open();
  }

  private openTodoPane(): void {
    void this.homeTodoApi?.openTodos();
  }

  private openTodoCalendar(): void {
    void this.homeTodoApi?.openCalendar(this.homeMonthValue());
  }

  private askAgentForTasks(): void {
    this.plugin.openAgentWithPrompt("请根据我当前的任务和复习情况，安排今天和本周的学习任务。先用 getContext 读取上下文；需要新任务时调用 stageTasks 暂存任务草稿，不要直接写任务。");
  }

  private askAgentForDay(day: string, data: { tasks: TodoTaskSummary[]; cards: { preview?: string }[]; milestones: { label: string }[] }): void {
    const summary = [
      "请安排 " + day + " 的学习任务。",
      "当天任务：" + (data.tasks.map((task) => task.description).join("、") || "无"),
      "到期卡片：" + String(data.cards.length) + " 张",
      "计划节点：" + (data.milestones.map((milestone) => milestone.label).join("、") || "无"),
      "需要新任务时调用 stageTasks 暂存任务草稿，不要直接写任务。",
    ].join("\n");
    this.plugin.openAgentWithPrompt(summary);
  }

  private renderHome(root: HTMLElement): void {
    const { stats, activity } = this.homeData();
    const hero = this.panel(root, "卡片中心");
    hero.createDiv({ cls: "sfc-stat-card-value", text: stats.dueToday ? `今天还有 ${stats.dueToday} 张待复习` : "今天的复习已经完成" });
    hero.createDiv({
      cls: "sfc-muted sfc-small",
      text: `连续 ${stats.streak} 天  今天已学 ${stats.reviewedToday} 张  ${stats.listCount} 个卡列表`,
    });
    const heroActions = hero.createDiv({ cls: "sfc-actions" });
    const start = heroActions.createEl("button", { cls: "sfc-btn sfc-primary", text: "继续复习" });
    start.onclick = () => this.startTodaySession();
    const newList = heroActions.createEl("button", { cls: "sfc-btn", text: "新建卡列表" });
    newList.onclick = () => void this.openNewCardList();
    const library = heroActions.createEl("button", { cls: "sfc-btn", text: "卡片库" });
    library.onclick = () => this.switchTab("library");

    const grid = root.createDiv({ cls: "sfc-stat-grid" });
    StudyView.stat(grid, "今日待复习", String(stats.dueToday));
    StudyView.stat(grid, "今日已学", String(stats.reviewedToday));
    StudyView.stat(grid, "新卡", String(stats.newCount));
    StudyView.stat(grid, "学习中", String(stats.learning));
    StudyView.stat(grid, "总卡片", String(stats.total));
    StudyView.stat(grid, "连续天数", String(stats.streak));

    this.renderHomeWorkbench(root);

    const today = this.panel(root, "今日列表", [
      { label: "编辑", onClick: () => this.openTodayListEditor() },
      { label: "开始复习", onClick: () => this.startTodaySession() },
    ], "home-today");
    const ids = this.todayQueueIds();
    today.createDiv({ cls: "sfc-muted sfc-small", text: `${ids.length} 张待复习  今天已学 ${stats.reviewedToday} 张` });
    const preview = today.createDiv({ cls: "sfc-list" });
    for (const id of ids.slice(0, 4)) {
      const card = this.plugin.store.card(id);
      if (!card) continue;
      const row = preview.createDiv({ cls: "sfc-row sfc-row-plain" });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: card.preview || card.content?.promptInline || card.id });
      row.onclick = () => void this.openCardInQueue(card.id);
    }
    if (!ids.length) today.createDiv({ cls: "sfc-muted", text: "今天没有待复习的卡片。" });

    const lower = root.createDiv({ cls: "sfc-home-grid" });
    this.renderHeatmap(lower, activity);
    this.renderTrend(lower, activity);
    this.renderRecent(lower);
  }

  private renderHeatmap(root: HTMLElement, activity: Map<string, DayActivity>): void {
    const body = this.panel(root, "学习热力图", [{ label: "看全年", onClick: () => this.openYearHeatmap(activity) }], "home-heatmap");
    const grid = weekGrid(activity, dayOfInstant(Date.now()), 26);
    const scroll = body.createDiv({ cls: "sfc-heatmap-scroll" });
    const heat = scroll.createDiv({ cls: "sfc-heatmap" });
    heat.setAttribute("role", "img");
    heat.setAttribute("aria-label", "近 26 周学习热力图");
    for (const week of grid.weeks) {
      const column = heat.createDiv({ cls: "sfc-heat-week" });
      for (const cell of week.cells) {
        const node = column.createDiv({
          cls: heatCellClass(cell),
          attr: {
            title: cell.detail || `${cell.day}：${cell.value} 张卡`,
            "aria-label": cell.detail || `${cell.day}：${cell.value} 张卡`,
          },
        });
        if (!cell.pad && !cell.future) node.onclick = () => this.openDayActivity(cell.day);
      }
    }
    const legend = body.createDiv({ cls: "sfc-heat-legend" });
    legend.createSpan({ cls: "sfc-muted sfc-small", text: `共 ${grid.total} 张  有记录 ${grid.daysWithValue} 天` });
    const scale = legend.createSpan({ cls: "sfc-heat-scale" });
    scale.createSpan({ cls: "sfc-muted sfc-small", text: "少" });
    for (let index = 0; index <= 4; index += 1) scale.createSpan({ cls: `sfc-heat-cell ${HEAT_LEVEL_CLASS[index]}` });
    scale.createSpan({ cls: "sfc-muted sfc-small", text: "多" });
  }

  private openYearHeatmap(activity: Map<string, DayActivity>): void {
    const days = [...activity.keys()].sort();
    const years = [...new Set(days.map((day) => Number(day.slice(0, 4))))].filter((year) => Number.isFinite(year));
    const today = dayOfInstant(Date.now());
    const year = years.length ? Math.max(...years) : Number(today.slice(0, 4));
    new YearHeatmapModal(this.app, year, (y) => yearGrid(activity, y, today), (day) => this.openDayActivity(day)).open();
  }

  private openDayActivity(day: string): void {
    new DayActivityModal(this.app, this.plugin, day).open();
  }

  private renderTrend(root: HTMLElement, activity: Map<string, DayActivity>): void {
    const body = this.panel(root, "近 14 天", [], "home-trend");
    const points = recentTrend(activity, dayOfInstant(Date.now()), 14);
    const max = Math.max(1, ...points.map((point) => point.cards));
    const bars = body.createDiv({ cls: "sfc-chart" });
    for (const point of points) {
      const bar = bars.createDiv({ cls: "sfc-chart-bar" });
      const fill = bar.createDiv({ cls: "sfc-chart-fill" });
      fill.style.setProperty("--sfc-chart-height-value", `${Math.round((point.cards / max) * 100)}%`);
      fill.setAttribute("title", `${point.day}：${point.cards} 张`);
      bar.createSpan({ cls: "sfc-chart-label", text: point.day.slice(5) });
    }
    const stats = this.homeData().stats;
    body.createDiv({
      cls: "sfc-muted sfc-small",
      text: `近 7 天 ${stats.last7} 张  近 30 天 ${stats.last30} 张  正确率 ${Math.round((1 - stats.againRate30) * 100)}%`,
    });
  }

  private renderRecent(root: HTMLElement): void {
    const body = this.panel(root, "最近动态", [], "home-recent");
    const seen = new Set<string>();
    let shown = 0;
    for (let index = this.plugin.store.reviewEntries.length - 1; index >= 0 && shown < 5; index -= 1) {
      const entry = this.plugin.store.reviewEntries[index];
      if (!entry || entry.undone || seen.has(entry.cardId)) continue;
      seen.add(entry.cardId);
      shown += 1;
      const card = this.plugin.store.card(entry.cardId);
      const row = body.createDiv({ cls: "sfc-row sfc-row-plain" });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: card?.preview || entry.cardId });
      main.createSpan({ cls: "sfc-muted sfc-small", text: `${entry.day}  ${RATING_TEXT[entry.rating]}` });
    }
    if (!shown) body.createDiv({ cls: "sfc-muted", text: "还没有复习记录。" });
  }

  // -- card list manager -------------------------------------------------

  private renderLists(root: HTMLElement): void {
    if (this.session) {
      this.renderSession(root);
      return;
    }
    const detail = this.listDetailId
      ? this.plugin.store.cardLists.find((list) => list.id === this.listDetailId) ?? null
      : null;
    if (detail) {
      this.renderCardListDetail(root, detail);
      return;
    }
    this.renderSortBar(root);
    const day = dayOfInstant(Date.now());
    const lists = this.plugin.store.cardLists;
    const today = this.panel(root, "今日列表", [
      { label: "编辑", onClick: () => this.openTodayListEditor() },
      { label: "添加卡片", onClick: () => this.openAddToTodayPicker() },
    ]);
    const ids = this.todayQueueIds();
    const done = this.homeCache?.stats.reviewedToday ?? 0;
    today.createDiv({ cls: "sfc-muted sfc-small", text: ids.length + " 张待复习  今天已学 " + done + " 张" });
    const start = today.createEl("button", { cls: "sfc-btn sfc-primary", text: "开始复习" });
    start.onclick = () => this.startTodaySession();

    const custom = this.panel(root, "自建列表", [
      { label: "新建卡列表", onClick: () => void this.openNewCardList() },
    ]);
    const homeFilter = custom.createDiv({ cls: "sfc-filter-row" });
    const search = homeFilter.createEl("input", {
      cls: "sfc-input sfc-list-search",
      attr: { type: "search", placeholder: "搜索卡列表名称" },
    });
    search.value = this.listHomeQuery;
    search.oninput = () => {
      this.listHomeQuery = search.value;
      renderCards();
    };
    const sortSelect = homeFilter.createEl("select", { cls: "dropdown", attr: { "aria-label": "列表排序" } });
    const homeSorts: ["recent" | "name" | "count", string][] = [["recent", "最近使用"], ["name", "按名称"], ["count", "按卡片数"]];
    for (const [value, text] of homeSorts) {
      const option = sortSelect.createEl("option", { text, value });
      if (this.listHomeSort === value) option.selected = true;
    }
    sortSelect.onchange = () => {
      this.listHomeSort = sortSelect.value as "recent" | "name" | "count";
      renderCards();
    };
    const grid = custom.createDiv({ cls: "sfc-list-grid" });
    const renderCards = (): void => {
      grid.empty();
      const query = this.listHomeQuery.trim().toLowerCase();
      const rows = lists
        .filter((list) => !query || list.name.toLowerCase().includes(query))
        .sort((a, b) => {
          const pinned = Number(!!b.pinned) - Number(!!a.pinned);
          if (pinned) return pinned;
          if (this.listHomeSort === "name") return a.name.localeCompare(b.name);
          if (this.listHomeSort === "count") return b.cardIds.length - a.cardIds.length;
          return (b.updatedAt || "").localeCompare(a.updatedAt || "");
        });
      if (!rows.length) {
        grid.createDiv({ cls: "sfc-muted", text: query ? "没有匹配的卡列表。" : "还没有自建列表。新建一个后，按牌组、标签、状态挑卡。" });
        return;
      }
      for (const list of rows) this.renderListCard(grid, list, day);
    };
    renderCards();
    if (!lists.length) {
      custom.createDiv({
        cls: "sfc-muted sfc-small",
        text: "列表可以按任意组合挑选卡片，并单独复习；卡片状态、到期与顺序都在列表详情里。",
      });
    }
  }

  private renderListCard(parent: HTMLElement, list: CardList, day: string): void {
    const cards = this.listCards(list);
    const counts = statusCounts(cards, day);
    const due = cardListQueue(list, this.plugin.store.allCards, { day, now: Date.now() }).length;
    const card = parent.createDiv({ cls: "sfc-list-card" });
    card.onclick = () => this.openCardListDetail(list.id);
    const head = card.createDiv({ cls: "sfc-list-card-head" });
    const title = head.createDiv({ cls: "sfc-list-card-title", text: list.name });
    title.ondblclick = (event) => {
      event.stopPropagation();
      void (async () => {
        const name = await promptText(this.app, { title: "重命名卡列表", value: list.name, multiline: false });
        if (name === null || !name.trim()) return;
        this.plugin.store.updateCardList(list.id, { name }, day);
        this.plugin.store.flush();
        this.render();
      })();
    };
    const tools = head.createDiv({ cls: "sfc-list-card-tools" });
    const pin = tools.createEl("button", {
      cls: "sfc-btn sfc-small sfc-pin" + (list.pinned ? " is-active" : ""),
      text: list.pinned ? "已置顶" : "置顶",
      attr: { type: "button", "aria-label": list.pinned ? "取消置顶" : "置顶" },
    });
    pin.onclick = (event) => {
      event.stopPropagation();
      this.plugin.store.updateCardList(list.id, { pinned: !list.pinned }, day);
      this.plugin.store.flush();
      this.render();
    };
    const menu = tools.createEl("button", { cls: "sfc-btn sfc-small sfc-row-menu", text: "...", attr: { "aria-label": "更多操作" } });
    menu.onclick = (event) => {
      event.stopPropagation();
      this.openCardListMenu(menu, list);
    };

    const meta = card.createDiv({ cls: "sfc-muted sfc-small sfc-list-card-meta" });
    meta.createSpan({ text: cards.length + " 张 · " + due + " 张可复习" });
    if (list.practice) meta.createSpan({ cls: "sfc-chip", text: "练习模式" });
    if (list.scope === "due") meta.createSpan({ cls: "sfc-chip", text: "只取到期" });

    const bar = card.createDiv({ cls: "sfc-list-bar" });
    const segments: [CardStatusKey, string][] = [
      ["new", "is-new"], ["learning", "is-learning"], ["relearning", "is-learning"],
      ["review", "is-review"], ["suspended", "is-suspended"], ["orphaned", "is-orphaned"],
    ];
    for (const [key, tone] of segments) {
      if (!counts[key]) continue;
      const seg = bar.createDiv({ cls: "sfc-list-bar-seg " + tone });
      seg.style.width = (counts[key] / Math.max(1, cards.length)) * 100 + "%";
      seg.setAttribute("title", STATUS_LABEL[key] + " " + counts[key]);
    }
    if (!cards.length) bar.createDiv({ cls: "sfc-list-bar-seg is-empty" });

    const summary = card.createDiv({ cls: "sfc-muted sfc-small sfc-row-meta" });
    this.statusSummary(summary, counts);

    const actions = card.createDiv({ cls: "sfc-list-card-actions" });
    const play = actions.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: due ? "继续复习 " + due : "开始复习" });
    play.onclick = (event) => {
      event.stopPropagation();
      this.startCardListSession(list);
    };
    const add = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "添加卡片" });
    add.onclick = (event) => {
      event.stopPropagation();
      this.openAddToListPicker(list);
    };
    const view = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "查看" });
    view.onclick = (event) => {
      event.stopPropagation();
      this.openCardListDetail(list.id);
    };
  }

  private listCards(list: CardList): Card[] {
    return list.cardIds.map((id) => this.plugin.store.card(id)).filter((card): card is Card => !!card);
  }

  private statusSummary(parent: HTMLElement, counts: Record<CardStatusKey, number>): void {
    const order: CardStatusKey[] = ["new", "learning", "relearning", "review", "suspended", "orphaned"];
    for (const key of order) {
      if (!counts[key]) continue;
      const tone = key === "relearning" ? "learning" : key;
      parent.createSpan({ cls: "sfc-status-pill is-" + tone, text: STATUS_LABEL[key] + " " + counts[key] });
    }
  }

  private openCardListDetail(id: string): void {
    this.listDetailId = id;
    this.listFilter = "all";
    this.listQuery = "";
    this.listSort = "list";
    this.listSelected.clear();
    this.render();
  }

  private openAddToListPicker(list: CardList): void {
    new CardPickerModal(this.app, this.plugin, {
      title: "添加到「" + list.name + "」",
      exclude: new Set(list.cardIds),
      onPick: (ids) => {
        this.plugin.store.addCardsToCardList(list.id, ids, dayOfInstant(Date.now()));
        this.plugin.store.flush();
        this.render();
      },
    }).open();
  }

  private openCardPreview(card: Card): void {
    new CardPreviewModal(this.app, this.plugin, card.id, (id) => {
      this.listDetailId = null;
      this.studySingle(id);
    }).open();
  }

  private renderCardListDetail(root: HTMLElement, list: CardList): void {
    const day = dayOfInstant(Date.now());
    const cards = this.listCards(list);
    const counts = statusCounts(cards, day);
    const due = cardListQueue(list, this.plugin.store.allCards, { day, now: Date.now() }).length;
    const head = this.panel(root, list.name, [
      { label: "返回列表", onClick: () => { this.listDetailId = null; this.render(); } },
      { label: "开始复习", onClick: () => this.startCardListSession(list) },
      { label: "添加卡片", onClick: () => this.openAddToListPicker(list) },
      { label: "编辑", onClick: () => this.openCardListEditor(list.id) },
    ]);
    const toolbar = head.createDiv({ cls: "sfc-list-toolbar" });
    const meta = toolbar.createDiv({ cls: "sfc-muted sfc-small sfc-row-meta" });
    meta.createSpan({ text: cards.length + " 张 · " + due + " 张可复习" + (list.practice ? " · 练习模式" : "") });
    this.statusSummary(meta, counts);
    if (!cards.length) {
      toolbar.createDiv({ cls: "sfc-muted", text: "这个列表还是空的。用「添加卡片」按牌组、标签或状态挑一些进来。" });
      return;
    }

    const controls = toolbar.createDiv({ cls: "sfc-filter-row" });
    const filterButtons = new Map<CardStatusKey | "all", HTMLButtonElement>();
    const applyActive = (): void => {
      for (const [key, button] of filterButtons) button.toggleClass("is-active", this.listFilter === key);
    };
    let renderBody = (): void => {};
    const showAll: (CardStatusKey | "all")[] = ["all", ...STATUS_KEYS.filter((key) => counts[key] > 0)];
    for (const key of showAll) {
      const button = controls.createEl("button", {
        cls: "sfc-btn sfc-small" + (this.listFilter === key ? " is-active" : ""),
        text: key === "all" ? "全部 " + cards.length : STATUS_LABEL[key] + " " + counts[key],
      });
      filterButtons.set(key, button);
      button.onclick = () => {
        this.listFilter = key;
        applyActive();
        renderBody();
      };
    }
    const search = controls.createEl("input", {
      cls: "sfc-input sfc-filter-search",
      attr: { type: "text", placeholder: "搜索题目、答案、牌组或标签" },
    });
    search.value = this.listQuery;
    search.oninput = () => {
      this.listQuery = search.value;
      renderBody();
    };
    const sort = controls.createEl("select", { cls: "dropdown", attr: { "aria-label": "排序" } });
    const sortOptions: [CardSort, string][] = [
      ["list", "手动顺序"],
      ["due", "按到期"],
      ["deck", "按牌组"],
      ["title", "按题目"],
    ];
    for (const [value, text] of sortOptions) {
      const option = sort.createEl("option", { text, value });
      if (this.listSort === value) option.selected = true;
    }
    sort.onchange = () => {
      this.listSort = sort.value as CardSort;
      renderBody();
    };

    const draggable = (): boolean => this.listSort === "list" && !this.listQuery && this.listFilter === "all";
    if (this.listUndo && this.listUndo.listId === list.id) {
      const undo = toolbar.createEl("button", { cls: "sfc-btn sfc-small", text: "撤销排序" });
      undo.onclick = () => {
        const snapshot = this.listUndo;
        if (!snapshot) return;
        this.plugin.store.updateCardList(list.id, { cardIds: snapshot.ids }, day);
        this.plugin.store.flush();
        this.listUndo = null;
        this.render();
      };
    }
    const hint = toolbar.createDiv({ cls: "sfc-muted sfc-small sfc-drag-hint" });
    const bulk = toolbar.createDiv({ cls: "sfc-bulkbar" });

    const currentIds = (): string[] => {
      const fresh = this.plugin.store.cardLists.find((entry) => entry.id === list.id);
      return fresh ? [...fresh.cardIds] : [...list.cardIds];
    };
    const commitOrder = (next: string[]): void => {
      const fresh = this.plugin.store.cardLists.find((entry) => entry.id === list.id);
      if (!fresh) return;
      this.listUndo = { listId: list.id, ids: [...fresh.cardIds] };
      if (fresh.order !== "manual") {
        this.plugin.store.updateCardList(list.id, { order: "manual" }, day);
        this.plugin.notify("已切换为手动顺序，复习将按你拖的顺序进行。", 4000);
      }
      this.plugin.store.updateCardList(list.id, { cardIds: next }, day);
      this.plugin.store.flush();
      const top = window.scrollY;
      this.render();
      window.scrollTo(0, top);
    };
    const visibleIds = (): string[] => {
      const fresh = this.listCards(list);
      return sortCards(filterCards(fresh, { status: this.listFilter, query: this.listQuery }, day), this.listSort, day).map((card) => card.id);
    };

    const updateBulk = (): void => {
      bulk.empty();
      bulk.toggleClass("is-empty", this.listSelected.size === 0);
      if (!this.listSelected.size) return;
      bulk.createSpan({ cls: "sfc-bulk-count", text: "已选 " + this.listSelected.size + " 张" });
      const remove = bulk.createEl("button", { cls: "sfc-btn sfc-small sfc-warn", text: "移出所选" });
      remove.onclick = () => {
        this.plugin.store.removeCardsFromCardList(list.id, [...this.listSelected], day);
        this.plugin.store.flush();
        this.listSelected.clear();
        this.render();
      };
      const top = bulk.createEl("button", { cls: "sfc-btn sfc-small", text: "置顶" });
      top.onclick = () => this.moveSelected(list, "top");
      const bottom = bulk.createEl("button", { cls: "sfc-btn sfc-small", text: "移到底部" });
      bottom.onclick = () => this.moveSelected(list, "bottom");
      const clear = bulk.createEl("button", { cls: "sfc-btn sfc-small", text: "清空选择" });
      clear.onclick = () => {
        this.listSelected.clear();
        this.render();
      };
    };

    const selectAll = controls.createEl("button", { cls: "sfc-btn sfc-small", text: "全选筛选结果" });
    selectAll.onclick = () => {
      for (const id of visibleIds()) this.listSelected.add(id);
      updateBulk();
      renderBody();
    };

    const body = root.createDiv({ cls: "sfc-list" });
    renderBody = (): void => {
      body.empty();
      const visible = sortCards(
        filterCards(this.listCards(list), { status: this.listFilter, query: this.listQuery }, day),
        this.listSort,
        day,
      );
      hint.setText(
        draggable()
          ? "拖动左侧把手排序；Alt+↑/↓ 可移动当前行。拖过之后会切换为手动顺序。"
          : "当前有筛选或非手动排序，把手已隐藏；切回「手动顺序」并清空筛选即可拖拽。",
      );
      if (!visible.length) {
        body.createDiv({ cls: "sfc-muted", text: "这个筛选下没有卡片。" });
        updateBulk();
        return;
      }
      visible.forEach((card, index) => {
        const status = cardStatus(card, day);
        const row = body.createDiv({
          cls: "sfc-row sfc-row-clickable",
          attr: { "data-sort-id": card.id },
        });
        if (draggable()) {
          const handle = row.createEl("button", { cls: "sfc-drag-handle", attr: { type: "button", "aria-label": "拖动排序" } });
          setIcon(handle, "grip-vertical");
        }
        row.createSpan({ cls: "sfc-order", text: String(index + 1) });
        const check = row.createEl("input", { cls: "sfc-row-check", attr: { type: "checkbox", "aria-label": "选中这张卡" } });
        check.checked = this.listSelected.has(card.id);
        check.onclick = (event) => event.stopPropagation();
        check.onchange = () => {
          if (check.checked) this.listSelected.add(card.id);
          else this.listSelected.delete(card.id);
          updateBulk();
        };
        const main = row.createDiv({ cls: "sfc-row-main" });
        const line = main.createDiv({ cls: "sfc-row-line" });
        line.createSpan({ cls: "sfc-status-pill is-" + status.tone, text: status.label });
        line.createSpan({ cls: "sfc-chip", text: KIND_LABEL[card.questionKind ?? card.content?.kind ?? "recall"] });
        line.createSpan({ cls: "sfc-row-title", text: card.preview || card.content?.promptInline || card.id });
        const cardMeta = main.createDiv({ cls: "sfc-muted sfc-small sfc-row-meta" });
        cardMeta.createSpan({ text: card.deck });
        for (const tag of (card.tags ?? []).slice(0, 3)) cardMeta.createSpan({ cls: "sfc-tag", text: "#" + tag });
        cardMeta.createSpan({ text: status.due });
        const actions = row.createDiv({ cls: "sfc-row-actions" });
        const remove = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "移出" });
        remove.onclick = (event) => {
          event.stopPropagation();
          this.plugin.store.removeCardsFromCardList(list.id, [card.id], day);
          this.plugin.store.flush();
          this.listSelected.delete(card.id);
          this.render();
        };
        row.onclick = () => this.openCardPreview(card);
      });
      updateBulk();
    };

    makeSortable(body, {
      rowSelector: ".sfc-row[data-sort-id]",
      handleSelector: ".sfc-drag-handle",
      enabled: draggable,
      onReorder: (id, to) => {
        const order = currentIds();
        const from = order.indexOf(id);
        if (from < 0) return;
        const next = [...order];
        const [moved] = next.splice(from, 1);
        if (moved === undefined) return;
        next.splice(Math.max(0, Math.min(next.length, to)), 0, moved);
        commitOrder(next);
      },
    });

    renderBody();
    hint.setText(
      draggable()
        ? "拖动左侧把手排序；Alt+↑/↓ 可移动当前行。拖过之后会切换为手动顺序。"
        : "当前有筛选或非手动排序，把手已隐藏；切回「手动顺序」并清空筛选即可拖拽。",
    );
    head.createDiv({
      cls: "sfc-muted sfc-small",
      text: "点击卡片看题目与答案；「移出」只影响这个列表。勾选后可批量移出、置顶或移到底部。",
    });
  }

  private moveSelected(list: CardList, where: "top" | "bottom"): void {
    const fresh = this.plugin.store.cardLists.find((entry) => entry.id === list.id);
    if (!fresh) return;
    const ids = [...fresh.cardIds];
    const selected = ids.filter((id) => this.listSelected.has(id));
    if (!selected.length) return;
    const rest = ids.filter((id) => !this.listSelected.has(id));
    const next = where === "top" ? [...selected, ...rest] : [...rest, ...selected];
    this.plugin.store.updateCardList(list.id, { order: "manual", cardIds: next }, dayOfInstant(Date.now()));
    this.plugin.store.flush();
    this.listSelected.clear();
    this.render();
  }

  private openCardListMenu(anchor: HTMLElement, list: CardList): void {
    const entries: { label: string; onClick: () => void }[] = [
      { label: "查看卡片", onClick: () => this.openCardListDetail(list.id) },
      { label: "开始复习", onClick: () => this.startCardListSession(list) },
      { label: "编辑", onClick: () => this.openCardListEditor(list.id) },
      {
        label: list.pinned ? "取消置顶" : "置顶",
        onClick: () => {
          this.plugin.store.updateCardList(list.id, { pinned: !list.pinned }, dayOfInstant(Date.now()));
          this.plugin.store.flush();
          this.render();
        },
      },
      {
        label: "复制卡列表",
        onClick: () => {
          const day = dayOfInstant(Date.now());
          const copy = this.plugin.store.createCardList(list.name + " 副本", day);
          if (list.cardIds.length) this.plugin.store.addCardsToCardList(copy.id, list.cardIds, day);
          this.plugin.store.updateCardList(copy.id, { order: "manual", scope: list.scope, practice: list.practice }, day);
          this.plugin.store.flush();
          this.render();
        },
      },
      {
        label: "清理失效卡",
        onClick: () => {
          const fresh = this.plugin.store.cardLists.find((entry) => entry.id === list.id);
          if (!fresh) return;
          const known = new Set(this.plugin.store.allCards.map((card) => card.id));
          const result = pruneList(fresh, known);
          if (!result.removed.length) {
            this.plugin.notify("这个列表没有失效卡。");
            return;
          }
          this.plugin.store.updateCardList(list.id, { cardIds: result.list.cardIds }, dayOfInstant(Date.now()));
          this.plugin.store.flush();
          this.plugin.notify("已清理 " + result.removed.length + " 张失效卡。", 4000);
          this.render();
        },
      },
      {
        label: list.practice ? "关闭练习模式" : "开启练习模式",
        onClick: () => {
          this.plugin.store.updateCardList(list.id, { practice: !list.practice }, dayOfInstant(Date.now()));
          this.plugin.store.flush();
          this.render();
        },
      },
      {
        label: "删除卡列表",
        onClick: () => {
          void (async () => {
            if (
              !(await confirmAction(this.app, {
                title: "删除卡列表「" + list.name + "」？",
                message: "卡片本身不会被删除。",
                cta: "删除",
                warning: true,
              }))
            ) {
              return;
            }
            this.plugin.store.deleteCardList(list.id);
            this.plugin.store.flush();
            this.render();
          })();
        },
      },
    ];

    const menu = new Menu();
    for (const entry of entries) menu.addItem((item) => item.setTitle(entry.label).onClick(entry.onClick));
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 2 });
  }

  private async openNewCardList(): Promise<void> {
    const name = await promptText(this.app, { title: "卡列表名称", value: "新卡列表", multiline: false });
    if (name === null) return;
    const list = this.plugin.store.createCardList(name, dayOfInstant(Date.now()));
    this.plugin.store.flush();
    this.openCardListEditor(list.id);
  }

  private openCardListEditor(id: string): void {
    new CardListEditorModal(this.app, this.plugin, id, () => this.render()).open();
  }

  private openTodayListEditor(): void {
    new TodayListEditorModal(this.app, this.plugin, this.duePlan().order, () => this.render()).open();
  }

  private openAddToTodayPicker(): void {
    new CardPickerModal(this.app, this.plugin, {
      title: "添加到今日列表",
      onPick: (ids) => {
        const day = dayOfInstant(Date.now());
        let edits = normalizeEdits(this.plugin.store.queueEdits, day);
        for (const id of ids) edits = addToToday(edits, id);
        this.plugin.store.setQueueEdits(edits);
        this.plugin.store.flush();
        this.plugin.notify(`已加入 ${ids.length} 张卡片。`, 4000);
        this.render();
      },
    }).open();
  }

  // -- library selection -------------------------------------------------

  private toggleSelecting(): void {
    this.selecting = !this.selecting;
    this.selected.clear();
    this.render();
  }

  private toggleSelected(id: string, event: MouseEvent | KeyboardEvent): void {
    if (event.shiftKey && this.selectionAnchor) {
      const ids = this.filteredCards().map((card) => card.id);
      const from = ids.indexOf(this.selectionAnchor);
      const to = ids.indexOf(id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from <= to ? [from, to] : [to, from];
        for (const candidate of ids.slice(start, end + 1)) this.selected.add(candidate);
      }
    } else if (this.selected.has(id)) {
      this.selected.delete(id);
    } else {
      this.selected.add(id);
    }
    this.selectionAnchor = id;
    this.selectionCountEl?.setText(`已选 ${this.selected.size} 张`);
    this.renderLibraryRows();
  }

  private selectAllFiltered(): void {
    for (const card of this.filteredCards()) this.selected.add(card.id);
    this.selectionCountEl?.setText(`已选 ${this.selected.size} 张`);
    this.renderLibraryRows();
  }

  private startSelectedSession(): void {
    const ids = [...this.selected];
    if (!ids.length) return;
    this.exitSession();
    this.session = startSession({ kind: "list", label: "临时复习", order: ids });
    this.planned = ids.length;
    this.answered = 0;
    this.tab = "lists";
    void this.advance();
  }

  private async addSelectedToNewList(): Promise<void> {
    const ids = [...this.selected];
    if (!ids.length) return;
    const name = await promptText(this.app, { title: "卡列表名称", value: "新卡列表", multiline: false });
    if (name === null) return;
    const list = this.plugin.store.createCardList(name, dayOfInstant(Date.now()));
    this.plugin.store.addCardsToCardList(list.id, ids, dayOfInstant(Date.now()));
    this.plugin.store.flush();
    this.selected.clear();
    this.selecting = false;
    this.plugin.notify(`已新建卡列表并加入 ${ids.length} 张卡片。`, 5000);
    this.render();
  }

  private addSelectedToList(): void {
    const ids = [...this.selected];
    if (!ids.length) return;
    new ListChooserModal(this.app, this.plugin.store.cardLists, (listId) => {
      if (listId === null) {
        void this.addSelectedToNewList();
        return;
      }
      this.plugin.store.addCardsToCardList(listId, ids, dayOfInstant(Date.now()));
      this.plugin.store.flush();
      this.selected.clear();
      this.selecting = false;
      this.plugin.notify(`已加入 ${ids.length} 张卡片。`, 4000);
      this.render();
    }).open();
  }

  private batchSuspend(suspended: boolean): void {
    for (const id of this.selected) this.plugin.store.setSuspended(id, suspended);
    this.plugin.store.flush();
    this.selected.clear();
    this.selecting = false;
    this.render();
  }

  private async batchDelete(): Promise<void> {
    const count = this.selected.size;
    if (!count) return;
    const confirmed = await confirmAction(this.app, {
      title: `删除选中的 ${count} 张卡片？`,
      message: "复习历史会保留；卡列表会在下次读取时自动清理。",
      cta: "删除",
      warning: true,
    });
    if (!confirmed) return;
    for (const id of [...this.selected]) this.plugin.store.removeCard(id);
    this.plugin.store.flush();
    this.selected.clear();
    this.selecting = false;
    this.render();
  }
  private renderLibraryRows(): void {
    const holder = this.libraryList;
    if (!holder) return;
    holder.empty();
    const cards = this.filteredCards();
    const all = this.plugin.store.allCards;
    if (this.libraryCount) {
      const decks = new Set(all.map((card) => normalizeDeckPath(card.deck))).size;
      this.libraryCount.setText(
        `${all.length} 张卡片 · ${decks} 个牌组 · 当前显示 ${cards.length} 张`,
      );
    }
    if (!cards.length) {
      const empty = holder.createDiv({ cls: "sfc-empty" });
      empty.createEl("h4", { text: all.length ? "没有符合条件的卡片" : "卡片库还是空的" });
      empty.createDiv({
        cls: "sfc-muted",
        text: all.length
          ? "换一个筛选条件试试，或点「全部展开」把树打开。"
          : "到「制卡」页把一段笔记做成卡片，或选中一段文字后运行「从选中内容制作卡片」。",
      });
      if (!all.length) {
        const row = empty.createDiv({ cls: "sfc-actions" });
        const go = row.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "去制卡" });
        go.onclick = () => this.openStudio();
      }
      return;
    }

    // A search that found something in three decks is worse than useless if the
    // results are folded away, so a filter opens everything it matched. The
    // expansion state is left alone, so clearing the search restores the tree the
    // user had built up.
    const filtering = this.query.trim().length > 0 || this.libraryState !== "all";
    const tree = buildDeckTree(cards, { order: this.plugin.store.settings.treeDeckOrder });

    if (!this.treeInitialised || filtering) {
      for (const node of tree) this.expandedDecks.add(node.path);
      walkDeckTree(tree, (node) => this.expandedDecks.add(node.path));
      if (!filtering) this.treeInitialised = true;
    }

    const deckCount = new Set(cards.map((card) => normalizeDeckPath(card.deck))).size;
    const head = holder.createDiv({ cls: "sfc-tree-tools" });
    head.createSpan({ cls: "sfc-muted sfc-small", text: `${deckCount} 个牌组` });
    // Offered only when the current view actually has new cards to arrange: a
    // button that opens an empty editor is worse than no button.
    const arrangeable = cards.filter((card) => card.state === "new");
    if (arrangeable.length) {
      const arrange = head.createEl("button", { cls: "sfc-btn sfc-small", text: "手动排序" });
      arrange.onclick = () => this.openReorder(deckCount === 1 ? arrangeable[0].deck : "");
    }
    const expandAll = head.createEl("button", { cls: "sfc-btn sfc-small", text: "全部展开" });
    expandAll.onclick = () => {
      for (const node of tree) walkDeckTree([node], (child) => this.expandedDecks.add(child.path));
      this.renderLibraryRows();
    };
    const collapseAll = head.createEl("button", { cls: "sfc-btn sfc-small", text: "全部折叠" });
    collapseAll.onclick = () => {
      this.expandedDecks.clear();
      this.treeInitialised = true;
      this.renderLibraryRows();
    };
    // Only where the plugin's own media can exist: with the old "attachment
    // folder" placement there is no folder of ours to scan, and a button that
    // always reports "0 files" teaches people the feature is broken.
    if (this.plugin.store.settings.mediaPlacement === "folder") {
      const clean = head.createEl("button", { cls: "sfc-btn sfc-small", text: "清理未引用的媒体" });
      clean.onclick = () => void this.cleanMedia();
    } else if (this.app.vault.getFiles().some((file) => file.path.startsWith(`${MEDIA_ROOT}/`))) {
      // The other direction of the same switch: media already filed in our folder
      // is invisible to the cleanup while the setting says "attachment folder",
      // and it stays invisible forever unless there is a way back. Offered only
      // when there is actually something to move, because a button that does
      // nothing is worse than none.
      const adopt = head.createEl("button", { cls: "sfc-btn sfc-small", text: "把已归档的媒体移入附件目录" });
      adopt.onclick = () => void this.moveMediaOut();
    }

    const byId = new Map(cards.map((card) => [card.id, card]));
    // Rows fade in behind each other rather than all at once, which is what makes
    // a long list feel like it is arriving instead of flashing. The delay lives in
    // the stylesheet (`.sfc-stagger`) rather than on each row: assigning
    // `style.animationDelay` per row meant one inline style per row per render, and
    // it bypassed the reduced-motion query entirely, so a user who had asked for no
    // animation still paid for a staggered queue.
    const draw = (nodes: DeckNode[], depth: number): void => {
      for (const node of nodes) {
        this.renderDeckRow(holder, node, depth);
        if (!this.expandedDecks.has(node.path)) continue;
        // Cards first, then subdecks: expanding a deck should show what is *in*
        // it before offering more levels to open, and the card rows are the ones
        // that carry the actions.
        for (const entry of node.cards) {
          const card = byId.get(entry.id);
          if (card) this.renderLibraryRow(holder, card, depth + 1);
        }
        draw(node.children, depth + 1);
      }
    };
    draw(tree, 0);
  }

  /** One deck row: a twisty, the name, its count, and the drop target. */
  private renderDeckRow(holder: HTMLElement, node: DeckNode, depth: number): HTMLElement {
    const row = holder.createDiv({
      cls: "sfc-tree-row sfc-deck-row",
      attr: { "data-deck-path": node.path },
    });
    row.style.setProperty("--sfc-depth", String(Math.min(depth, 6)));
    const open = this.expandedDecks.has(node.path);

    const main = row.createDiv({ cls: "sfc-row-main" });

    if (node.children.length) {
      const twisty = main.createEl("button", {
        cls: "sfc-tree-toggle",
        text: open ? "▾" : "▸",
        attr: { type: "button", "aria-label": open ? "折叠" : "展开" },
      });
      twisty.onclick = (event) => {
        event.stopPropagation();
        this.toggleDeck(node.path);
      };
    } else {
      // A spacer rather than nothing, so names at the same depth line up whether
      // or not they have children.
      main.createSpan({ cls: "sfc-tree-toggle sfc-tree-spacer" });
    }

    const label = main.createSpan({ cls: "sfc-tree-label", text: node.name });
    label.onclick = () => this.toggleDeck(node.path);
    main.createSpan({ cls: "sfc-tree-count", text: String(node.total) });

    // Drag a deck onto another deck to nest it. Native HTML5 drag events rather
    // than a library: this is one gesture, and a dependency for it would be a
    // dependency to audit forever.
    row.draggable = true;
    row.ondragstart = (event) => {
      event.dataTransfer?.setData("text/plain", JSON.stringify({ kind: "deck", path: node.path }));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    };
    this.makeDropTarget(row, node.path);

    const actions = row.createDiv({ cls: "sfc-row-actions" });
    this.addRowMenu(actions, { kind: "library-deck", id: node.path });
    const move = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "移动到…" });
    move.onclick = (event) => {
      event.stopPropagation();
      this.openDeckPicker(node.path);
    };
    return row;
  }

  private toggleDeck(path: string): void {
    if (this.expandedDecks.has(path)) this.expandedDecks.delete(path);
    else this.expandedDecks.add(path);
    this.renderLibraryRows();
  }

  /**
   * Wire a row as a drop target for cards and decks.
   *
   * `dragover` only calls `preventDefault` for a move that would be accepted, so
   * the browser shows its own "no entry" cursor for the rest. Accepting every
   * drop and then reporting a failure in a toast is worse: the cursor promised
   * something the drop does not deliver.
   */
  private makeDropTarget(row: HTMLElement, deckPath: string): void {
    row.ondragover = (event) => {
      const payload = this.dragPayload(event);
      if (!payload || !this.canDrop(payload, deckPath)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      row.addClass("sfc-drop-target");
    };
    row.ondragleave = () => row.removeClass("sfc-drop-target");
    row.ondrop = (event) => {
      row.removeClass("sfc-drop-target");
      const payload = this.dragPayload(event);
      if (!payload) return;
      event.preventDefault();
      this.applyDrop(payload, deckPath);
    };
  }

  /** What is being dragged, if it is one of ours. */
  private dragPayload(event: DragEvent): { kind: "card" | "deck"; id?: string; path?: string } | null {
    // During `dragover` the data is not readable in every browser; the type list
    // is, and that is enough to know the drag started in this tree.
    const text = event.dataTransfer?.getData("text/plain") ?? "";
    if (text) {
      try {
        const parsed = JSON.parse(text) as { kind?: string; id?: string; path?: string };
        if (parsed.kind === "card" && parsed.id) return { kind: "card", id: parsed.id };
        if (parsed.kind === "deck" && parsed.path) return { kind: "deck", path: parsed.path };
      } catch {
        return null;
      }
      return null;
    }
    // Fall back to the element that started the drag, which is all that is
    // available while hovering.
    return this.dragging ?? null;
  }

  private canDrop(payload: { kind: "card" | "deck"; id?: string; path?: string }, deckPath: string): boolean {
    if (payload.kind === "card") {
      const card = payload.id ? this.plugin.store.card(payload.id) : null;
      return Boolean(card && card.deck !== deckPath);
    }
    const from = payload.path ?? "";
    if (!from || from === deckPath) return false;
    return moveDeck(from, deckPath).ok;
  }

  private applyDrop(
    payload: { kind: "card" | "deck"; id?: string; path?: string },
    deckPath: string,
  ): void {
    const today = dayOfInstant(Date.now());
    if (payload.kind === "card") {
      const card = payload.id ? this.plugin.store.card(payload.id) : null;
      if (!card) return;
      if (card.deck === deckPath) {
        this.plugin.notify("它已经在这个牌组里了。");
        return;
      }
      this.plugin.store.moveCard(card.id, deckPath, today);
      this.plugin.notify(`已移到「${deckPath}」。`, 4000);
      this.renderLibraryRows();
      return;
    }

    const from = payload.path ?? "";
    const plan = deckMovePlan(from, deckPath);
    if (!plan.ok) {
      // A refusal the cursor already predicted, but said out loud anyway: the
      // cursor is the only other signal and it disappears with the drag.
      this.plugin.notify(moveRefusalMessage(plan.reason), 8000);
      return;
    }
    const moved = this.plugin.store.moveDeckCards(plan.from, plan.to, today);
    this.expandedDecks.add(plan.to);
    this.plugin.notify(`已把牌组移到「${plan.to}」（${moved} 张卡片）。`, 6000);
    this.renderLibraryRows();
  }

  /** A deck picker, so moving does not require a mouse drag. */
  private openDeckPicker(fromPath: string): void {
    const cards = this.plugin.store.allCards;
    const tree = buildDeckTree(cards, { order: this.plugin.store.settings.treeDeckOrder });
    const choices: { value: string; label: string }[] = [{ value: "", label: "顶层（移出所有牌组）" }];
    for (const path of deckPaths(tree)) {
      const plan = deckMovePlan(fromPath, path);
      choices.push({
        value: path,
        label: path === fromPath ? `${path}（当前位置）` : plan.ok ? path : `${path}（不可移入）`,
      });
    }
    new DeckPickerModal(this.app, `把「${fromPath}」移动到…`, choices, fromPath, (value) => {
      this.applyDrop({ kind: "deck", path: fromPath }, value || "");
    }).open();
  }

  /**
   * Open the manual-order editor.
   *
   * Scoped to one deck, because positions only mean anything inside a deck: the
   * queue serves each deck's new cards up to its own limit, so interleaving two
   * decks on one number line would produce an order nobody could predict. The
   * caller passes the deck when the view is already narrowed to exactly one, and
   * otherwise the editor offers a picker.
   */
  private openReorder(deck: string): void {
    const all = this.plugin.store.allCards;
    const paths = [...new Set(all.map((card) => normalizeDeckPath(card.deck)))].sort((a, b) =>
      a.localeCompare(b),
    );
    if (!paths.length) {
      this.plugin.notify("还没有任何卡片。");
      return;
    }
    const wanted = normalizeDeckPath(deck || paths[0]);
    const target = paths.includes(wanted) ? wanted : paths[0];
    new ReorderModal(this.app, {
      deck: target,
      decks: paths,
      allCards: all,
      onSave: (entries) => {
        // Written as explicit numbers rather than a 1..n renumbering, so the step
        // the user chose is what lands in the data: the gaps are the whole point
        // of the step. One call per entry, because each carries its own position
        // -- `repositionCards` exists for the other direction, spreading a list
        // out on one step.
        const now = dayOfInstant(Date.now());
        let changed = 0;
        for (const entry of entries) {
          changed += this.plugin.store.repositionCards([entry.id], entry.position, 1, now);
        }
        this.plugin.store.flush();
        this.plugin.notify(`已保存「${target}」的顺序（${changed} 张有变化）。`, 6000);
        this.renderLibraryRows();
      },
    }).open();
  }

  /**
   * Move everything the plugin filed back out to the vault's attachment folder.
   *
   * Only reached from the "放 Obsidian 的附件目录" placement, and it exists because
   * the cleanup entry disappears in that mode: without a way back, the files this
   * plugin filed would become permanently invisible to the one tool that can tidy
   * them, which is a worse trap than the pile the filing replaced.
   *
   * The links are rewritten first and the files moved second, so an interrupted
   * run leaves links pointing at files that still exist. The old folder is
   * removed only if it ends up empty -- a folder that also holds something the
   * user put there stays.
   */
  private async moveMediaOut(): Promise<void> {
    const files = this.app.vault.getFiles().filter((file) => file.path.startsWith(`${MEDIA_ROOT}/`));
    if (!files.length) {
      this.plugin.notify(`${MEDIA_ROOT} 里已经没有文件了。`, 6000);
      return;
    }
    const confirmed = await confirmAction(this.app, {
      title: `把 ${MEDIA_ROOT} 里的 ${files.length} 个媒体文件移到 Obsidian 的附件目录？`,
      message:
        "会同时改写笔记与卡片里指向它们的链接，所以链接不会断。\n" +
        "移动后本插件的「清理未引用的媒体」不再管理它们（那个目录不是插件的）。\n" +
        "不做自动重命名，因此可能与附件目录里已有的文件重名，此时会跳过那个文件并告诉你。",
      cta: "移动",
    });
    if (!confirmed) {
      this.plugin.notify("已取消，没有移动任何文件。", 6000);
      return;
    }

    // 1. Ask Obsidian where each file would go, then rewrite every link.
    const plan: { file: TFile; target: string }[] = [];
    const skipped: string[] = [];
    for (const file of files) {
      const suggested = normalizePath(
        await this.app.fileManager.getAvailablePathForAttachment(file.name, file.path),
      );
      if (suggested === file.path) {
        skipped.push(file.name);
        continue;
      }
      plan.push({ file, target: suggested });
    }

    const rewrites = new Map<string, string>();
    for (const { file, target } of plan) rewrites.set(file.path, target);
    let touched = 0;
    for (const note of this.app.vault.getMarkdownFiles()) {
      const text = await this.app.vault.cachedRead(note);
      let next = text;
      for (const [from, to] of rewrites) next = next.split(from).join(to);
      if (next !== text) {
        await this.app.vault.modify(note, next);
        touched += 1;
      }
    }

    // 2. Move the files themselves.
    let moved = 0;
    for (const { file, target } of plan) {
      try {
        await this.app.fileManager.renameFile(file, target);
        moved += 1;
      } catch (error) {
        skipped.push(`${file.name}（${describe(error)}）`);
      }
    }

    // 3. Take the empty folders with them; anything else in there stays.
    let removed = 0;
    const folders = this.app.vault
      .getAllLoadedFiles()
      .filter((entry): entry is TFolder => entry instanceof TFolder && entry.path.startsWith(MEDIA_ROOT))
      .sort((a, b) => b.path.length - a.path.length);
    for (const folder of folders) {
      if (folder.children.length) continue;
      await this.app.fileManager.trashFile(folder);
      removed += 1;
    }

    const tail = skipped.length ? `，跳过 ${skipped.length} 个（${skipped.slice(0, 3).join("、")}）` : "";
    this.plugin.notify(
      `已移动 ${moved} 个媒体文件，改写 ${touched} 篇笔记里的链接，清理 ${removed} 个空目录${tail}。`,
      12000,
    );
  }

  /**
   * Report the saved media nothing points at, and delete it only if asked.
   *
   * The scan is deliberately vault-wide rather than card-index-wide: the same
   * picture can be quoted in the note it came from, or in a card built from a
   * different passage, and neither shows up in "the card that inserted it". A
   * file listed here has no mention anywhere in the vault -- which is still a
   * question for the user, not a verdict, so nothing is deleted until they say so.
   */
  private async cleanMedia(): Promise<void> {
    const prefix = `${MEDIA_ROOT}/`;
    const files: MediaFile[] = this.app.vault
      .getFiles()
      .filter((file) => file.path.startsWith(prefix))
      .map((file) => ({ path: file.path, name: file.name, size: file.stat.size }));
    if (!files.length) {
      this.plugin.notify(`${MEDIA_ROOT} 里还没有文件。`, 6000);
      return;
    }

    const parts: string[] = [];
    for (const note of this.app.vault.getMarkdownFiles()) {
      // Code is stripped before scanning: the exported card index is a fenced
      // JSON block naming every embed the user ever made, so counting it would
      // make every file look used and the report would always say "0 orphans".
      parts.push(referencedText(await this.app.vault.cachedRead(note)));
    }
    for (const card of this.plugin.store.allCards) {
      parts.push(
        referencedText(
          [
            card.content?.promptInline ?? "",
            card.content?.answer ?? "",
            card.content?.body ?? "",
            card.content?.explanation ?? "",
            card.preview ?? "",
          ].join("\n"),
        ),
      );
    }
    const orphans = findOrphanMedia(files, parts.join("\n"));
    if (!orphans.length) {
      this.plugin.notify(`${files.length} 个媒体文件都还在被引用，没有可清理的。`, 8000);
      return;
    }

    const bytes = orphans.reduce((sum, file) => sum + file.size, 0);
    const list = orphans
      .slice(0, 12)
      .map((file) => `· ${file.path}`)
      .join("\n");
    const more = orphans.length > 12 ? `\n… 另有 ${orphans.length - 12} 个` : "";
    const confirmed = await confirmAction(this.app, {
      title: `删除 ${orphans.length} 个找不到引用的媒体文件？`,
      message:
        `共 ${formatBytes(bytes)}：\n\n${list}${more}\n\n` +
        "只在**当前库**里找不到引用，且删除后无法从 Obsidian 里恢复。\n" +
        "（如果你导出过卡片索引，那份旧副本里的引用不算数。）\n" +
        "只删文件，不动卡片，也不动笔记。",
      cta: "删除",
      warning: true,
    });
    if (!confirmed) {
      this.plugin.notify("已取消，没有删除任何文件。", 6000);
      return;
    }

    let removed = 0;
    for (const file of orphans) {
      const target = this.app.vault.getAbstractFileByPath(file.path);
      if (target instanceof TFile) {
        await this.app.fileManager.trashFile(target);
        removed += 1;
      }
    }
    this.plugin.notify(`已删除 ${removed} 个未引用的媒体文件（${formatBytes(bytes)}）。`, 8000);
  }

  private renderLibraryRow(holder: HTMLElement, card: Card, depth = 0): HTMLElement {
    const row = holder.createDiv({
      cls: "sfc-row sfc-tree-row sfc-card-row",
      attr: { "data-card-id": card.id },
    });
    row.style.setProperty("--sfc-depth", String(Math.min(depth, 6)));
    row.draggable = true;
    row.ondragstart = (event) => {
      this.dragging = { kind: "card", id: card.id };
      event.dataTransfer?.setData("text/plain", JSON.stringify({ kind: "card", id: card.id }));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    };
    row.ondragend = () => {
      this.dragging = null;
    };
    const main = row.createDiv({ cls: "sfc-row-main sfc-clickable" });
    if (this.selecting) {
      const check = main.createEl("input", { attr: { type: "checkbox", "aria-label": "选择这张卡片" } });
      check.checked = this.selected.has(card.id);
      check.onclick = (event) => {
        event.stopPropagation();
        this.toggleSelected(card.id, event as MouseEvent);
      };
    }
    main.createSpan({ cls: "sfc-chip", text: KIND_LABEL[kindOf(card)] });
    main.createSpan({ cls: "sfc-row-title", text: card.preview || "（没有题干预览）" });
    // Three states, not two. "新卡" and "复习中" are the scheduler's vocabulary;
    // "已学" is the one a person asks about -- "have I ever studied this?" -- and
    // it is not the same question. A card in learning has been studied; a card in
    // review with zero reps (a migrated one) has not.
    const studied = studiedLabel(card.reps);
    if (studied) main.createSpan({ cls: "sfc-chip sfc-studied", text: studied });
    main.createSpan({ cls: `sfc-badge sfc-${card.state}`, text: STATE_LABEL[card.state] });
    if (card.suspended) main.createSpan({ cls: "sfc-badge sfc-warn", text: "已暂停" });
    if (card.orphaned || card.linkState === "missing") {
      main.createSpan({ cls: "sfc-badge sfc-warn", text: "来源已失效" });
    }
    if (card.tags?.length) {
      main.createSpan({ cls: "sfc-tag", text: card.tags.map((tag) => `#${tag}`).join(" ") });
    }
    // The whole row starts the card, because that is what a click on a card in a
    // list means everywhere else. The buttons below are for the other things;
    // making the user find the one right button for the common action is the
    // friction this removes.
    row.classList.toggle("sfc-selected", this.selected.has(card.id));
    main.onclick = (event) => {
      if (this.selecting) this.toggleSelected(card.id, event);
      else this.studySingle(card.id);
    };
    main.setAttribute("role", "button");
    main.setAttribute("tabindex", "0");
    main.setAttribute("aria-label", this.selecting ? `选择：${card.preview || card.id}` : `学习：${card.preview || card.id}`);
    main.onkeydown = (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (this.selecting) this.toggleSelected(card.id, event);
      else this.studySingle(card.id);
    };

    const actions = row.createDiv({ cls: "sfc-row-actions" });
    this.addRowMenu(actions, { kind: "library-card", id: card.id });
    // Kept even though the row itself is clickable: a labelled button is what
    // makes the click discoverable, and it is the only way in from the keyboard
    // for someone who tabs rather than clicks the row.
    const study = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "学习" });
    study.onclick = () => this.studySingle(card.id);
    const edit = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "编辑" });
    edit.onclick = () => this.openCardForEdit(card.id);
    if (card.file) {
      const source = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "来源" });
      source.onclick = () => void this.plugin.openSource(card.file);
    }
    const link = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "关联" });
    link.onclick = () => this.openLinkPicker(card.id);
    if (card.links?.length) {
      const unlink = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "解除关联" });
      unlink.onclick = () => {
        void (async () => {
          if (
            !(await confirmAction(this.app, {
              title: "解除这张卡的关联？",
              message:
                "卡片会变成独立卡片；笔记里的 ^标记 会保留，" +
                "因为同一段落可能还有别的卡片在用它。",
              cta: "解除关联",
            }))
          ) {
            return;
          }
          void this.applyCardLinks(card.id, null);
        })();
      };
    }
    const suspend = actions.createEl("button", {
      cls: "sfc-btn sfc-small",
      text: card.suspended ? "恢复" : "暂停",
    });
    suspend.onclick = () => {
      this.plugin.store.setSuspended(card.id, !card.suspended);
      this.render();
    };
    const remove = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "删除" });
    remove.onclick = () => void this.removeCardWithMarkerNotice(card);
    return row;
  }

  /**
   * Delete a card, saying so when its `^marker` is about to become unused.
   *
   * The marker itself is never deleted -- one passage can anchor several cards
   * and the delete only concerns one of them.
   */
  private async removeCardWithMarkerNotice(card: Card): Promise<void> {
    const label = card.preview || card.id;
    const lastOnBlock =
      Boolean(card.file && card.block) &&
      this.plugin.store.cardsForBlock(card.file, card.block ?? "").length <= 1;
    const tail = lastOnBlock ? `笔记里的 ^${card.block} 会保留（可能还有别的卡片用它，也可能只是留着）。` : "";
    const confirmed = await confirmAction(this.app, {
      title: "确定删除这张卡片吗？",
      message: [label, "复习历史会保留，卡片和它的调度状态会被移除。", tail].filter(Boolean).join("\n\n"),
      cta: "删除",
      warning: true,
    });
    if (!confirmed) {
      return;
    }
    this.plugin.store.removeCard(card.id);
    this.plugin.notify(lastOnBlock ? "已删除卡片；笔记里的段落标记保留。" : "已删除卡片。", 5000);
    this.render();
  }

  private filteredCards(): Card[] {
    const query = this.query.trim().toLowerCase();
    return this.plugin.store.allCards.filter((card) => {
      if (this.libraryDeck && card.deck !== this.libraryDeck) return false;
      if (this.libraryKind !== "all" && kindOf(card) !== this.libraryKind) return false;
      if (!this.matchesState(card)) return false;
      if (!query) return true;
      const haystack = [
        card.preview ?? "",
        card.content?.promptInline ?? "",
        card.deck,
        ...(card.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(query);
    });
  }

  private matchesState(card: Card): boolean {
    switch (this.libraryState) {
      case "all":
        return true;
      case "missing":
        return card.orphaned === true || card.linkState === "missing";
      case "suspended":
        return card.suspended;
      default:
        return card.state === this.libraryState;
    }
  }

  // -- wrong answers ----------------------------------------------------
  private wrongEntries(): WrongEntry[] {
    const settings = this.plugin.store.settings;
    return wrongCards(
      this.plugin.store.allCards,
      this.plugin.store.reviews,
      { lookbackDays: settings.wrongLookbackDays, clearStreak: settings.wrongClearStreak },
      dayOfInstant(Date.now()),
    );
  }

  private renderWrong(root: HTMLElement): void {
    const entries = this.wrongEntries();
    const summary = wrongSummary(entries);
    const head = root.createDiv({ cls: "sfc-header" });
    const left = head.createDiv({ cls: "sfc-header-main" });
    left.createEl("h4", { text: "错题" });
    left.createSpan({
      cls: "sfc-muted sfc-small",
      text: summary.cards
        ? `${summary.cards} 张卡片 · 最近 ${summary.attempts} 次答错`
        : "最近没有答错的卡片",
    });

    const actions = head.createDiv({ cls: "sfc-header-actions" });
    const sprint = actions.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "错题冲刺" });
    sprint.disabled = !entries.length;
    sprint.onclick = () => this.startSprint(sprintIds(entries));

    if (!entries.length) {
      const box = root.createDiv({ cls: "sfc-empty" });
      box.createEl("h4", { text: "没有错题" });
      box.createDiv({
        cls: "sfc-muted",
        text:
          `这里列出最近 ${this.plugin.store.settings.wrongLookbackDays} 天内答错的卡片；` +
          "连续答对几次之后它们会自动离开这个列表。",
      });
      const buttons = box.createDiv({ cls: "sfc-actions" });
      const back = buttons.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "去复习" });
      back.onclick = () => this.startTodaySession();
      const library = buttons.createEl("button", { cls: "sfc-btn", text: "看卡片库" });
      library.onclick = () => {
        this.tab = "library";
        this.render();
      };
      return;
    }

    const list = root.createDiv({ cls: "sfc-list" });
    for (const entry of entries) this.renderWrongRow(list, entry);
  }

  private renderWrongRow(list: HTMLElement, entry: WrongEntry): void {
    const card = entry.card;
    const row = list.createDiv({ cls: "sfc-row sfc-wrong-row", attr: { "data-wrong-id": card.id } });
    const main = row.createDiv({ cls: "sfc-row-main" });
    main.createSpan({ cls: "sfc-chip", text: KIND_LABEL[kindOf(card)] });
    main.createSpan({ cls: "sfc-row-title", text: card.preview || "（没有题干预览）" });
    const meta = row.createDiv({ cls: "sfc-wrong-meta sfc-muted sfc-small" });
    meta.createSpan({ text: `上次作答：${entry.lastResponse || "未记录"}` });
    meta.createSpan({ text: `答错 ${entry.totalWrong} 次` });
    meta.createSpan({
      text: `上次答错：${entry.lastWrong ? formatWhen(entry.lastWrong.reviewedAt) : "未记录"}`,
    });

    const actions = row.createDiv({ cls: "sfc-row-actions" });
    this.addRowMenu(actions, { kind: "wrong-row", id: card.id });
    const drill = actions.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "复盘" });
    drill.onclick = () => this.plugin.studyCardNow(card.id);
    const source = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "打开来源" });
    source.onclick = () => void this.plugin.openSource(card.file);
    const ignore = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "忽略" });
    ignore.onclick = () => {
      // Recorded on the card, not by editing history: the answers that put it
      // here still happened, and answering it wrong again puts it back.
      if (this.plugin.dismissCard(card.id, true)) this.plugin.notify("已从错题列表移除，再答错会回来。");
      this.render();
    };
  }

  private startSprint(
    ids: string[],
    label = "错题冲刺",
    kind: "sprint" | "single" = "sprint",
    practice = kind === "single" ? false : !this.plugin.store.settings.wrongSprintWrites,
  ): void {
    if (!ids.length) {
      this.plugin.notify("没有可以复习的卡片。");
      return;
    }
    this.exitSession();
    this.session = startSession({
      kind,
      label,
      order: [...ids],
      practice,
    });
    this.answered = 0;
    this.planned = ids.length;
    this.tab = "lists";
    void this.advance();
  }

  /** Start (or restart) the editable due queue as a session. */
  private startTodaySession(): void {
    this.exitSession();
    this.session = startSession({ kind: "due", label: "今日列表" });
    this.answered = 0;
    this.planned = this.todayQueueIds().length;
    this.tab = "lists";
    void this.advance();
  }

  /** Start a self-made list, recomputing its play order now. */
  private startCardListSession(list: CardList): void {
    const order = cardListQueue(list, this.plugin.store.allCards, {
      day: dayOfInstant(Date.now()),
      now: Date.now(),
      salt: this.reshuffles,
    });
    if (!order.length) {
      this.plugin.notify("这个卡列表里没有可复习的卡片。");
      return;
    }
    this.exitSession();
    this.session = startSession({
      kind: "list",
      label: list.name,
      listId: list.id,
      order,
      practice: list.practice,
    });
    this.answered = 0;
    this.planned = order.length;
    this.tab = "lists";
    void this.advance();
  }

  /**
   * Study one card right now, whatever its due date says.
   *
   * This is what a click on a library row does. It goes through the same drill
   * mechanism as the wrong-answer sprint -- "these ids, ignore the due date" --
   * because that is exactly what it is, with a list of one. Reusing it means a
   * card picked by hand behaves like every other card in the review loop, and
   * the banner tells the user why a card that was not due has appeared.
   *
   * The alternative was to reuse `studyCardNow` and show the card outside the
   * loop. It reads more directly, but then a not-due card is answered with no
   * indication that the schedule is being pulled forward, and "why did my
   * intervals change" has no visible answer.
   */
  studySingle(cardId: string): void {
    if (!this.plugin.store.card(cardId)) {
      this.plugin.notify("这张卡已经不在了。");
      return;
    }
    this.startSprint([cardId], "单卡", "single");
  }
}

/**
 * Why is the queue empty?
 *
 * The three cases look identical on screen but mean completely different things
 * to the person waiting, so they are separated here rather than being collapsed
 * into "nothing to do".
 */
function decideEmpty(
  plan: { counts: { new: number; learning: number; review: number; total: number }; remaining: { new: number; review: number } },
  day: string,
): EmptyReason {
  void day;
  if (plan.counts.learning > 0) return "learning-soon";
  // A fresh card in learning, or a review step pending, is not "done".
  if (plan.counts.new === 0 && plan.counts.review === 0) return "quota-reached";
  return "nothing-due";
}

function memoryOf(card: {
  state: string;
  due: string;
  learningStep: number | null;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  intervalDays: number;
  lastReview: string | null;
}): CardMemory {
  return {
    state: card.state as CardMemory["state"],
    due: card.due,
    learningStep: card.learningStep,
    stability: card.stability,
    difficulty: card.difficulty,
    reps: card.reps,
    lapses: card.lapses,
    intervalDays: card.intervalDays,
    lastReview: card.lastReview,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export { splitFrontBack, daysBetween, isDue, emptyReason };

/**
 * A deck chooser for the "move to…" action.
 *
 * Exists because drag-and-drop cannot be the only way to move a card: a keyboard
 * user has no way to drag at all, and a trackpad on a small screen makes a
 * precise drop fiddly. The drag is the shortcut; this is the guarantee.
 */
export class DeckPickerModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private choices: { value: string; label: string }[],
    private current: string,
    private pick: (value: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: this.title });
    const current = deckMovePlan(this.current, null).ok ? normalizeDeckPath(this.current) : this.current;
    const listEl = contentEl.createDiv({ cls: "sfc-list" });
    for (const choice of this.choices) {
      const row = listEl.createDiv({ cls: "sfc-row" });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: choice.label });
      // The current location and the impossible ones are shown rather than
      // hidden: a picker that silently omits "where I am now" reads as a bug.
      if (choice.value && normalizeDeckPath(choice.value) === current) {
        main.createSpan({ cls: "sfc-badge", text: "当前位置" });
        continue;
      }
      if (choice.label.includes("不可移入")) continue;
      const button = row.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "移到此处" });
      button.onclick = () => {
        this.close();
        this.pick(choice.value);
      };
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
/** One day's study, opened from a heat cell. */
export class DayActivityModal extends Modal {
  constructor(app: App, private plugin: SfcFlashcards, private day: string) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    const entries = this.plugin.store.reviewEntries.filter((entry) => entry.day === this.day && !entry.undone);
    const cards = new Set(entries.map((entry) => entry.cardId));
    const again = entries.filter((entry) => entry.rating === 1).length;
    const minutes = Math.round(entries.reduce((sum, entry) => sum + Math.max(0, entry.durationMs || 0), 0) / 60000);
    contentEl.createEl("h4", { text: `${this.day} 的学习` });
    contentEl.createDiv({
      cls: "sfc-muted sfc-small",
      text: `${cards.size} 张卡片  ${entries.length} 次作答  重来 ${again} 次  ${minutes} 分钟`,
    });
    const list = contentEl.createDiv({ cls: "sfc-list" });
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.cardId)) continue;
      seen.add(entry.cardId);
      const card = this.plugin.store.card(entry.cardId);
      const row = list.createDiv({ cls: "sfc-row" });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-chip", text: RATING_TEXT[entry.rating] });
      main.createSpan({ cls: "sfc-row-title", text: card?.preview || entry.cardId });
      if (entry.practice) main.createSpan({ cls: "sfc-badge sfc-warn", text: "练习" });
      row.onclick = () => {
        this.close();
        this.plugin.studyCardNow(entry.cardId);
      };
    }
    if (!entries.length) contentEl.createDiv({ cls: "sfc-muted", text: "这一天没有学习记录。" });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** The full-year heatmap, opened from the home panel. */
export class YearHeatmapModal extends Modal {
  constructor(
    app: App,
    private initialYear: number,
    private gridFor: (year: number) => { weeks: { cells: { day: string; value: number; level: number; pad: boolean; future: boolean; detail?: string }[] }[]; total: number; daysWithValue: number },
    private onDay: (day: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    const year = this.initialYear;
    contentEl.createEl("h4", { text: `${year} 年学习热力图` });
    const grid = this.gridFor(year);
    const scroll = contentEl.createDiv({ cls: "sfc-heatmap-scroll" });
    const heat = scroll.createDiv({ cls: "sfc-heatmap" });
    for (const week of grid.weeks) {
      const column = heat.createDiv({ cls: "sfc-heat-week" });
      for (const cell of week.cells) {
        const node = column.createDiv({
          cls: heatCellClass(cell),
          attr: { title: cell.detail || `${cell.day}：${cell.value} 张卡` },
        });
        if (!cell.pad && !cell.future) {
          node.onclick = () => {
            this.close();
            this.onDay(cell.day);
          };
        }
      }
    }
    contentEl.createDiv({ cls: "sfc-muted sfc-small", text: `共 ${grid.total} 张  有记录 ${grid.daysWithValue} 天` });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}