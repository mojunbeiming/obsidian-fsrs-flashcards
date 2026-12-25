/**
 * The single file's backend, driven the way the pages drive it.
 *
 * The whole trick of the offline page is that nothing above the API knows the
 * network is gone: the review loop still calls grade() then answer(), the task
 * board still calls toggle(). If this object answers those wrongly the person
 * gets a wrong grade or a task tick that vanishes, and neither shows an error.
 * A localStorage shim is the only thing borrowed from the browser.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  OFFLINE_EVENTS_KEY,
} from "../.build/web/offline.js";
import {
  createStandaloneBackend,
  offlineEventCount,
  offlineEvents,
} from "../.build/web/client/offline/standalone.js";

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

globalThis.localStorage = new MemoryStorage();

const NOW = new Date(2026, 10, 20, 9, 0, 0).getTime();

function task(id, overrides = {}) {
  return {
    id,
    description: "任务 " + id,
    due: null,
    scheduled: null,
    priority: "high",
    recurrence: null,
    tags: [],
    done: false,
    doneToday: false,
    cancelled: false,
    group: "today",
    depth: 0,
    parentId: null,
    file: "任务板.md",
    line: 1,
    ...overrides,
  };
}

function card(id, overrides = {}) {
  return {
    id,
    deck: "国考::速算",
    kind: "choice",
    tags: ["速算"],
    position: null,
    content: {
      kind: "choice",
      promptSource: "",
      promptInline: "1+1=?",
      template: "",
      answer: "A",
      options: [
        { text: "2", correct: true },
        { text: "3", correct: false },
        { text: "4", correct: false },
        { text: "5", correct: false },
      ],
      multi: false,
      blanks: null,
      tf: null,
      keyPoints: [],
      explanation: "一加一等于二。",
      body: "",
      custom: "",
    },
    promptHtml: "<p>1+1=?</p>",
    bodyHtml: "",
    options: [{ text: "2" }, { text: "3" }, { text: "4" }, { text: "5" }],
    multi: false,
    blanks: null,
    inlineBlank: null,
    trueFalse: null,
    canAutoGrade: true,
    reveal: { answerHtml: "<p>A</p>", explanationHtml: "<p>一加一等于二。</p>", extraHtml: "" },
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    pack: {
      packId: "p1",
      rule: { correctRating: 4, wrongRating: 1, choicePartialCredit: false },
      ratios: {
        blank: { easyRatio: 0.9, goodRatio: 0.6, hardRatio: 0.2 },
        short: { easyRatio: 0.9, goodRatio: 0.6, hardRatio: 0.2 },
      },
      ratings: { correctRating: 4, wrongRating: 1 },
      counts: { new: 2, learning: 0, review: 0, total: 2 },
      today: { due: 2, answered: 1, goal: 30 },
      series: [{ day: "2026-11-20", answered: 1 }],
      decks: [],
      cards: [card("c1"), card("c2", { promptHtml: "<p>2+2=?</p>" })],
      tasks: {
        available: true,
        groups: { overdue: [], today: [task("t1"), task("t2")], upcoming: [], later: [], done: [] },
      },
      assets: [],
      estimatedBytes: 1024,
      ...overrides.pack,
    },
    dashboard: {
      name: "kaogong",
      day: "2026-11-20",
      now: NOW,
      counts: { new: 2, learning: 0, review: 0, total: 2 },
      answeredToday: 1,
      decks: [],
      todoAvailable: true,
      emptyDeck: false,
      today: { due: 2, answered: 1, goal: 30 },
      streak: 3,
      accuracy50: 0.88,
      consolidation: 12,
      series: [],
      forecast: [],
      progress: { done: 1, total: 2 },
      wrongCount: 0,
      serverVersion: "0.18.0",
    },
    lists: [{ id: "l1", name: "首轮", count: 2, order: "manual", scope: "all", pinned: false, practice: false }],
    // Membership is carried so an offline pack can still be studied list by list.
    listCards: { l1: ["c2", "c1"] },
    skippedAssets: 0,
    generatedAt: NOW,
    ...overrides,
  };
}

function backend(overrides = {}) {
  localStorage.clear();
  return createStandaloneBackend(snapshot(overrides), { now: () => NOW });
}

test("the queue is the cards in the file, minus what was answered", async () => {
  const api = backend();
  const queue = await api.request("GET", "/api/queue");
  assert.equal(queue.cards.length, 2);
  await api.request("POST", "/api/answer", {
    eventId: "e1",
    cardId: "c1",
    rating: 3,
    durationMs: 4000,
    judgedBy: "auto",
    response: "A",
    override: false,
  });
  const after = await api.request("GET", "/api/queue");
  assert.deepEqual(after.cards.map((entry) => entry.id), ["c2"]);
});

test("grading uses the same judge as the server", async () => {
  const api = backend();
  const right = await api.request("POST", "/api/grade", {
    cardId: "c1",
    response: { kind: "choice", selected: [0] },
  });
  assert.equal(right.correct, true);
  assert.equal(right.auto, true);
  assert.ok(right.suggestedRating >= 3, "a correct answer is not suggested as forgotten");
  const wrong = await api.request("POST", "/api/grade", {
    cardId: "c1",
    response: { kind: "choice", selected: [1] },
  });
  assert.equal(wrong.correct, false);
  assert.equal(wrong.ratio, 0);
  assert.equal(wrong.items.length, 4, "the answer view can show what each option was");
  await assert.rejects(
    () => api.request("POST", "/api/grade", { cardId: "nope", response: { kind: "choice", selected: [0] } }),
    (error) => error.status === 404,
  );
});

test("answering writes one event per eventId and is idempotent", async () => {
  const api = backend();
  const input = { eventId: "e1", cardId: "c1", rating: 3, durationMs: 1000, judgedBy: "self", override: false };
  await api.request("POST", "/api/answer", input);
  await api.request("POST", "/api/answer", input);
  assert.equal(offlineEventCount(), 1, "a double tap is one review, not two");
  assert.equal(offlineEvents().reviews[0].reviewedAt, NOW);
});

test("the dashboard counts what this file did on top of the snapshot", async () => {
  const api = backend();
  const before = await api.request("GET", "/api/dashboard");
  assert.equal(before.answeredToday, 1);
  await api.request("POST", "/api/answer", { eventId: "e1", cardId: "c1", rating: 3, durationMs: 0, judgedBy: "self", override: false });
  const after = await api.request("GET", "/api/dashboard");
  assert.equal(after.answeredToday, 2);
  assert.equal(after.today.answered, 2);
  assert.equal(after.streak, 3, "the rest of the snapshot is carried through untouched");
});

test("ticking a task moves it without losing the rest of the board", async () => {
  const api = backend();
  const result = await api.request("POST", "/api/tasks/t1/toggle", { targetDone: true, eventId: "te1" });
  assert.equal(result.done, true);
  const groups = await api.request("GET", "/api/tasks");
  assert.deepEqual(groups.groups.done.map((entry) => entry.id), ["t1"]);
  assert.deepEqual(groups.groups.today.map((entry) => entry.id), ["t2"]);
  const back = await api.request("POST", "/api/tasks/t1/toggle", { targetDone: false, eventId: "te2" });
  assert.equal(back.done, false);
  assert.deepEqual((await api.request("GET", "/api/tasks")).groups.today.map((entry) => entry.id), ["t1", "t2"]);
  assert.equal(offlineEvents().tasks.length, 2);
});

test("a task added offline is listed and counted", async () => {
  const api = backend();
  const added = await api.request("POST", "/api/tasks", { title: "复盘资料分析第 3 讲" });
  assert.equal(added.ok, true);
  const groups = await api.request("GET", "/api/tasks");
  assert.ok(groups.groups.today.some((entry) => entry.description === "复盘资料分析第 3 讲"));
  await assert.rejects(() => api.request("POST", "/api/tasks", { title: "  " }), (error) => error.status === 400);
});

test("the card library searches and pages within the file", async () => {
  const api = backend();
  const page = await api.request("GET", "/api/cards?q=2%2B2&limit=10");
  assert.equal(page.total, 1);
  assert.equal(page.cards[0].id, "c2");
  assert.equal(page.cards[0].state, "new");
  const byDeck = await api.request("GET", "/api/cards?deck=" + encodeURIComponent("国考::速算"));
  assert.equal(byDeck.total, 2);
  const none = await api.request("GET", "/api/cards?deck=" + encodeURIComponent("别的牌组"));
  assert.equal(none.total, 0);
});

test("lists are carried in the file but can only be read there", async () => {
  const api = backend();
  const lists = await api.request("GET", "/api/lists");
  assert.equal(lists.lists.length, 1);

  const detail = await api.request("GET", "/api/lists/l1");
  assert.equal(detail.id, "l1");
  assert.deepEqual(detail.cards.map((entry) => entry.id), ["c2", "c1"], "the list keeps its own order");

  const filtered = await api.request("GET", "/api/cards?list=l1");
  assert.equal(filtered.total, 2);
  assert.equal(filtered.cards[0].id, "c2", "the library follows the list order too");

  const queue = await api.request("GET", "/api/queue?list=l1");
  assert.deepEqual(queue.cards.map((entry) => entry.id), ["c2", "c1"]);

  await assert.rejects(
    () => api.request("GET", "/api/lists/nope"),
    (error) => error.status === 404,
  );
  await assert.rejects(
    () => api.request("POST", "/api/lists/create", { name: "x" }),
    (error) => error.code === "offline_only",
  );
});

test("what needs the computer refuses clearly rather than half working", async () => {
  const api = backend();
  await assert.rejects(() => api.request("POST", "/api/ai/chat", { action: "explain" }), (error) => error.code === "offline_only");
  await assert.rejects(() => api.request("GET", "/api/pack?scope=all"), (error) => error.code === "offline_only");
  await assert.rejects(() => api.request("GET", "/api/nonsense"), (error) => error.status === 404);
  const ai = await api.request("GET", "/api/ai/status");
  assert.equal(ai.available, false);
  assert.equal(ai.provider, "none");
  const wrong = await api.request("GET", "/api/wrong");
  assert.deepEqual(wrong.entries, [], "wrong cards are not invented from a pack");
  const stats = await api.request("GET", "/api/stats?days=14");
  assert.deepEqual(stats.heat, []);
  assert.equal(stats.facts, null);
});

test("recent reviews read back by card, newest first", async () => {
  const api = backend();
  await api.request("POST", "/api/answer", { eventId: "e1", cardId: "c1", rating: 3, durationMs: 2000, judgedBy: "self", override: false });
  await api.request("POST", "/api/answer", { eventId: "e2", cardId: "c2", rating: 1, durationMs: 3000, judgedBy: "self", override: false });
  const recent = await api.request("GET", "/api/review/recent?limit=10");
  assert.deepEqual(recent.entries.map((entry) => entry.cardId), ["c2", "c1"]);
  assert.equal(recent.entries[1].correct, true);
  assert.equal(recent.entries[0].correct, false);
  assert.equal(recent.entries[0].preview, "2+2=?");
});

test("the export is exactly what the desktop import expects", async () => {
  const api = backend();
  await api.request("POST", "/api/answer", { eventId: "e1", cardId: "c1", rating: 3, durationMs: 0, judgedBy: "auto", override: false, response: "A" });
  await api.request("POST", "/api/tasks/t1/toggle", { targetDone: true, eventId: "te1" });
  const log = offlineEvents();
  assert.equal(log.reviews.length, 1);
  assert.equal(log.tasks.length, 1);
  assert.equal(log.reviews[0].judgedBy, "auto");
  assert.equal(log.reviews[0].response, "A");
  assert.equal(log.tasks[0].targetDone, true);
  assert.ok(localStorage.getItem(OFFLINE_EVENTS_KEY).includes("e1"), "the log is on disk, not only in memory");
});
