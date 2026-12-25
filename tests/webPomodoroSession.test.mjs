/**
 * The shared timer: one state, one storage key, every view subscribed.
 *
 * The floating bubble and the focus bar must never diverge, so the assertions
 * here are about the single session: a round finishes once, persists, and tells
 * each listener which sentence to say.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  POMODORO_KEY,
  createPomodoroSession,
} from "../.build/web/client/lib/pomodoroSession.js";

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

const at = (minute) => new Date(2026, 10, 24, 9, minute, 0, 0).getTime();

test("a new session is a paused 25 minute focus round", () => {
  const store = memoryStore();
  const timer = createPomodoroSession(store, () => at(0));
  const snap = timer.snapshot();
  assert.equal(snap.state.mode, "focus");
  assert.equal(snap.state.running, false);
  assert.equal(snap.left, 1500);
  assert.equal(snap.total, 1500);
  assert.equal(snap.ratio, 0);
});

test("starting a round persists it and stopwatch snapshots move", () => {
  const store = memoryStore();
  let now = at(0);
  const timer = createPomodoroSession(store, () => now);
  timer.toggle();
  assert.equal(timer.snapshot().state.running, true);
  assert.ok(store.data.get(POMODORO_KEY));
  now = at(10);
  const snap = timer.snapshot();
  assert.equal(snap.left, 900);
  assert.equal(snap.ratio, 0.4);
  timer.pause();
  now = at(20);
  assert.equal(timer.snapshot().left, 900, "a pause does not keep draining");
});

test("a finished focus round starts its break, counts once, and notifies once", () => {
  const store = memoryStore();
  let now = at(0);
  const timer = createPomodoroSession(store, () => now);
  const events = [];
  timer.subscribe((event) => events.push(event));
  timer.toggle();
  now = at(25);
  assert.equal(timer.advance(), true);
  const snap = timer.snapshot();
  assert.equal(snap.state.mode, "short");
  assert.equal(snap.state.running, true);
  assert.equal(snap.state.done, 1);
  assert.equal(snap.left, 300);
  // Every state change repaints subscribers; only finished rounds carry an event.
  const finishes = events.filter(Boolean);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].kind, "focus-finished");
  assert.equal(finishes[0].longBreak, false);
  assert.equal(timer.advance(), false, "the same finish is not counted twice");
  assert.equal(timer.snapshot().state.done, 1);
});

test("the break finishes back into a paused focus round", () => {
  const store = memoryStore();
  let now = at(0);
  const timer = createPomodoroSession(store, () => now);
  const events = [];
  timer.subscribe((event) => events.push(event));
  timer.toggle();
  now = at(25);
  timer.advance();
  now = at(30);
  assert.equal(timer.advance(), true);
  assert.equal(timer.snapshot().state.mode, "focus");
  assert.equal(timer.snapshot().state.running, false);
  assert.equal(timer.snapshot().left, 1500);
  assert.equal(events.at(-1).kind, "break-finished");
});

test("settings apply to an idle round but never shorten a running one", () => {
  const store = memoryStore();
  let now = at(0);
  const timer = createPomodoroSession(store, () => now);
  timer.saveSettings({ focus: 40, short: 3, long: 20, longEvery: 2 });
  assert.equal(timer.snapshot().left, 2400);
  timer.toggle();
  now = at(5);
  timer.saveSettings({ focus: 10, short: 3, long: 20, longEvery: 2 });
  assert.equal(timer.snapshot().left, 2100, "the running round keeps its clock");
  assert.equal(timer.snapshot().settings.focus, 10);
});

test("a round that expired while the app was closed finishes on open", () => {
  const store = memoryStore({
    [POMODORO_KEY]: JSON.stringify({
      mode: "focus",
      endsAt: at(5),
      left: 1,
      running: true,
      day: "2026-11-24",
      done: 0,
      cycles: 0,
    }),
  });
  const timer = createPomodoroSession(store, () => at(6));
  const snap = timer.snapshot();
  assert.equal(snap.state.mode, "short");
  assert.equal(snap.state.running, true);
  assert.equal(snap.state.done, 1);
});

test("a heartbeat repaint reaches every view without changing the round", () => {
  const store = memoryStore();
  let now = at(0);
  const timer = createPomodoroSession(store, () => now);
  timer.toggle();
  now = at(1);
  let renders = 0;
  let finished = 0;
  timer.subscribe((event) => {
    renders += 1;
    if (event) finished += 1;
  });
  timer.notify();
  assert.equal(renders, 1, "the tick repaints each subscriber");
  assert.equal(finished, 0, "a plain tick is not a finished round");
  assert.equal(timer.snapshot().left, 1440, "the clock keeps moving");
});

test("unsubscribe stops delivery; a throwing listener cannot stop the timer", () => {
  const store = memoryStore();
  const timer = createPomodoroSession(store, () => at(0));
  let calls = 0;
  timer.subscribe(() => {
    throw new Error("view bug");
  });
  const off = timer.subscribe(() => {
    calls += 1;
  });
  timer.toggle();
  assert.equal(calls, 1);
  off();
  timer.toggle();
  assert.equal(calls, 1);
});
