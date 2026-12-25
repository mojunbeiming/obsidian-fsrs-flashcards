/**
 * Which way a route change slides, and which pages count as "the same page".
 *
 * A detail page is one level below its list, so opening a card slides forward
 * and the back arrow slides the other way. Getting the table wrong is not a
 * crash: the app just animates backwards, which is exactly the kind of bug a
 * screenshot review misses.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { routeDepth, routeKey } from "../.build/web/client/lib/navMotion.js";

test("detail pages are below the list they came from", () => {
  assert.equal(routeDepth("home"), 0);
  assert.equal(routeDepth("cards"), 1);
  assert.equal(routeDepth("lists"), 1);
  assert.equal(routeDepth("list"), 2);
  assert.equal(routeDepth("card"), 2);
  assert.equal(routeDepth("task"), 2);
  assert.equal(routeDepth("pack"), 2);
});

test("an unknown route is treated as a top-level page, not a detail", () => {
  assert.equal(routeDepth("nonsense"), 1);
});

test("the scroll key is the route plus its parameters", () => {
  assert.equal(routeKey("cards", new URLSearchParams()), "cards");
  assert.equal(routeKey("card", new URLSearchParams("id=sp-001")), "card?id=sp-001");
  assert.notEqual(
    routeKey("cards", new URLSearchParams("list=l1")),
    routeKey("cards", new URLSearchParams("list=l2")),
    "two filters are two different pages for scroll purposes",
  );
});
