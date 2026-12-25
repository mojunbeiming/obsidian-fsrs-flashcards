/**
 * The LAN review surface: the wire contract, the pairing session, and the
 * rules that need no socket.
 *
 * Everything here is pure. The HTTP carrier lives in lanServer.ts, the only
 * file allowed to require node:http; the Obsidian-facing half lives in
 * service.ts. Keeping the contract and the pairing rules here is what lets
 * node --test exercise the security-critical parts with a real clock and a
 * fake one, and it is why this file has no obsidian import.
 *
 * The shape is deliberately small: a phone needs to read one card, grade it,
 * write the answer, and tick a task. Anything that would make the phone a
 * second source of truth -- an offline queue, a merge protocol, a pack format --
 * is absent on purpose. The desktop vault stays the authority; a request that
 * is not acknowledged simply did not happen.
 */

import type { Rating } from "../../sdk/src/fsrs";
import type { Response as AnswerResponse } from "../question";
import type { WebPack, WebPackRequest } from "./pack";
import type { SyncReviewEvent, SyncTaskEvent, WebSyncResult } from "./sync";

// The pack is the one shape defined outside this file that the phone also
// stores verbatim, so it is re-exported here: a client can then take its whole
// wire vocabulary from a single module instead of reaching into the server's
// pack builder.
export type { WebPack, WebPackCard, WebPackRequest, WebPackScope } from "./pack";

/** The review kinds that can be graded without asking the person. */
export const AUTO_KINDS = ["choice", "truefalse", "blank", "short", "custom"];

export type LanRating = Rating;

export interface WebDeckCount {
  name: string;
  cards: number;
  due: number;
}

export interface WebCounts {
  new: number;
  learning: number;
  review: number;
  total: number;
}

export interface WebState {
  name: string;
  day: string;
  now: number;
  counts: WebCounts;
  answeredToday: number;
  decks: WebDeckCount[];
  todoAvailable: boolean;
  emptyDeck: boolean;
}

export interface WebCardSummary {
  id: string;
  deck: string;
  kind: string;
  preview: string;
}

export interface WebQueue {
  cards: WebCardSummary[];
  counts: WebCounts;
}

export interface WebBlankField {
  slot: number;
  cue: string;
}

export interface WebOption {
  text: string;
}

/** Enough of a card list to name it and open it. */
export interface WebListRef {
  id: string;
  name: string;
}

export interface WebCardView {
  id: string;
  deck: string;
  kind: string;
  tags: string[];
  /** One line of the prompt as plain text, for headings and lists. */
  preview: string;
  /** Rendered question HTML. Blank templates already carry slot spans. */
  promptHtml: string;
  /** Rendered extra material (card body), when the card has any. */
  bodyHtml: string;
  /** Card lists this card belongs to, oldest list first. */
  lists: WebListRef[];
  /** Scheduler state, so the detail page can say where the card stands. */
  state: string;
  /** ISO instant the card is next due. */
  due: string;
  /** Present for choice questions; the correct flags are deliberately absent. */
  options: WebOption[] | null;
  multi: boolean;
  blanks: WebBlankField[] | null;
  inlineBlank: boolean;
  trueFalse: boolean;
  canAutoGrade: boolean;
  answerAvailable: boolean;
}

export interface WebReveal {
  answerHtml: string;
  explanationHtml: string;
  extraHtml: string;
  answerText: string;
  /** The five-part explanation, pre-split and pre-rendered. Absent on older offline packs. */
  explanationBlocks?: WebExplBlock[];
}

/** One block of a card's explanation, already rendered to safe HTML. */
export interface WebExplBlock {
  key: "conclusion" | "why" | "action" | "pitfall" | "example" | "raw";
  label: string;
  html: string;
  /** Action steps or pitfall items, each rendered separately. */
  items?: string[];
}

export interface WebJudgeItem {
  label: string;
  correct: boolean;
  given: string;
  expected: string;
  ratio?: number;
}

export interface WebGradeResult extends WebReveal {
  auto: boolean;
  correct: boolean | null;
  ratio: number | null;
  items: WebJudgeItem[];
  suggestedRating: LanRating;
  partial: boolean;
}

export interface WebAnswerInput {
  cardId: string;
  rating: LanRating;
  durationMs: number;
  response?: string;
  judgedBy?: "auto" | "self";
  override?: boolean;
  /** Set when the answer came from reviewing one card list. */
  listId?: string;
  eventId: string;
}

export interface WebAnswerResult {
  ok: boolean;
  cardId: string;
  state: string;
  due: string;
  intervalDays: number;
  reps: number;
  lapses: number;
  already?: boolean;
}

