/**
 * The pomodoro's rules, with a clock we control.
 *
 * Every question a person asks about a timer is an edge case: can I set 40
 * minutes, does the fourth round really become a long break, does "today"
 * start again after midnight, and does saving settings shorten a round that is
 * already running. Twenty-five real minutes per assertion is not an option, so
 * the arithmetic is a pure module and the clock is a parameter.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_SETTINGS,
  clockText,
  dayOf,
  finishRound,
  freshState,
  minutesOf,
  normalizeSettings,
  parseState,
  reset,
  secondsLeft,
  switchMode,
  toggle,
  totalSeconds,
} from "../.build/web/client/ui/pomodoroState.js";

// 2026-11-20 09:00 local, written as a local Date so the test does not depend
// on the machine's zone.
const at = (year, month, day, hour = 9, minute = 0) => new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

test("lengths are clamped into what a person could mean", () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ focus: 40, short: 3, long: 20, longEvery: 4 }), {
    focus: 40,
    short: 3,
    long: 20,
    longEvery: 4,
  });
  assert.equal(normalizeSettings({ focus: 0 }).focus, 1, "a zero-minute focus is not a round");
  assert.equal(normalizeSettings({ focus: 999 }).focus, 90);
  assert.equal(normalizeSettings({ short: 0 }).short, 1);
  assert.equal(normalizeSettings({ long: 999 }).long, 60);
  assert.equal(normalizeSettings({ longEvery: 1 }).longEvery, 2, "a long break every round is not a cycle");
  assert.equal(normalizeSettings({ longEvery: 99 }).longEvery, 8);
  assert.equal(normalizeSettings({ focus: Number.NaN }).focus, 1);
});

test("a finished focus round starts the break it earned", () => {
  const settings = { focus: 25, short: 5, long: 15, longEvery: 4 };
  let state = { ...freshState(settings, at(2026, 11, 20)), running: true, endsAt: at(2026, 11, 20, 9, 25), left: 1500 };
  for (let round = 1; round <= 3; round += 1) {
    const done = finishRound(state, settings, at(2026, 11, 20, 9, 25));
    assert.equal(done.finished, "focus");
    assert.equal(done.longBreak, false, "round " + round + " is a short break");
    assert.equal(done.state.mode, "short");
    assert.equal(done.state.running, true, "a break nobody starts is a break nobody takes");
    assert.equal(done.state.done, round);
    assert.equal(secondsLeft(done.state, at(2026, 11, 20, 9, 25)), 300);
    // The short break finishes, back to a paused focus round.
    const back = finishRound(done.state, settings, at(2026, 11, 20, 9, 30));
    assert.equal(back.finished, "break");
    assert.equal(back.state.mode, "focus");
    assert.equal(back.state.running, false);
    assert.equal(secondsLeft(back.state, at(2026, 11, 20, 9, 30)), 1500);
    state = { ...back.state, running: true, endsAt: at(2026, 11, 20, 9, 55) };
  }
  const fourth = finishRound(state, settings, at(2026, 11, 20, 9, 55));
  assert.equal(fourth.longBreak, true, "the fourth round is the long one");
  assert.equal(fourth.state.mode, "long");
  assert.equal(fourth.state.cycles, 4);
  assert.equal(secondsLeft(fourth.state, at(2026, 11, 20, 9, 55)), 900);
  const afterLong = finishRound(fourth.state, settings, at(2026, 11, 20, 10, 10));
  assert.equal(afterLong.finished, "break");
  assert.equal(afterLong.state.mode, "focus", "the long break also ends into a paused focus round");
  const fifth = finishRound({ ...afterLong.state, running: true }, settings, at(2026, 11, 20, 10, 35));
  assert.equal(fifth.state.mode, "short", "after a long break the cycle starts over");
  assert.equal(fifth.state.cycles, 5);
});

test("a custom length is what the timer actually runs", () => {
  const settings = normalizeSettings({ focus: 40, short: 3, long: 20, longEvery: 2 });
  const state = freshState(settings, at(2026, 11, 20));
  assert.equal(minutesOf(settings, "focus"), 40);
  assert.equal(totalSeconds(state, settings), 2400);
  const started = toggle(state, settings, at(2026, 11, 20, 9, 0));
  assert.equal(started.endsAt, at(2026, 11, 20, 9, 40));
  assert.equal(secondsLeft(started, at(2026, 11, 20, 9, 10)), 1800);
  const paused = toggle(started, settings, at(2026, 11, 20, 9, 10));
  assert.equal(paused.running, false);
  assert.equal(paused.left, 1800, "pausing keeps the rest of the round");
  const resumed = toggle(paused, settings, at(2026, 11, 20, 9, 30));
  assert.equal(resumed.endsAt, at(2026, 11, 20, 10, 0));
});

test("pressing start on a finished round starts it again", () => {
  const settings = normalizeSettings(null);
  const spent = { ...freshState(settings, at(2026, 11, 20)), left: 0 };
  const started = toggle(spent, settings, at(2026, 11, 20, 9, 0));
  assert.equal(secondsLeft(started, at(2026, 11, 20, 9, 0)), 1500, "not a zero-second run");
});

test("reset and mode switch put the round back to its full length", () => {
  const settings = normalizeSettings({ focus: 40, short: 3, long: 20, longEvery: 4 });
  const running = toggle(freshState(settings, at(2026, 11, 20)), settings, at(2026, 11, 20, 9, 0));
  const cleared = reset(running, settings);
  assert.equal(cleared.running, false);
  assert.equal(cleared.left, 2400);
  const switched = switchMode(running, settings, "long");
  assert.equal(switched.mode, "long");
  assert.equal(switched.running, false, "switching abandons the round instead of carrying it over");
  assert.equal(switched.left, 1200);
});

test("a new day resets the count but not the settings", () => {
  const settings = normalizeSettings(null);
  const yesterday = JSON.stringify({
    mode: "focus",
    endsAt: 0,
    left: 1500,
    running: false,
    day: dayOf(at(2026, 11, 19)),
    done: 6,
    cycles: 2,
  });
  const parsed = parseState(yesterday, settings, at(2026, 11, 20));
  assert.equal(parsed.done, 0, "today starts at zero");
  assert.equal(parsed.day, dayOf(at(2026, 11, 20)));
  assert.equal(parsed.left, 1500, "the paused round survives the night");
  assert.equal(parseState(yesterday, settings, at(2026, 11, 19)).done, 6, "same day keeps the count");
});

test("an old or broken stored state falls back instead of throwing", () => {
  const settings = normalizeSettings(null);
  const now = at(2026, 11, 20);
  assert.equal(parseState(null, settings, now).mode, "focus");
  assert.equal(parseState("{", settings, now).left, 1500);
  // v0.16 wrote no cycles field; it must not poison the long-break rule.
  const legacy = parseState(JSON.stringify({ mode: "focus", left: 100, done: 2 }), settings, now);
  assert.equal(legacy.cycles, 0);
  assert.equal(legacy.running, false);
  const weird = parseState(JSON.stringify({ mode: "party", left: -5 }), settings, now);
  assert.equal(weird.mode, "focus");
  assert.equal(weird.left, 1500);
});

test("the clock text is padded minutes and seconds", () => {
  assert.equal(clockText(0), "00:00");
  assert.equal(clockText(65), "01:05");
  assert.equal(clockText(1500), "25:00");
});
