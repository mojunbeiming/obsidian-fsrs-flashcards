/**
 * The focus preference: one habit, two ways to override it.
 *
 * The URL wins for a visit because bookmarks and links from the AI page need to
 * land in the mode they asked for; the stored choice is what the next plain
 * visit opens with.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FOCUS_KEY,
  focusFromParams,
  readFocus,
  restShowsBreak,
  writeFocus,
} from "../.build/web/client/lib/focusMode.js";

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

test("focus=1 and focus=0 override the stored habit", () => {
  assert.equal(focusFromParams(new URLSearchParams("focus=1")), true);
  assert.equal(focusFromParams(new URLSearchParams("focus=0")), false);
  assert.equal(focusFromParams(new URLSearchParams("focus=on")), true);
  assert.equal(focusFromParams(new URLSearchParams("focus=off")), false);
  assert.equal(focusFromParams(new URLSearchParams("deck=国考")), null);
  assert.equal(focusFromParams(new URLSearchParams("focus=maybe")), null);
});

test("the stored choice defaults to off and survives a round trip", () => {
  const store = memoryStore();
  assert.equal(readFocus(store), false);
  writeFocus(true, store);
  assert.equal(store.data.get(FOCUS_KEY), "on");
  assert.equal(readFocus(store), true);
  writeFocus(false, store);
  assert.equal(readFocus(store), false);
});

test("only a running break may take over the review page", () => {
  assert.equal(restShowsBreak(true, "short", true), true);
  assert.equal(restShowsBreak(true, "long", true), true);
  assert.equal(restShowsBreak(true, "short", false), false, "a paused break must not swallow the page");
  assert.equal(restShowsBreak(true, "focus", true), false);
  assert.equal(restShowsBreak(false, "short", true), false);
});

test("unreadable or refusing storage falls back to off instead of throwing", () => {
  const throwing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
  };
  assert.equal(readFocus(throwing), false);
  assert.doesNotThrow(() => writeFocus(true, throwing));
  assert.equal(readFocus(null), false);
  assert.doesNotThrow(() => writeFocus(true, null));
});