export interface WebTask {
  id: string;
  description: string;
  due: string | null;
  scheduled: string | null;
  priority: string | null;
  recurrence: string | null;
  tags: string[];
  done: boolean;
  doneToday: boolean;
  cancelled: boolean;
  group: "overdue" | "today" | "upcoming" | "later" | "done";
  /** Nesting depth in the source board; 0 for a top-level task. */
  depth: number;
  parentId: string | null;
  /** The markdown file and line it lives on, for "在 vault 里打开". */
  file: string;
  line: number;
}

export interface WebTasks {
  available: boolean;
  groups: {
    overdue: WebTask[];
    today: WebTask[];
    upcoming: WebTask[];
    later: WebTask[];
    done: WebTask[];
  };
}

export interface WebToggleResult {
  ok: boolean;
  id: string;
  done: boolean;
  already: boolean;
  message?: string;
}

export interface WebAsset {
  bytes: Uint8Array;
  contentType: string;
}

/** One day of the activity series; geometry-free so the client can draw it. */
export interface WebDayPoint {
  day: string;
  reviews: number;
  correct: number;
  accuracy: number;
  deltaS: number;
}

export interface WebToday {
  answered: number;
  goal: number;
  due: number;
  tasks: { overdue: number; today: number; doneToday: number };
}

export interface WebDeckProgress extends WebDeckCount {
  /** Median stability mapped to a status, or null when the game runtime is off. */
  status: string | null;
}

export interface WebDashboard extends WebState {
  today: WebToday;
  streak: { current: number; longest: number; totalDays: number };
  accuracy50: { value: number; count: number };
  consolidation: number;
  /** The last 14 days, oldest first, for the home page sparkline. */
  series: WebDayPoint[];
  forecast: { day: string; count: number }[];
  /** Per-deck progress; `decks` in WebState stays the plain card/due pair. */
  progress: WebDeckProgress[];
  wrongCount: number;
  serverVersion: string;
}

export interface WebHeatCell {
  day: string;
  count: number;
  level: number;
}

export interface WebStats {
  heat: WebHeatCell[][];
  series: WebDayPoint[];
  buckets: { fog: number; exploring: number; solid: number; autonomous: number };
  stability: { label: string; count: number; index: number }[];
  forecast: { day: string; count: number }[];
  facts: {
    streak: number;
    accuracy50: number;
    accuracy50Count: number;
    consolidation: number;
    todayReviews: number;
    dailyGoal: number;
  } | null;
}

export interface WebWrongEntry {
  cardId: string;
  deck: string;
  preview: string;
  wrongCount: number;
  lastRating: number | null;
  lastResponse: string | null;
  lastDay: string | null;
  correctStreak: number;
}

export interface WebWrong {
  entries: WebWrongEntry[];
  total: number;
}

export interface WebTaskInput {
  title: string;
  due?: string;
  priority?: string;
  tags?: string[];
}

// ---------------------------------------------------------------------------
// Browse: the card library, the saved lists, and one card's full record
// ---------------------------------------------------------------------------

/** One row of a card list: enough to draw the row and open the detail page. */
export interface WebCardListItem {
  id: string;
  deck: string;
  kind: string;
  tags: string[];
  preview: string;
  state: string;
  due: string;
  reps: number;
  lapses: number;
  suspended: boolean;
}

/** The card library's answer: a page plus the size of the whole match. */
export interface WebCardsPage {
  total: number;
  offset: number;
  limit: number;
  cards: WebCardListItem[];
}

export interface WebCardQuery {
  q: string;
  deck: string;
  state: string;
  kind: string;
  tag: string;
  sort: string;
  /** Card list id; an unknown id matches nothing rather than everything. */
  list: string;
  offset: number;
  limit: number;
}

export interface WebListSummary {
  id: string;
  name: string;
  count: number;
  order: string;
  scope: string;
  pinned: boolean;
  /** Practice mode: answers are logged, but FSRS is not updated. */
  practice: boolean;
}

export interface WebListDetail extends WebListSummary {
  cards: WebCardListItem[];
}
/** What the phone may set when it creates a list. */
export interface WebListInput {
  name: string;
  order?: string;
  scope?: string;
  practice?: boolean;
}

/**
 * A partial edit of one list.
 *
 * Every field is optional because the phone edits one thing at a time -- a
 * rename must not also reset the order. An absent field means leave it alone,
 * which is why this is not the same shape as WebListInput.
 */
export interface WebListPatch {
  name?: string;
  order?: string;
  scope?: string;
  practice?: boolean;
  pinned?: boolean;
}

/** A list after a clean-up: what was removed, and what it looks like now. */
export interface WebListPruneResult {
  list: WebListDetail;
  removed: number;
}
/** Accepted list orders; an unknown value is ignored rather than guessed. */
export function asListOrder(value: unknown): "manual" | "due" | "random" | undefined {
  return value === "manual" || value === "due" || value === "random" ? value : undefined;
}

