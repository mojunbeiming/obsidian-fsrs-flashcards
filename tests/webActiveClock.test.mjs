/**
 * Visibility time, not wall time.
 *
 * Review durations land in the vault's history, so the cases worth pinning are
 * the ones a person hits by accident: switching tabs, locking the phone, and
 * leaving the page open while making tea.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { createActiveClock } from "../.build/web/client/lib/activeClock.js";

test("a running clock counts elapsed time", () => {
  let now = 1_000;
  const clock = createActiveClock(() => now);
  clock.start();
  now = 4_000;
  assert.equal(clock.elapsed(), 3_000);
  assert.equal(clock.isRunning(), true);
});

test("pause freezes it and resume continues from the frozen value", () => {
  let now = 1_000;
  const clock = createActiveClock(() => now);
  clock.start();
  now = 3_500;
  clock.pause();
  now = 9_000;
  assert.equal(clock.elapsed(), 2_500, "hidden time is not review time");
  assert.equal(clock.isRunning(), false);
  now = 10_000;
  clock.resume();
  now = 12_000;
  assert.equal(clock.elapsed(), 4_500);
});

test("start resets a previous run; pausing an idle clock is a no-op", () => {
  let now = 1_000;
  const clock = createActiveClock(() => now);
  clock.start();
  now = 5_000;
  clock.pause();
  clock.start();
  now = 6_000;
  assert.equal(clock.elapsed(), 1_000);
  clock.pause();
  now = 20_000;
  clock.pause();
  assert.equal(clock.elapsed(), 1_000);
});

test("a clock that went backwards never reports negative time", () => {
  let now = 5_000;
  const clock = createActiveClock(() => now);
  clock.start();
  now = 4_000;
  assert.equal(clock.elapsed(), 0);
});
