/**
 * The offline single file's backend: one HTML with no server behind it.
 *
 * A phone that opens sfc-offline.html is not paired to anything, so every
 * request the pages already make has to be answered from the payload embedded
 * in the file itself. Rather than teach each page a second mode, the bootstrap
 * installs this object as the API's local backend: the review loop, the task
 * board and the card library keep calling api.grade()/api.answer() as usual and
 * never learn that the network is gone.
 *
 * What it can honestly answer: the cards the file was built from, their
 * grading, the tasks as they were when the file was made, and the numbers the
 * home page shows, and the card lists the file was built with (membership is
 * carried in the payload). What it cannot: anything the server owns alone -- the
 * vault, AI keys, grading card lists, statistics over the whole history. Those
 * throw a message saying so; pretending otherwise would be a lie the person
 * discovers later, when the answer would have been counted.
 *
 * Reviews and task ticks are written to localStorage under the same event shape
 * the online queue uses, so "export offline records" can hand them back to the
 * desktop, which applies them through the ordinary sync endpoint.
 */

import { ApiError, type LocalBackend } from "../api";
import type {
  OfflineSnapshot,
  WebAiStatus,
  WebAnswerInput,
  WebAnswerResult,
  WebCardListItem,
  WebCardView,
  WebCardsPage,
  WebDashboard,
  WebGradeResult,
  WebListDetail,
  WebLogs,
  WebPack,
  WebPackCard,
  WebQueue,
  WebRecentEntry,
  WebRecap,
  WebReveal,
  WebState,
  WebStats,
  WebTask,
  WebTasks,
  WebToggleResult,
} from "../../protocol";
import { OFFLINE_EVENTS_KEY } from "../../offline";
import type { SyncReviewEvent, SyncTaskEvent } from "../../sync";
import {
  DEFAULT_RATIO_RULE,
  judge,
  ratingForResult,
  ratioRuleFor,
  type Response as AnswerResponse,
} from "../../../question";

/** What the file has done since it was opened, in the wire's event shape. */
interface OfflineLog {
  reviews: SyncReviewEvent[];
  tasks: SyncTaskEvent[];
}

function readLog(): OfflineLog {
  try {
    const text = localStorage.getItem(OFFLINE_EVENTS_KEY);
    if (!text) return { reviews: [], tasks: [] };
    const parsed = JSON.parse(text) as Partial<OfflineLog>;
    return {
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    };
  } catch {
    // A corrupt log must not take the whole file down: the person can still
    // review, they only lose the record of what they did before.
    return { reviews: [], tasks: [] };
  }
}

function writeLog(log: OfflineLog): void {
  try {
    localStorage.setItem(OFFLINE_EVENTS_KEY, JSON.stringify(log));
  } catch {
    // Storage can be full or disabled; reviewing still works without a log.
  }
}

/** Everything this file recorded, for the desktop's import step. */
export function offlineEvents(): OfflineLog {
  return readLog();
}

/** How many events are waiting to be handed back, for the "mine" page. */
export function offlineEventCount(): number {
  const log = readLog();
  return log.reviews.length + log.tasks.length;
}