/** Accepted list scopes: what counts as "in" the list when it is reviewed. */
export function asListScope(value: unknown): "due" | "all" | undefined {
  return value === "due" || value === "all" ? value : undefined;
}

export function asListPractice(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** One image already turned into a data URL, for the offline single file. */
export interface OfflineImage {
  path: string;
  dataUrl: string;
}

/**
 * Everything one HTML file needs to review with no server at all.
 *
 * The pack HTML has already had its asset links replaced with data URLs when
 * this arrives, so the file is self-contained: no fetch, no cookie, no LAN. The
 * dashboard and lists travel along only so the home page still has numbers.
 */
export interface OfflineSnapshot {
  pack: WebPack;
  dashboard: WebDashboard;
  lists: WebListSummary[];
  /** List id to the card ids of that list that are inside the pack. */
  listCards: Record<string, string[]>;
  /** Images that were too large or over budget; the page says how many. */
  skippedAssets: number;
  generatedAt: number;
}

/** One review the person just did, for the home page's "最近复习" rail. */
export interface WebRecentEntry {
  cardId: string;
  deck: string;
  preview: string;
  rating: number;
  correct: boolean | null;
  day: string;
  reviewedAt: string;
  durationMs: number;
}

/**
 * The day's review, summarised once per day.
 *
 * The phone asks for this the first time it connects each day: the numbers are
 * cheap to read but the prose is the point, and computing it once per day keeps
 * "同步一次复盘" from meaning "ask the model every time the page opens".
 */
export interface WebRecap {
  day: string;
  reviews: number;
  uniqueCards: number;
  correct: number;
  accuracy: number;
  newCards: number;
  minutes: number;
  streak: number;
  tasksDone: number;
  tasksOpen: number;
  weakestDeck: { name: string; accuracy: number; count: number } | null;
  wrong: WebWrongEntry[];
  /** Plain sentences the home page can render without knowing the arithmetic. */
  lines: string[];
  generatedAt: number;
}

export interface WebLogEntry {
  id: number;
  at: number;
  level: "debug" | "info" | "warn" | "error";
  source: string;
  message: string;
  meta?: string;
}

export interface WebLogs {
  entries: WebLogEntry[];
  /** Pass back as ?since= to get only what happened after this batch. */
  nextSince: number;
  total: number;
}

export interface WebLogQuery {
  since: number;
  level: string;
  source: string;
  limit: number;
}

export interface WebLogInput {
  level: string;
  source: string;
  message: string;
  meta?: string;
}

export interface WebAiAction {
  id: string;
  label: string;
  hint: string;
}

/** The last real request this page made, kept so the status light is evidence, not optimism. */
export interface WebAiProbe {
  ok: boolean;
  at: number;
  code: string;
  category: string;
  message: string;
  hint?: string;
  /** The redacted original error, for the collapsed "技术细节" line. */
  technical?: string;
  retryable: boolean;
}

export interface WebAiStatus {
  available: boolean;
  /**
   * Where the model comes from: this plugin's own key, the AI Host, or nothing.
   *
   * The page says so explicitly rather than showing one anonymous "AI" heading,
   * because the fix differs -- paste a key here, or install the host -- and the
   * user is the one who has to act on it.
   */
  provider: "builtin" | "host" | "none";
  label: string;
  message: string;
  actions: WebAiAction[];
  quota: { used: number; limit: number; day: string };
  /** True only for the HTTPS listener: a key must not cross the LAN in clear text. */
  secure: boolean;
  canEditKey: boolean;
  hasKey: boolean;
  model: string;
  baseUrl: string;
  /** Null until this page has actually called the model and recorded the outcome. */
  probe: WebAiProbe | null;
}

export interface WebAiMessage {
  role: "user" | "assistant";
  text: string;
}

export interface WebAiChatInput {
  /** A quick action from the six chips; chat turns may omit it. */
  action?: string;
  cardId?: string;
  day?: string;
  question?: string;
  /** Prior turns, oldest first. The new user turn is the last item. */
  messages?: WebAiMessage[];
  /** Send the card's first illustration alongside the text. */
  withImage?: boolean;
}

export interface WebAiChatResult {
  ok: boolean;
  text: string;
  cached: boolean;
  remaining: number;
  error?: string;
  /** Structured failure, when the backend could classify one. */
  probe?: WebAiProbe;
}

export interface WebAiKeyInput {
  key: string;
  baseUrl?: string;
  model?: string;
}

export interface WebAiKeyResult {
  ok: boolean;
  status: WebAiStatus;
  error?: string;
}

export interface WebApi {
  getState(deck: string): Promise<WebState>;
  getQueue(deck: string, listId?: string): Promise<WebQueue>;
  getCard(id: string): Promise<WebCardView>;
  reveal(id: string): Promise<WebReveal>;
  grade(id: string, response: AnswerResponse): Promise<WebGradeResult>;
  answer(input: WebAnswerInput): Promise<WebAnswerResult>;
  getTasks(): Promise<WebTasks>;
  toggleTask(id: string, targetDone: boolean, eventId: string): Promise<WebToggleResult>;
  getAsset(path: string): Promise<WebAsset | null>;
  getDashboard(deck: string): Promise<WebDashboard>;
  getStats(days: number, weeks: number): Promise<WebStats>;
  getWrong(limit: number): Promise<WebWrong>;
  getPack(request: WebPackRequest): Promise<WebPack>;
  /** The one-file offline page: a pack with its images inlined, plus numbers. */
  getOfflineSnapshot(request: WebPackRequest): Promise<OfflineSnapshot>;
  syncReviews(events: SyncReviewEvent[]): Promise<WebSyncResult>;
  syncTasks(events: SyncTaskEvent[]): Promise<WebSyncResult>;
  addTask(input: WebTaskInput): Promise<{ ok: boolean; id: string; path: string; message?: string }>;
  getCards(query: WebCardQuery): Promise<WebCardsPage>;
  getLists(): Promise<{ lists: WebListSummary[] }>;
  getList(id: string): Promise<WebListDetail>;
  /** Move one card to a final index inside a list, and switch it to manual order. */
  moveListCard(id: string, cardId: string, toIndex: number): Promise<WebListDetail>;
  /** Replace a list's card order wholesale (the phone's drag fallback). */
  reorderList(id: string, ids: string[]): Promise<WebListDetail>;
  /** Reorder the lists themselves; the stored array order is the display order. */
  reorderLists(ids: string[]): Promise<{ lists: WebListSummary[] }>;
  createList(input: WebListInput): Promise<WebListSummary>;
  updateList(id: string, patch: WebListPatch): Promise<WebListSummary>;
  deleteList(id: string): Promise<{ ok: boolean; id: string }>;
  duplicateList(id: string): Promise<WebListSummary>;
  /** Drop card ids that no longer exist in the vault. */
  pruneList(id: string): Promise<WebListPruneResult>;
  addListCards(id: string, ids: string[]): Promise<WebListDetail>;
  removeListCards(id: string, ids: string[]): Promise<WebListDetail>;
  getRecent(limit: number): Promise<{ entries: WebRecentEntry[] }>;
  getRecap(day: string): Promise<WebRecap>;
  getLogs(query: WebLogQuery): Promise<WebLogs>;
  appendLogs(entries: WebLogInput[]): Promise<{ ok: boolean; accepted: number }>;
  exportLogs(): Promise<string>;
  getAiStatus(secure?: boolean): Promise<WebAiStatus>;
  /** Make one tiny real call, so "available" means the key works today. */
  aiProbe(secure?: boolean): Promise<WebAiProbe>;
  aiChat(input: WebAiChatInput): Promise<WebAiChatResult>;
  /** Replace the plugin's own key. Refused unless the request arrived over HTTPS. */
  setAiKey(input: WebAiKeyInput, secure?: boolean): Promise<WebAiKeyResult>;
}

/** One error shape for every endpoint, so the client needs one branch. */
export class WebError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WebError";
  }
}

