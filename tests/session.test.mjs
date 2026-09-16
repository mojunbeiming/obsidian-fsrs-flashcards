import assert from "node:assert/strict";
import { test } from "node:test";
import { completeSessionCard, nextSessionCard, reshuffleSession, rewindSession, sessionRemaining, startSession } from "../.build/session.js";

const card = (id, extra = {}) => ({ id, suspended: false, orphaned: false, buriedDay: null, ...extra });

test("a session walks its order and skips unavailable cards", () => {
  const session = startSession({ kind: "list", label: "L", order: ["a", "b", "c"] });
  const cards = [card("a"), card("b", { suspended: true }), card("c")];
  assert.equal(nextSessionCard(session, cards, "2026-03-05"), "a");
  completeSessionCard(session, "a");
  assert.equal(nextSessionCard(session, cards, "2026-03-05"), "c");
  completeSessionCard(session, "c");
  assert.equal(nextSessionCard(session, cards, "2026-03-05"), null);
  assert.equal(sessionRemaining(session), 1); // b is skipped but still counted as not done
  assert.equal(session.lastId, "c");
});

test("undo rewinds the last completed card", () => {
  const session = startSession({ kind: "sprint", label: "W", order: ["a"] });
  completeSessionCard(session, "a");
  rewindSession(session, "a");
  assert.equal(session.done.has("a"), false);
  assert.equal(session.lastId, null);
});

test("a due session has no fixed order", () => {
  const session = startSession({ kind: "due", label: "T" });
  assert.equal(nextSessionCard(session, [card("a")], "2026-03-05"), null);
});

test("reshuffle is deterministic for one salt and changes with another", () => {
  const make = () => startSession({ kind: "list", label: "L", listId: "cl-1", order: ["a", "b", "c", "d", "e"] });
  const one = make();
  reshuffleSession(one, ["a", "b", "c", "d", "e"].map((id) => card(id)), 1);
  const two = make();
  reshuffleSession(two, ["a", "b", "c", "d", "e"].map((id) => card(id)), 1);
  assert.deepEqual(one.order, two.order);
  const three = make();
  reshuffleSession(three, ["a", "b", "c", "d", "e"].map((id) => card(id)), 2);
  assert.deepEqual([...three.order].sort(), ["a", "b", "c", "d", "e"]);
});