/** Strip tags so a card can be listed by its question as plain text. */
function plain(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function splitPath(path: string): { pathname: string; params: URLSearchParams } {
  const mark = path.indexOf("?");
  const pathname = mark >= 0 ? path.slice(0, mark) : path;
  const params = new URLSearchParams(mark >= 0 ? path.slice(mark + 1) : "");
  return { pathname, params };
}

let standaloneActive = false;

/** Whether this page was the downloadable single file rather than the LAN app. */
export function isStandalone(): boolean {
  return standaloneActive;
}

function notOffline(what: string): ApiError {
  return new ApiError(503, "offline_only", what + "要连上电脑才能用，这个文件是离线单页。");
}

function asNumber(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function viewOf(card: WebPackCard): WebCardView {
  return {
    id: card.id,
    deck: card.deck,
    kind: card.kind,
    tags: card.tags,
    preview: plain(card.promptHtml),
    promptHtml: card.promptHtml,
    bodyHtml: card.bodyHtml,
    lists: [],
    // The pack is a snapshot without a scheduler: the detail page hides both.
    state: "",
    due: "",
    options: card.options,
    multi: card.multi,
    blanks: card.blanks,
    inlineBlank: card.inlineBlank,
    trueFalse: card.trueFalse,
    canAutoGrade: card.canAutoGrade,
    answerAvailable: true,
  };
}

function listItemOf(card: WebPackCard): WebCardListItem {
  return {
    id: card.id,
    deck: card.deck,
    kind: card.kind,
    tags: card.tags,
    preview: plain(card.promptHtml),
    state: "new",
    due: new Date().toISOString(),
    reps: 0,
    lapses: 0,
    suspended: false,
  };
}

/**
 * Build the backend for one payload.
 *
 * State is deliberately instance-local: the file is a snapshot, so "what the
 * person did in this session" lives here until it is exported, and the next
 * open starts from the same cards again.
 */
export function createStandaloneBackend(
  snapshot: OfflineSnapshot,
  options: { now?: () => number } = {},
): LocalBackend {
  const clock = options.now ?? (() => Date.now());
  standaloneActive = true;
  const pack: WebPack = snapshot.pack;
  const byId = new Map(pack.cards.map((card) => [card.id, card]));
  const answered = new Set<string>();
  const toggled = new Map<string, boolean>();
  const added: WebTask[] = [];

  function tasksNow(): WebTasks {
    const groups: WebTasks["groups"] = {
      overdue: [],
      today: [],
      upcoming: [],
      later: [],
      done: [],
    };
    const all = [...pack.tasks.groups.overdue, ...pack.tasks.groups.today, ...pack.tasks.groups.upcoming, ...pack.tasks.groups.later, ...pack.tasks.groups.done, ...added];
    for (const task of all) {
      const done = toggled.has(task.id) ? !!toggled.get(task.id) : task.done;
      const group: WebTask["group"] = done ? "done" : task.group === "done" ? "today" : task.group;
      groups[group].push({ ...task, done, doneToday: done });
    }
    return { available: pack.tasks.available, groups };
  }

  function answeredToday(): number {
    return readLog().reviews.length + pack.today.answered;
  }

  function dashboard(): WebDashboard {
    const extra = readLog().reviews.length;
    return {
      ...snapshot.dashboard,
      answeredToday: answeredToday(),
      today: {
        ...snapshot.dashboard.today,
        answered: snapshot.dashboard.today.answered + extra,
      },
    };
  }

  function state(): WebState {
    const data = dashboard();
    return {
      name: data.name,
      day: data.day,
      now: clock(),
      counts: data.counts,
      answeredToday: data.answeredToday,
      decks: data.decks,
      todoAvailable: data.todoAvailable,
      emptyDeck: data.emptyDeck,
    };
  }

  /** The cards of one list, in the list's own order, limited to the pack. */
  function listCards(listId: string): WebPackCard[] {
    // Payloads made before v0.20 have no membership: fall back to "no cards".
    const ids = (snapshot.listCards ?? {})[listId] ?? [];
    return ids.map((id) => byId.get(id)).filter((card): card is WebPackCard => !!card);
  }

  function queue(listId = ""): WebQueue {
    const source = listId ? listCards(listId) : pack.cards;
    const cards = source
      .filter((card) => !answered.has(card.id))
      .map((card) => ({ id: card.id, deck: card.deck, kind: card.kind, preview: plain(card.promptHtml) }));
    return { cards, counts: pack.counts };
  }

  function recent(limit: number): { entries: WebRecentEntry[] } {
    const entries = readLog().reviews
      .slice(-limit)
      .reverse()
      .map((event) => {
        const card = byId.get(event.cardId);
        return {
          cardId: event.cardId,
          deck: card?.deck ?? "",
          preview: card ? plain(card.promptHtml) : event.cardId,
          rating: event.rating,
          correct: event.rating >= 3,
          day: new Date(event.reviewedAt).toISOString().slice(0, 10),
          reviewedAt: new Date(event.reviewedAt).toISOString(),
          durationMs: event.durationMs,
        };
      });
    return { entries };
  }

  function recap(): WebRecap {
    const log = readLog();
    const reviews = log.reviews.length;
    const correct = log.reviews.filter((event) => event.rating >= 3).length;
    return {
      day: new Date(clock()).toISOString().slice(0, 10),
      reviews,
      uniqueCards: new Set(log.reviews.map((event) => event.cardId)).size,
      correct,
      accuracy: reviews ? correct / reviews : 0,
      newCards: reviews,
      minutes: Math.round(log.reviews.reduce((sum, event) => sum + event.durationMs, 0) / 60000),
      streak: 0,
      tasksDone: tasksNow().groups.done.length,
      tasksOpen: tasksNow().groups.overdue.length + tasksNow().groups.today.length,
      weakestDeck: null,
      wrong: [],
      lines: [
        "这是离线单页：做题和勾任务都会记在本机，联网后可以导回电脑。",
        "真题库以外的统计、AI 解释和卡列表管理要连上电脑。",
      ],
      generatedAt: clock(),
    };
  }

  function stats(): WebStats {
    return {
      heat: [],
      series: pack.series,
      buckets: { fog: 0, exploring: 0, solid: 0, autonomous: 0 },
      stability: [],
      forecast: [],
      facts: null,
    };
  }

  function grade(cardId: string, response: AnswerResponse): WebGradeResult {
    const card = byId.get(cardId);
    if (!card) throw new ApiError(404, "no_card", "离线单页里没有这张卡。");
    const result = judge(card.content, response, pack.rule);
    const ratios = card.kind === "blank" || card.kind === "short"
      ? ratioRuleFor(pack.rule, card.kind)
      : DEFAULT_RATIO_RULE;
    return {
      ...card.reveal,
      auto: result.correct !== null,
      correct: result.correct,
      ratio: result.ratio ?? null,
      items: result.items ?? [],
      suggestedRating: ratingForResult(result, pack.ratings, ratios),
      partial: false,
    };
  }

  function answer(input: WebAnswerInput): WebAnswerResult {
    const log = readLog();
    if (!log.reviews.some((event) => event.eventId === input.eventId)) {
      log.reviews.push({
        eventId: input.eventId,
        cardId: input.cardId,
        rating: input.rating,
        durationMs: input.durationMs,
        judgedBy: input.judgedBy ?? "self",
        response: input.response,
        override: !!input.override,
        reviewedAt: clock(),
      });
      writeLog(log);
    }
    answered.add(input.cardId);
    return {
      ok: true,
      cardId: input.cardId,
      state: "learning",
      due: new Date(clock() + 86400000).toISOString(),
      intervalDays: 1,
      reps: 1,
      lapses: input.rating === 1 ? 1 : 0,
      already: false,
    };
  }

  return {
    async request<T>(method: string, path: string, body?: unknown): Promise<T> {
      const { pathname, params } = splitPath(path);
      const verb = method.toUpperCase();
      const json = (value: unknown): T => value as T;

      if (verb === "GET" && pathname === "/api/state") return json(state());
      if (verb === "GET" && pathname === "/api/dashboard") return json(dashboard());
      if (verb === "GET" && pathname === "/api/queue") return json(queue(params.get("list") ?? ""));
      if (verb === "GET" && pathname.startsWith("/api/card/")) {
        const id = decodeURIComponent(pathname.slice("/api/card/".length));
        const card = byId.get(id);
        if (!card) throw new ApiError(404, "no_card", "离线单页里没有这张卡。");
        return json(viewOf(card));
      }
      if (verb === "POST" && pathname === "/api/reveal") {
        const card = byId.get(String((body as { cardId?: string } | undefined)?.cardId ?? ""));
        if (!card) throw new ApiError(404, "no_card", "离线单页里没有这张卡。");
        return json(card.reveal as WebReveal);
      }
      if (verb === "POST" && pathname === "/api/grade") {
        const input = (body ?? {}) as { cardId?: string; response?: AnswerResponse };
        if (!input.response) throw new ApiError(400, "bad_response", "缺少作答内容。");
        return json(grade(String(input.cardId ?? ""), input.response));
      }
      if (verb === "POST" && pathname === "/api/answer") return json(answer(body as WebAnswerInput));
      if (verb === "GET" && pathname === "/api/tasks") return json(tasksNow());
      if (verb === "POST" && pathname.startsWith("/api/tasks/") && pathname.endsWith("/toggle")) {
        const id = decodeURIComponent(pathname.slice("/api/tasks/".length, -"/toggle".length));
        const input = (body ?? {}) as { targetDone?: boolean; eventId?: string };
        toggled.set(id, !!input.targetDone);
        if (input.eventId) {
          const log = readLog();
          if (!log.tasks.some((event) => event.eventId === input.eventId)) {
            log.tasks.push({ eventId: input.eventId, taskId: id, targetDone: !!input.targetDone, at: clock() });
            writeLog(log);
          }
        }
        const result: WebToggleResult = { ok: true, id, done: !!input.targetDone, already: false };
        return json(result);
      }
      if (verb === "POST" && pathname === "/api/tasks") {
        const input = (body ?? {}) as { title?: string; due?: string; priority?: string; tags?: string[] };
        const title = String(input.title ?? "").trim();
        if (!title) throw new ApiError(400, "bad_title", "任务要有个名字。");
        const id = "offline-" + clock().toString(36);
        added.push({
          id,
          description: title.slice(0, 200),
          due: input.due ?? null,
          scheduled: null,
          priority: input.priority ?? null,
          recurrence: null,
          tags: Array.isArray(input.tags) ? input.tags : [],
          done: false,
          doneToday: false,
          cancelled: false,
          group: "today",
          depth: 0,
          parentId: null,
          file: "离线记录",
          line: 0,
        });
        return json({ ok: true, id, path: "离线记录", message: "离线时只记在本机，联网后导出即可。" });
      }
      if (verb === "GET" && pathname === "/api/stats") return json(stats());
      if (verb === "GET" && pathname === "/api/wrong") {
        // The pack carries no review history, so inventing "wrong" cards from
        // it would be a fabrication: say empty and let the page explain.
        return json({ entries: [], total: 0 });
      }
      if (verb === "GET" && pathname === "/api/cards") {
        const q = (params.get("q") ?? "").trim().toLowerCase();
        const deck = params.get("deck") ?? "";
        const kind = params.get("kind") ?? "";
        const tag = params.get("tag") ?? "";
        const list = params.get("list") ?? "";
        const offset = asNumber(params.get("offset"), 0);
        const limit = Math.min(asNumber(params.get("limit"), 50) || 50, 200);
        const source = list ? listCards(list) : pack.cards;
        const matched = source.filter((card) => {
          if (deck && card.deck !== deck) return false;
          if (kind && card.kind !== kind) return false;
          if (tag && !card.tags.includes(tag)) return false;
          if (!q) return true;
          return plain(card.promptHtml).toLowerCase().includes(q)
            || card.deck.toLowerCase().includes(q)
            || card.tags.some((item) => item.toLowerCase().includes(q));
        });
        const page: WebCardsPage = {
          total: matched.length,
          offset,
          limit,
          cards: matched.slice(offset, offset + limit).map(listItemOf),
        };
        return json(page);
      }
      if (verb === "GET" && pathname === "/api/lists") return json({ lists: snapshot.lists });
      if (verb === "GET" && pathname.startsWith("/api/lists/")) {
        const id = decodeURIComponent(pathname.slice("/api/lists/".length));
        const summary = snapshot.lists.find((item) => item.id === id);
        if (!summary) {
          throw new ApiError(404, "no_list", "离线单页里没有这个卡列表。");
        }
        const detail: WebListDetail = { ...summary, cards: listCards(id).map(listItemOf) };
        return json(detail);
      }
      if (verb === "POST" && pathname.startsWith("/api/lists/")) throw notOffline("管理卡列表");
      if (verb === "GET" && pathname === "/api/review/recent") {
        return json(recent(Math.min(asNumber(params.get("limit"), 10) || 10, 50)));
      }
      if (verb === "GET" && pathname === "/api/recap") return json(recap());
      if (verb === "GET" && pathname === "/api/logs") {
        const logs: WebLogs = { entries: [], nextSince: 0, total: 0 };
        return json(logs);
      }
      if (verb === "POST" && pathname === "/api/client-log") return json({ ok: true, accepted: 0 });
      if (verb === "GET" && pathname === "/api/ai/status") {
        const status: WebAiStatus = {
          available: false,
          provider: "none",
          label: "离线单页",
          message: "离线单页里没有模型密钥，AI 解释和复盘要连上电脑用。",
          actions: [],
          quota: { used: 0, limit: 0, day: new Date(clock()).toISOString().slice(0, 10) },
          secure: false,
          canEditKey: false,
          hasKey: false,
          model: "",
          baseUrl: "",
          probe: null,
        };
        return json(status);
      }
      if (verb === "POST" && pathname === "/api/ai/chat") throw notOffline("AI");
      if (verb === "GET" && pathname === "/api/pack") throw notOffline("下载离线包");
      throw new ApiError(404, "offline_route", "离线单页不支持这个功能。");
    },
  };
}