/**
 * Is this a WebError?
 *
 * The class check alone is not enough: the test build compiles web/protocol.ts
 * on its own and again inside web/httpServer.ts, so the same source produces two
 * class identities. The structural fallback keeps a service error a 404 instead
 * of turning it into a 500, and it costs nothing when both copies are one bundle.
 */
export function isWebError(value: unknown): value is WebError {
  if (value instanceof WebError) return true;
  if (!value || typeof value !== "object") return false;
  const record = value as { name?: unknown; status?: unknown; code?: unknown };
  return record.name === "WebError" && typeof record.status === "number" && typeof record.code === "string";
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type RouteName =
  | "index"
  | "pair"
  | "state"
  | "queue"
  | "card"
  | "reveal"
  | "grade"
  | "answer"
  | "tasks"
  | "toggle"
  | "asset"
  | "client-js"
  | "client-css"
  | "client-icon"
  | "sw"
  | "manifest"
  | "ca"
  | "probe"
  | "dashboard"
  | "stats"
  | "wrong"
  | "pack"
  | "offline-page"
  | "sync-reviews"
  | "sync-tasks"
  | "task-add"
  | "cards"
  | "lists"
  | "list"
  | "list-move"
  | "list-order"
  | "lists-order"
  | "list-create"
  | "list-update"
  | "list-delete"
  | "list-copy"
  | "list-prune"
  | "list-add"
  | "list-remove"
  | "recent"
  | "recap"
  | "logs"
  | "logs-export"
  | "client-log"
  | "ai-status"
  | "ai-probe"
  | "ai-chat"
  | "ai-key";

export interface RouteMatch {
  name: RouteName;
  id?: string;
}

/**
 * Match a method and pathname.
 *
 * Hand-written rather than a router dependency: this is ten routes, and a
 * dependency in the plugin bundle would have to be vendored, reviewed and kept
 * in step with Obsidian's loader for no benefit.
 */
export function matchRoute(method: string, pathname: string): RouteMatch | null {
  if (method === "GET" && (pathname === "/" || pathname === "/index.html")) return { name: "index" };
  if (method === "POST" && pathname === "/api/pair") return { name: "pair" };
  if (method === "GET" && pathname === "/api/state") return { name: "state" };
  if (method === "GET" && pathname === "/api/queue") return { name: "queue" };
  const card = /^\/api\/card\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
  if (method === "GET" && card) return { name: "card", id: card[1] };
  if (method === "POST" && pathname === "/api/reveal") return { name: "reveal" };
  if (method === "POST" && pathname === "/api/grade") return { name: "grade" };
  if (method === "POST" && pathname === "/api/answer") return { name: "answer" };
  if (method === "GET" && pathname === "/api/tasks") return { name: "tasks" };
  const toggle = /^\/api\/tasks\/([^/]{1,400})\/toggle$/.exec(pathname);
  if (method === "POST" && toggle) {
    try {
      return { name: "toggle", id: decodeURIComponent(toggle[1]) };
    } catch {
      return null;
    }
  }
  if (method === "GET" && pathname === "/api/asset") return { name: "asset" };

  // Public: the shell and the files it loads. These are what a browser asks for
  // before it has a cookie, and none of them exposes vault data.
  if (method === "GET" && pathname === "/client/app.js") return { name: "client-js" };
  if (method === "GET" && pathname === "/client/app.css") return { name: "client-css" };
  if (method === "GET" && pathname === "/client/icon.svg") return { name: "client-icon" };
  if (method === "GET" && pathname === "/sw.js") return { name: "sw" };
  if (method === "GET" && pathname === "/manifest.webmanifest") return { name: "manifest" };
  // Two names for one file: Android and HarmonyOS import a .crt, desktop
  // browsers are happier with .pem.
  if (method === "GET" && (pathname === "/ca.pem" || pathname === "/ca.crt")) return { name: "ca" };
  if (method === "GET" && pathname === "/api/probe") return { name: "probe" };

  if (method === "GET" && pathname === "/api/dashboard") return { name: "dashboard" };
  if (method === "GET" && pathname === "/api/stats") return { name: "stats" };
  if (method === "GET" && pathname === "/api/wrong") return { name: "wrong" };
  if (method === "GET" && pathname === "/api/pack") return { name: "pack" };
  if (method === "GET" && pathname === "/offline.html") return { name: "offline-page" };
  if (method === "POST" && pathname === "/api/sync/reviews") return { name: "sync-reviews" };
  if (method === "POST" && pathname === "/api/sync/tasks") return { name: "sync-tasks" };
  if (method === "POST" && pathname === "/api/tasks") return { name: "task-add" };

  // Browse, recap, diagnostics and the optional AI helper. Everything past the
  // cookie check; listed here so the route table stays one screen long.
  if (method === "GET" && pathname === "/api/cards") return { name: "cards" };
  if (method === "GET" && pathname === "/api/lists") return { name: "lists" };
  // The reorder verbs come first: `/api/lists/order` would otherwise match the
  // single-list pattern with the id "order".
  if (method === "POST" && pathname === "/api/lists/order") return { name: "lists-order" };
  if (method === "POST" && pathname === "/api/lists/create") return { name: "list-create" };
  // The list edits are one regex, not six: every verb is a POST on one list,
  // and keeping the table short is what makes an unlisted verb a 404.
  const listVerb = /^\/api\/lists\/([A-Za-z0-9_-]{1,80})\/(update|delete|copy|prune|add|remove)$/.exec(pathname);
  if (method === "POST" && listVerb) {
    const verbs: Record<string, RouteName> = {
      update: "list-update",
      delete: "list-delete",
      copy: "list-copy",
      prune: "list-prune",
      add: "list-add",
      remove: "list-remove",
    };
    return { name: verbs[listVerb[2]], id: listVerb[1] };
  }
  const listMove = /^\/api\/lists\/([A-Za-z0-9_-]{1,80})\/move$/.exec(pathname);
  if (method === "POST" && listMove) return { name: "list-move", id: listMove[1] };
  const listOrder = /^\/api\/lists\/([A-Za-z0-9_-]{1,80})\/order$/.exec(pathname);
  if (method === "POST" && listOrder) return { name: "list-order", id: listOrder[1] };
  const list = /^\/api\/lists\/([A-Za-z0-9_-]{1,80})$/.exec(pathname);
  if (method === "GET" && list) return { name: "list", id: list[1] };
  if (method === "GET" && pathname === "/api/review/recent") return { name: "recent" };
  if (method === "GET" && pathname === "/api/recap") return { name: "recap" };
  if (method === "GET" && pathname === "/api/logs") return { name: "logs" };
  if (method === "GET" && pathname === "/api/logs/export") return { name: "logs-export" };
  if (method === "POST" && pathname === "/api/client-log") return { name: "client-log" };
  if (method === "GET" && pathname === "/api/ai/status") return { name: "ai-status" };
  if (method === "POST" && pathname === "/api/ai/probe") return { name: "ai-probe" };
  if (method === "POST" && pathname === "/api/ai/chat") return { name: "ai-chat" };
  if (method === "POST" && pathname === "/api/ai/key") return { name: "ai-key" };
  return null;
}

// ---------------------------------------------------------------------------
// Pairing and the session token
// ---------------------------------------------------------------------------

export const COOKIE_NAME = "sfc_lan_token";
export const TOKEN_KEY = "sfc-flashcards:lan-token";

/** The shape a LAN token must have, wherever it is stored. */
export const TOKEN_PATTERN = /^[0-9a-f]{32,128}$/;

/**
 * The session token: the caller's durable copy, else localStorage, else new.
 *
 * The order matters. Obsidian only flushes localStorage on a graceful quit, so
 * a forced close or a crash loses it -- and a lost token means every paired
 * phone gets 401 and has to pair again. The plugin therefore keeps its own copy
 * in the data directory and passes it in as `preferred`; whatever wins is then
 * mirrored into localStorage so both copies agree.
 */
export function resolveToken(
  storage: { loadLocalStorage(key: string): unknown; saveLocalStorage(key: string, value: unknown): void },
  randomHex: (bytes: number) => string,
  preferred?: string,
): string {
  const stored = storage.loadLocalStorage(TOKEN_KEY);
  const known = typeof preferred === "string" && TOKEN_PATTERN.test(preferred) ? preferred : stored;
  if (typeof known === "string" && TOKEN_PATTERN.test(known)) {
    if (known !== stored) storage.saveLocalStorage(TOKEN_KEY, known);
    return known;
  }
  const token = randomHex(32);
  storage.saveLocalStorage(TOKEN_KEY, token);
  return token;
}
export const AUTO_START_KEY = "sfc-flashcards:lan-auto-start";
export const PORT_KEY = "sfc-flashcards:lan-port";
export const DEFAULT_PORT = 43117;

const CODE_TTL_MS = 10 * 60_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 5;
const ATTEMPT_WINDOW_MS = 10 * 60_000;
const ATTEMPT_MAX = 20;
const LOCK_MS = 10 * 60_000;

/** A secure-random hex string, or a documented fallback for old runtimes. */
export function defaultRandomHex(bytes: number): string {
  const size = Math.max(1, Math.floor(bytes));
  const out = new Uint8Array(size);
  const crypto = (globalThis as { crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  if (crypto?.getRandomValues) {
    crypto.getRandomValues(out);
  } else {
    // A runtime without WebCrypto. This is not a security boundary: the LAN
    // server is already the only listener, and the fallback exists so the
    // plugin still starts instead of throwing.
    for (let index = 0; index < size; index += 1) out[index] = Math.floor(Math.random() * 256);
  }
  return Array.from(out, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export interface CodeInfo {
  code: string;
  expiresAt: number;
}

export type PairResult =
  | { ok: true; token: string }
  | { ok: false; status: number; code: string; message: string };

export interface AuthOptions {
  token: string;
  saveToken: (token: string) => void;
  now?: () => number;
  randomHex?: (bytes: number) => string;
}

/**
 * The whole session state: one long-lived token, and one short-lived pairing
 * code that can mint a new token.
 *
 * The token is rotated only on an explicit reset. Pairing mints a cookie for the
 * token that already exists, so a phone and a tablet can both hold a session --
 * rotating on every pair silently signed the first device out the moment the
 * second one was paired, which is exactly what a two-device household hits
 * first. "Sign every device out" is the reset button, and it says so.
 */
export class LanAuth {
  private tokenValue: string;
  private codeValue = "";
  private codeExpiresAt = 0;
  private attempts: number[] = [];
  private lockedUntil = 0;
  private readonly now: () => number;
  private readonly randomHex: (bytes: number) => string;

  constructor(private readonly options: AuthOptions) {
    this.tokenValue = options.token;
    this.now = options.now ?? (() => Date.now());
    this.randomHex = options.randomHex ?? defaultRandomHex;
  }

  get token(): string {
    return this.tokenValue;
  }

  /** A code the modal can show; generates one when absent or expired. */
  ensureCode(): CodeInfo {
    const now = this.now();
    if (!this.codeValue || this.codeExpiresAt <= now) this.rotateCode(now);
    return { code: this.codeValue, expiresAt: this.codeExpiresAt };
  }

  /** The code as it stands, without extending its life. */
  peekCode(): CodeInfo | null {
    return this.codeValue ? { code: this.codeValue, expiresAt: this.codeExpiresAt } : null;
  }

  get locked(): boolean {
    return this.lockedUntil > this.now();
  }

  get lockedUntilMs(): number {
    return this.lockedUntil;
  }

  pair(code: string): PairResult {
    const now = this.now();
    if (this.lockedUntil > now) {
      return { ok: false, status: 429, code: "locked", message: "尝试次数过多，请十分钟后再试。" };
    }
    this.attempts = this.attempts.filter((at) => now - at < ATTEMPT_WINDOW_MS);
    const recent = this.attempts.filter((at) => now - at < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX) {
      this.lockedUntil = now + LOCK_MS;
      return { ok: false, status: 429, code: "rate_limited", message: "尝试次数过多，请十分钟后再试。" };
    }
    if (!this.codeValue || this.codeExpiresAt <= now) {
      return { ok: false, status: 410, code: "expired", message: "配对码已过期，请在电脑上刷新配对码。" };
    }
    if (!timingSafeEqual(code.trim(), this.codeValue)) {
      this.attempts.push(now);
      if (this.attempts.length >= ATTEMPT_MAX) this.lockedUntil = now + LOCK_MS;
      return { ok: false, status: 401, code: "bad_code", message: "配对码不对。" };
    }
    this.attempts = [];
    this.lockedUntil = 0;
    this.rotateCode(now);
    return { ok: true, token: this.tokenValue };
  }

  /** A fresh token and code; every paired device is signed out. */
  reset(): CodeInfo {
    this.tokenValue = this.randomHex(32);
    this.options.saveToken(this.tokenValue);
    this.attempts = [];
    this.lockedUntil = 0;
    const now = this.now();
    this.rotateCode(now);
    return { code: this.codeValue, expiresAt: this.codeExpiresAt };
  }

  verify(cookieHeader: string | undefined): boolean {
    const value = cookieValue(cookieHeader, COOKIE_NAME);
    return Boolean(value) && timingSafeEqual(value ?? "", this.tokenValue);
  }

  private rotateCode(now: number): void {
    const value = Number.parseInt(this.randomHex(4), 16) % 1_000_000;
    this.codeValue = String(value).padStart(6, "0");
    this.codeExpiresAt = now + CODE_TTL_MS;
  }
}

export function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    return part.slice(at + 1).trim();
  }
  return null;
}

export function sessionCookie(token: string): string {
  // HttpOnly keeps the token out of the page's own JavaScript; SameSite=Lax
  // allows a normal top-level navigation into the app while refusing a
  // cross-site POST. There is no Secure flag because the LAN server is plain
  // HTTP by design: HTTPS would need a certificate the phone has no reason to
  // trust, and a self-signed one would train the user to click through
  // warnings.
  return COOKIE_NAME + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000";
}

export function clearSessionCookie(): string {
  return COOKIE_NAME + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
}

// ---------------------------------------------------------------------------
// HTTP policy
// ---------------------------------------------------------------------------

export const MAX_BODY_BYTES = 1_000_000;

/** A body over the cap is refused before it is parsed, not after. */
export function bodyTooLarge(length: number): boolean {
  return !Number.isFinite(length) || length > MAX_BODY_BYTES;
}

function hostnameOf(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  // A bare IPv6 loopback has several colons and no brackets, so the port
  // stripping below would cut it down to ":" and reject a valid Host header.
  if (value === "::1") return value;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end >= 0 ? value.slice(0, end + 1) : value;
  }
  const colon = value.lastIndexOf(":");
  return colon > 0 ? value.slice(0, colon) : value;
}

/**
 * Only a literal loopback or private-LAN host is accepted.
 *
 * The server listens on 0.0.0.0, so without this a browser on the same machine
 * could be pointed at the port through a public DNS name that resolves to
 * 127.0.0.1 (DNS rebinding), and a malicious page could then talk to the API
 * with the user's own cookie. Requiring the Host header to be an address the
 * user could have typed closes that path.
 */
export function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostnameOf(hostHeader);
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const match = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (match) {
    const second = Number(match[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * A present Origin must be this exact server host; absent is allowed (curl).
 *
 * The scheme is deliberately not compared: the same handler answers on plain
 * HTTP (43117) and TLS (43118), and a browser on the TLS listener sends
 * `https://host:43118`. Comparing only the authority keeps one fence for both
 * ports without letting a different host through -- which is the part that
 * matters, because that is the DNS-rebinding path.
 */
export function originAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true;
  if (!hostHeader) return false;
  const match = /^https?:\/\/(.+)$/i.exec(origin.trim());
  if (!match) return false;
  return match[1]!.toLowerCase() === hostHeader.trim().toLowerCase();
}

/**
 * Content-Security-Policy for the shell.
 *
 * The page is now an empty document that loads its own script and stylesheet,
 * so the policy names 'self' instead of a nonce and there is no inline script,
 * style or event handler anywhere in it. Images and media stay same-origin
 * because they are served through the authenticated asset endpoint, and
 * worker-src self is what lets the offline service worker register.
 */
export function pageCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "media-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** The same policy for a static client file: no API, no framing, no sniffing. */
export function assetCsp(): string {
  return "default-src 'none'; frame-ancestors 'none'";
}

/**
 * The policy for sw.js itself.
 *
 * A worker's CSP governs the worker's own fetch() calls, and every request the
 * offline shell makes -- precaching the shell, storing a snapshot, replaying a
 * cached image -- is one of them. Reusing assetCsp here (default-src 'none')
 * blocked all of them at the network layer, so the worker installed, controlled
 * the page, and still could not cache a single byte.
 */
export function workerCsp(): string {
  return "default-src 'none'; connect-src 'self'; frame-ancestors 'none'";
}

export function securityHeaders(cacheControl = "no-store"): Record<string, string> {
  return {
    "Content-Security-Policy": pageCsp(),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cache-Control": cacheControl,
  };
}

// ---------------------------------------------------------------------------
// Input validation and idempotency
// ---------------------------------------------------------------------------

export function asRating(value: unknown): LanRating | null {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : null;
}

export function asDuration(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 600_000) return null;
  return Math.round(value);
}

export function asEventId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9:_-]{1,120}$/.test(value) ? value : null;
}

/** Todo ids are path:line:hash, so they contain slashes and often CJK. */
export function asTaskId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.length < 1 || value.length > 400) return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return value;
}

