/**
 * The phone page's only way to talk to the vault.
 *
 * One function per endpoint, all same-origin and all cookie-authenticated. The
 * distinction that matters at the call sites is between "the server said no"
 * and "the server could not be reached": the first is a bug or a stale pairing
 * and shows a message, the second is what makes the offline queue useful.
 */

import type {
  WebAnswerInput,
  WebAnswerResult,
  WebAiChatInput,
  WebAiChatResult,
  WebAiKeyInput,
  WebAiKeyResult,
  WebAiProbe,
  WebAiStatus,
  WebCardsPage,
  WebCardView,
  WebCardQuery,
  WebDashboard,
  WebGradeResult,
  WebListDetail,
  WebListInput,
  WebListPatch,
  WebListPruneResult,
  WebListSummary,
  WebLogInput,
  WebLogs,
  WebPack,
  WebPackRequest,
  WebQueue,
  WebRecap,
  WebRecentEntry,
  WebReveal,
  WebState,
  WebStats,
  WebTask,
  WebTasks,
  WebTaskInput,
  WebToggleResult,
  WebWrong,
} from "../protocol";
import type { Response as AnswerResponse } from "../../question";
import type { SyncReviewEvent, SyncTaskEvent } from "../sync";

/** The request never reached the server (offline, DNS, socket reset). */
export class OfflineError extends Error {
  constructor() {
    super("offline");
    this.name = "OfflineError";
  }
}

/** The pairing cookie is gone or was reset on the desktop. */
export class UnpairedError extends Error {
  constructor() {
    super("unpaired");
    this.name = "UnpairedError";
  }
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * A replacement for the LAN server, used only by the offline single file.
 *
 * The whole page -- review, tasks, stats -- calls the same `api` object either
 * way. Swapping the transport here instead of teaching every page about offline
 * mode is what keeps one behaviour instead of two.
 */
export interface LocalBackend {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
}

let localBackend: LocalBackend | null = null;

/** Install (or remove) the offline stand-in. Called once, at boot. */
export function useLocalBackend(backend: LocalBackend | null): void {
  localBackend = backend;
}

export function hasLocalBackend(): boolean {
  return localBackend !== null;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (localBackend) return localBackend.request<T>(method, path, body);
  let response: globalThis.Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new OfflineError();
  }
  // The service worker labels a cached snapshot. Tell the shell, which owns the
  // banner: showing yesterday's numbers without saying so is a lie the person
  // cannot see through.
  if (response.headers.get("x-sfc-offline") === "1") {
    window.dispatchEvent(new Event("sfc-offline"));
  }
  if (response.status === 401) throw new UnpairedError();
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError(response.status, "bad_json", "服务器返回了无法解析的内容。");
    }
  }
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error;
    // The service worker answers `offline` when a page asks for something it has
    // no snapshot of. That is the same situation as a dead socket, so every page's
    // existing OfflineError branch handles it instead of showing an empty list.
    if (error?.code === "offline") throw new OfflineError();
    throw new ApiError(response.status, error?.code ?? "http_" + response.status, error?.message ?? "请求失败。");
  }
  return data as T;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? "?" + text : "";
}

export interface ProbeResult {
  ok: boolean;
  serverTime: number;
  version: string;
  hasClientAssets: boolean;
  userAgent: string;
}

