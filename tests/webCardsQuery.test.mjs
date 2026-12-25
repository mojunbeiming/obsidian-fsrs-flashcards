/**
 * The card library's filter, without a browser.
 *
 * The bug this file exists for: every chip row could be turned on and never
 * off, so "全部牌组" was the only way back and on a phone it was off screen.
 * The rule is now one function, so it can be asserted instead of clicked.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EMPTY_CARDS_QUERY,
  activeFilterCount,
  cardsQueryHash,
  clearFilter,
  readCardsQuery,
  toggleChoice,
} from "../.build/web/client/lib/cardsQuery.js";

test("a chip that is already on turns off", () => {
  assert.equal(toggleChoice("国考::速算", "国考::速算"), "", "the same value clears");
  assert.equal(toggleChoice("", "国考::速算"), "国考::速算");
  assert.equal(toggleChoice("国考::速算", "国考::图形推理"), "国考::图形推理", "another value replaces it");
  assert.equal(toggleChoice("reps", "reps", ""), "");
});

test("the URL is read without inventing fields", () => {
  const query = readCardsQuery(new URLSearchParams("q=%E9%80%9F%E7%AE%97&deck=x&list=l1&offset=999"));
  assert.equal(query.q, "速算", "the query survives URL decoding");
  assert.equal(query.deck, "x");
  assert.equal(query.list, "l1");
  assert.equal(query.offset, 0, "paging is never taken from the URL");
  assert.deepEqual(readCardsQuery(new URLSearchParams()), EMPTY_CARDS_QUERY);
});

test("the hash keeps filters and drops paging", () => {
  const query = { ...EMPTY_CARDS_QUERY, q: "速算", list: "l1", offset: 100 };
  const hash = cardsQueryHash(query);
  assert.ok(hash.startsWith("#/cards?"), hash);
  assert.ok(hash.includes("q=%E9%80%9F%E7%AE%97"), hash);
  assert.ok(hash.includes("list=l1"), hash);
  assert.ok(!hash.includes("offset"), hash);
  assert.equal(cardsQueryHash(EMPTY_CARDS_QUERY), "#/cards", "no filter, no question mark");
  assert.ok(cardsQueryHash(EMPTY_CARDS_QUERY, { scope: "filter" }).includes("scope=filter"));
});

test("the count and the removals match what the summary bar shows", () => {
  const query = { ...EMPTY_CARDS_QUERY, q: "x", deck: "d", list: "l" };
  assert.equal(activeFilterCount(query), 3);
  assert.equal(activeFilterCount(EMPTY_CARDS_QUERY), 0);

  const cleared = clearFilter(query, "deck");
  assert.equal(cleared.deck, "");
  assert.equal(cleared.q, "x", "one dimension clears, the rest stays");
  assert.equal(cleared.list, "l");
});