export function asCardId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : null;
}

/** Validate the untrusted JSON answer shape into the grader's own union. */
export function asAnswerResponse(value: unknown): AnswerResponse | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "choice") {
    if (!Array.isArray(record.selected)) return null;
    const selected: number[] = [];
    for (const item of record.selected) {
      if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 64) return null;
      selected.push(item);
    }
    return { kind: "choice", selected: [...new Set(selected)] };
  }
  if (record.kind === "text") {
    return typeof record.text === "string" ? { kind: "text", text: record.text.slice(0, 10_000) } : null;
  }
  if (record.kind === "blanks") {
    if (!Array.isArray(record.values)) return null;
    const values: { slot: number; text: string }[] = [];
    for (const item of record.values) {
      if (!item || typeof item !== "object") return null;
      const entry = item as Record<string, unknown>;
      if (typeof entry.slot !== "number" || !Number.isInteger(entry.slot) || entry.slot < 0 || entry.slot > 128) {
        return null;
      }
      if (typeof entry.text !== "string") return null;
      values.push({ slot: entry.slot, text: entry.text.slice(0, 2_000) });
    }
    return { kind: "blanks", values };
  }
  if (record.kind === "boolean") {
    return typeof record.value === "boolean" ? { kind: "boolean", value: record.value } : null;
  }
  if (record.kind === "none") return { kind: "none" };
  return null;
}