export const api = {
  probe: () => request<ProbeResult>("GET", "/api/probe"),
  pair: (code: string) => request<{ ok: boolean }>("POST", "/api/pair", { code }),
  state: (deck = "") => request<WebState>("GET", "/api/state" + query({ deck })),
  dashboard: (deck = "") => request<WebDashboard>("GET", "/api/dashboard" + query({ deck })),
  queue: (deck = "", listId = "") => request<WebQueue>("GET", "/api/queue" + query({ deck, list: listId })),
  card: (id: string) => request<WebCardView>("GET", "/api/card/" + encodeURIComponent(id)),
  reveal: (cardId: string) => request<WebReveal>("POST", "/api/reveal", { cardId }),
  grade: (cardId: string, response: AnswerResponse) =>
    request<WebGradeResult>("POST", "/api/grade", { cardId, response }),
  answer: (input: WebAnswerInput) => request<WebAnswerResult>("POST", "/api/answer", input),
  tasks: () => request<WebTasks>("GET", "/api/tasks"),
  toggleTask: (id: string, targetDone: boolean, eventId: string) =>
    request<WebToggleResult>("POST", "/api/tasks/" + encodeURIComponent(id) + "/toggle", { targetDone, eventId }),
  addTask: (input: WebTaskInput) => request<{ ok: boolean; id: string; path: string }>("POST", "/api/tasks", input),
  stats: (days: number, weeks: number) =>
    request<WebStats>("GET", "/api/stats" + query({ days, weeks })),
  wrong: (limit = 50) => request<WebWrong>("GET", "/api/wrong" + query({ limit })),
  pack: (input: WebPackRequest) =>
    request<WebPack>(
      "GET",
      "/api/pack" +
        query({
          scope: input.scope,
          deck: input.deck,
          id: input.listId,
          card: input.cardId,
          q: input.q,
          state: input.state,
          kind: input.kind,
          tag: input.tag,
          sort: input.sort,
          limit: input.limit,
        }),
    ),
  cards: (input: Partial<WebCardQuery>) =>
    request<WebCardsPage>(
      "GET",
      "/api/cards" +
        query({
          q: input.q,
          deck: input.deck,
          state: input.state,
          kind: input.kind,
          tag: input.tag,
          sort: input.sort,
          list: input.list,
          offset: input.offset,
          limit: input.limit,
        }),
    ),
  lists: () => request<{ lists: WebListSummary[] }>("GET", "/api/lists"),
  list: (id: string) => request<WebListDetail>("GET", "/api/lists/" + encodeURIComponent(id)),
  moveListCard: (id: string, cardId: string, to: number) =>
    request<WebListDetail>("POST", "/api/lists/" + encodeURIComponent(id) + "/move", { cardId, to }),
  reorderList: (id: string, ids: string[]) =>
    request<WebListDetail>("POST", "/api/lists/" + encodeURIComponent(id) + "/order", { ids }),
  reorderLists: (ids: string[]) => request<{ lists: WebListSummary[] }>("POST", "/api/lists/order", { ids }),
  createList: (input: WebListInput) => request<WebListSummary>("POST", "/api/lists/create", input),
  updateList: (id: string, patch: WebListPatch) =>
    request<WebListSummary>("POST", "/api/lists/" + encodeURIComponent(id) + "/update", patch),
  deleteList: (id: string) =>
    request<{ ok: boolean; id: string }>("POST", "/api/lists/" + encodeURIComponent(id) + "/delete", {}),
  duplicateList: (id: string) =>
    request<WebListSummary>("POST", "/api/lists/" + encodeURIComponent(id) + "/copy", {}),
  pruneList: (id: string) =>
    request<WebListPruneResult>("POST", "/api/lists/" + encodeURIComponent(id) + "/prune", {}),
  addListCards: (id: string, ids: string[]) =>
    request<WebListDetail>("POST", "/api/lists/" + encodeURIComponent(id) + "/add", { ids }),
  removeListCards: (id: string, ids: string[]) =>
    request<WebListDetail>("POST", "/api/lists/" + encodeURIComponent(id) + "/remove", { ids }),
  recent: (limit = 10) => request<{ entries: WebRecentEntry[] }>("GET", "/api/review/recent" + query({ limit })),
  recap: (day: string) => request<WebRecap>("GET", "/api/recap" + query({ day })),
  logs: (input: { since?: number; level?: string; source?: string; limit?: number } = {}) =>
    request<WebLogs>(
      "GET",
      "/api/logs" +
        query({ since: input.since, level: input.level, source: input.source, limit: input.limit }),
    ),
  clientLog: (entries: WebLogInput[]) =>
    request<{ ok: boolean; accepted: number }>("POST", "/api/client-log", { entries }),
  aiStatus: () => request<WebAiStatus>("GET", "/api/ai/status"),
  aiProbe: () => request<WebAiProbe>("POST", "/api/ai/probe", {}),
  aiChat: (input: WebAiChatInput) => request<WebAiChatResult>("POST", "/api/ai/chat", input),
  setAiKey: (input: WebAiKeyInput) => request<WebAiKeyResult>("POST", "/api/ai/key", input),
  syncReviews: (events: SyncReviewEvent[]) =>
    request<{ applied: number; skipped: { eventId: string; reason: string }[]; serverTime: number }>(
      "POST",
      "/api/sync/reviews",
      { events },
    ),
  syncTasks: (events: SyncTaskEvent[]) =>
    request<{ applied: number; skipped: { eventId: string; reason: string }[]; serverTime: number }>(
      "POST",
      "/api/sync/tasks",
      { events },
    ),
};

export type Api = typeof api;

/** One id per user action, stable across retries of that action. */
export function actionId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export type { WebTask };