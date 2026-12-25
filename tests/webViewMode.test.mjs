/**
 * How a collection is drawn, and where that choice is remembered.
 *
 * The visible half of the feature is three buttons; the half that breaks is
 * everything around them -- an old stored value, a browser that refuses to
 * write localStorage (Safari private mode, a full quota), a surface key that
 * two pages share by accident. Those are asserted here, with a fake storage,
 * because the DOM half cannot tell you why the wall did not come back.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  VIEW_LABEL,
  VIEW_MODES,
  asViewMode,
  readView,
  saveView,
  viewClass,
  viewKey,
} from "../.build/web/client/lib/viewMode.js";

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const brokenStorage = {
  getItem() {
    throw new Error("SecurityError");
  },
  setItem() {
    throw new Error("QuotaExceededError");
  },
};

test("three modes, each with a Chinese label and a container class", () => {
  assert.deepEqual([...VIEW_MODES], ["list", "grid", "compact"]);
  assert.equal(VIEW_LABEL.list, "列表");
  assert.equal(VIEW_LABEL.grid, "卡片墙");
  assert.equal(VIEW_LABEL.compact, "紧凑");
  assert.equal(viewClass("grid"), "is-view-grid");
  assert.equal(viewClass("compact"), "is-view-compact");
});

test("an unknown or missing value reads as rows", () => {
  assert.equal(asViewMode(null), "list");
  assert.equal(asViewMode(undefined), "list");
  assert.equal(asViewMode(""), "list");
  assert.equal(asViewMode("wall"), "list");
  assert.equal(asViewMode("grid"), "grid");
  assert.equal(asViewMode("compact"), "compact");
});

test("each surface remembers its own choice", () => {
  assert.equal(viewKey("cards"), "sfc-view:cards");
  assert.equal(viewKey("lists"), "sfc-view:lists");
  const storage = fakeStorage();
  assert.equal(readView("cards", storage), "list");
  saveView("cards", "grid", storage);
  saveView("lists", "compact", storage);
  assert.equal(readView("cards", storage), "grid");
  assert.equal(readView("lists", storage), "compact");
  // A surface nobody touched is unaffected by its neighbours.
  assert.equal(readView("pack", storage), "list");
});

test("a stored value from an older build falls back instead of crashing", () => {
  const storage = fakeStorage({ "sfc-view:cards": "wall" });
  assert.equal(readView("cards", storage), "list");
});

test("storage that refuses to write is not an error, the session still works", () => {
  assert.equal(readView("cards", brokenStorage), "list");
  assert.doesNotThrow(() => saveView("cards", "grid", brokenStorage));
  assert.equal(readView("cards", null), "list");
  assert.doesNotThrow(() => saveView("cards", "grid", null));
});