/**
 * A small LRU of event ids, so a retried request is acknowledged rather than
 * applied twice.
 *
 * The client uses one id per user action and retries with the same id after a
 * dropped response. toggleTask is the dangerous one: it flips whatever it
 * finds, so replaying it would silently undo the user's tick.
 */
export class EventCache<T> {
  private readonly values = new Map<string, { at: number; value: T }>();

  constructor(
    private readonly ttlMs = 60 * 60_000,
    private readonly max = 500,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get(id: string): T | null {
    const entry = this.values.get(id);
    if (!entry) return null;
    if (this.now() - entry.at > this.ttlMs) {
      this.values.delete(id);
      return null;
    }
    this.values.delete(id);
    this.values.set(id, entry);
    return entry.value;
  }

  set(id: string, value: T): void {
    this.values.set(id, { at: this.now(), value });
    while (this.values.size > this.max) {
      const oldest = this.values.keys().next().value;
      if (oldest === undefined) break;
      this.values.delete(oldest);
    }
  }
}

// ---------------------------------------------------------------------------
// The SPA
// ---------------------------------------------------------------------------

export interface AppHtmlInput {
  serverName: string;
  /** The plugin version, used to cache-bust the client bundle after an update. */
  version: string;
}

/** Filled in by webApp.ts; kept as a type here so httpServer is self-contained. */
export type AppHtmlFactory = (input: AppHtmlInput) => string;
