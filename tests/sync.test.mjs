/**
 * What an offline phone is allowed to send back.
 *
 * Three failures would be silent and expensive, so each has a case here: an
 * event back-dated past the window (the schedule would jump), an out-of-order
 * batch (two answers to one card replay in the wrong sequence), and a retried
 * batch (the history doubles).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EMPTY_LEDGER,
  LEDGER_MAX_ENTRIES,
  MAX_AGE_MS,
  MAX_FUTURE_MS,
  asSyncTime,
  ledgerHas,
  ledgerSet,
  parseLedger,
  parseReviewEvents,
  parseTaskEvents,
  sortByTime,
} from "../.build/web/sync.js";

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);
const event = (overrides = {}) => ({
  eventId: "e1",
  cardId: "fr-001",
  rating: 3,
  durationMs: 1200,
  judgedBy: "auto",
  override: false,
  reviewedAt: NOW - 60_000,
  ...overrides,
});

test("a timestamp is accepted only inside the replay window", () => {
  assert.equal(asSyncTime(NOW, NOW), NOW);
  assert.equal(asSyncTime(new Date(NOW).toISOString(), NOW), NOW);
  assert.equal(asSyncTime(NOW + MAX_FUTURE_MS, NOW), NOW + MAX_FUTURE_MS);
  assert.equal(asSyncTime(NOW + MAX_FUTURE_MS + 1, NOW), null, "no future answers");
  assert.equal(asSyncTime(NOW - MAX_AGE_MS, NOW), NOW - MAX_AGE_MS);
  assert.equal(asSyncTime(NOW - MAX_AGE_MS - 1, NOW), null, "no back-dating past 30 days");
  assert.equal(asSyncTime("not a date", NOW), null);
  assert.equal(asSyncTime(null, NOW), null);
});

test("bad review rows are dropped, not allowed to fail the batch", () => {
  const { events, invalid } = parseReviewEvents([
    event(),
    event({ eventId: "e2", rating: 9 }),
    event({ eventId: "e3", cardId: "../../etc" }),
    event({ eventId: "e4", reviewedAt: NOW - MAX_AGE_MS - 1 }),
    event({ eventId: "bad id!" }),
    "not an object",
  ], NOW);
  assert.deepEqual(events.map((entry) => entry.eventId), ["e1"]);
  assert.equal(invalid.length, 5);
  assert.ok(invalid.every((entry) => entry.reason === "bad"));
});

test("a review keeps the phone's own timestamp and clamps the duration", () => {
  const { events } = parseReviewEvents([event({ durationMs: 99_999_999, response: "A" })], NOW);
  assert.equal(events[0].durationMs, 600_000);
  assert.equal(events[0].reviewedAt, NOW - 60_000);
  assert.equal(events[0].response, "A");
  assert.equal(events[0].override, false);
  const self = parseReviewEvents([event({ eventId: "e9", judgedBy: "self", override: true })], NOW).events[0];
  assert.equal(self.judgedBy, "self");
  assert.equal(self.override, true);
});

test("task events need an id, a target state and a time", () => {
  const { events, invalid } = parseTaskEvents([
    { eventId: "t1", taskId: "笔记/任务.md:12:ab", targetDone: true, at: NOW - 1000 },
    { eventId: "t2", taskId: "", targetDone: true, at: NOW },
    { eventId: "t3", taskId: "x", targetDone: "yes", at: NOW },
    { eventId: "t4", taskId: "x", targetDone: false },
  ], NOW);
  assert.deepEqual(events, [{ eventId: "t1", taskId: "笔记/任务.md:12:ab", targetDone: true, at: NOW - 1000 }]);
  assert.equal(invalid.length, 3);
});

test("a batch is replayed in the order the person actually answered", () => {
  const sorted = sortByTime([
    { time: 300, id: "late" },
    { time: 100, id: "first" },
    { time: 100, id: "second" },
    { time: 200, id: "middle" },
  ]);
  assert.deepEqual(sorted.map((entry) => entry.id), ["first", "second", "middle", "late"]);
});

test("the ledger remembers an event once and survives a corrupt file", () => {
  let file = EMPTY_LEDGER;
  assert.equal(ledgerHas(file, "e1"), false);
  file = ledgerSet(file, "e1", { at: NOW, kind: "review", result: "applied", ref: "fr-001" }, NOW);
  assert.equal(ledgerHas(file, "e1"), true);
  assert.deepEqual(parseLedger(JSON.parse(JSON.stringify(file))), file);

  assert.deepEqual(parseLedger(null), EMPTY_LEDGER);
  assert.deepEqual(parseLedger({ events: "nope" }), EMPTY_LEDGER);
  const salvaged = parseLedger({ events: { good: { at: NOW, kind: "task", result: "duplicate" }, "bad id": { at: NOW } } });
  assert.deepEqual(Object.keys(salvaged.events), ["good"]);
  assert.equal(salvaged.events.good.result, "duplicate");
});

test("the ledger drops entries older than the replay window", () => {
  const file = ledgerSet(EMPTY_LEDGER, "old", { at: NOW - MAX_AGE_MS - 1, kind: "review", result: "applied" }, NOW);
  assert.equal(ledgerHas(file, "old"), false);
  const kept = ledgerSet(EMPTY_LEDGER, "fresh", { at: NOW - 1000, kind: "review", result: "applied" }, NOW);
  assert.equal(ledgerHas(kept, "fresh"), true);
});

test("the ledger stays bounded even if every entry is fresh", () => {
  let file = EMPTY_LEDGER;
  for (let index = 0; index < LEDGER_MAX_ENTRIES + 50; index += 1) {
    file = ledgerSet(file, "e" + index, { at: NOW - index, kind: "review", result: "applied" }, NOW);
  }
  assert.equal(Object.keys(file.events).length, LEDGER_MAX_ENTRIES);
  assert.equal(ledgerHas(file, "e0"), true, "the newest survive");
  assert.equal(ledgerHas(file, "e" + (LEDGER_MAX_ENTRIES + 49)), false, "the oldest are dropped");
});
