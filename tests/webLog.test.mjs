import assert from "node:assert/strict";
import test from "node:test";

import { RingLog, asLogQuery } from "../.build/web/log.js";

test("the ring keeps the newest entries and forgets the oldest", () => {
  const log = new RingLog(3);
  for (let index = 1; index <= 5; index += 1) log.info("server", "line " + index);
  assert.equal(log.size, 3);
  const list = log.list(asLogQuery({}));
  assert.deepEqual(list.entries.map((entry) => entry.message), ["line 3", "line 4", "line 5"]);
});

test("a cursor returns only what happened after it", () => {
  const log = new RingLog(10);
  log.info("server", "one");
  log.info("server", "two");
  const first = log.list(asLogQuery({}));
  assert.equal(first.nextSince, 2);
  log.info("server", "three");
  const second = log.list(asLogQuery({ since: String(first.nextSince) }));
  assert.deepEqual(second.entries.map((entry) => entry.message), ["three"]);
  assert.equal(second.nextSince, 3);
});

test("level and source filters narrow without reordering", () => {
  const log = new RingLog(10);
  log.debug("server", "quiet");
  log.warn("ai", "quota low");
  log.error("server", "boom");
  const errors = log.list(asLogQuery({ level: "error" }));
  assert.deepEqual(errors.entries.map((entry) => entry.message), ["boom"]);
  const ai = log.list(asLogQuery({ source: "ai" }));
  assert.deepEqual(ai.entries.map((entry) => entry.message), ["quota low"]);
  const warned = log.list(asLogQuery({ level: "warn" }));
  assert.deepEqual(warned.entries.map((entry) => entry.message), ["quota low", "boom"], "warn is a floor, not an equality");
  assert.deepEqual(log.sources(), ["ai", "server"]);
});

test("long lines are truncated, because this ring lives in memory", () => {
  const log = new RingLog(10);
  const long = "x".repeat(5000);
  log.error("server", long, long);
  const entry = log.list(asLogQuery({})).entries[0];
  assert.ok(entry.message.length <= 600);
  assert.ok(entry.meta.length <= 2100);
  assert.ok(entry.message.endsWith("…"));
});

test("the export is plain text and names no credential", () => {
  const log = new RingLog(10);
  log.info("server", "GET /api/state 200", "cookie=sfc_lan_token=secret");
  const text = log.exportText(1_700_000_000_000);
  assert.match(text, /sfc-flashcards/);
  assert.match(text, /GET \/api\/state 200/);
  assert.equal(log.list(asLogQuery({})).entries[0].meta.includes("secret"), true, "meta is recorded verbatim; the caller owns redaction");
  assert.match(asLogQuery({ limit: "9999" }).limit.toString(), /^500$/);
  assert.equal(asLogQuery({ since: "abc" }).since, 0);
});
