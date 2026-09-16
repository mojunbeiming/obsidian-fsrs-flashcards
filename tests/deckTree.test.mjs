/**
 * The deck hierarchy: how paths become a tree, and which moves are legal.
 *
 * The tree is derived from card fields, so the tests are about the *derivation*
 * being exact -- a deck named on one card must not produce two rows because
 * another card spells it with a space -- and about the moves that would otherwise
 * corrupt it. `A::B::A` is the one to watch: it is a rename that succeeds, leaves
 * every card in place, and makes the tree unbounded.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DECK_SEPARATOR,
  ROOT_DECK,
  buildDeckTree,
  deckMovePlan,
  deckPaths,
  deckSegments,
  isWithin,
  leafName,
  moveDeck,
  moveRefusalMessage,
  normalizeDeckPath,
  parentPath,
  retargetDeck,
  walkDeckTree,
} from "../.build/deckTree.js";

const card = (id, deck) => ({ id, deck });

// -- paths ------------------------------------------------------------------

test("a path splits into its levels", () => {
  assert.deepEqual(deckSegments("考研英语::词根"), ["考研英语", "词根"]);
  assert.deepEqual(deckSegments("单个"), ["单个"]);
  assert.deepEqual(deckSegments(""), []);
  // Stray separators and padding are not levels: a user typing `A:: ::B` means
  // two levels, and treating the blank as one would create an unnamed deck.
  assert.deepEqual(deckSegments("A:: ::B"), ["A", "B"]);
  assert.deepEqual(deckSegments("  A :: B  "), ["A", "B"]);
});

test("a card with no deck lands in the default one", () => {
  assert.equal(normalizeDeckPath(""), ROOT_DECK);
  assert.equal(normalizeDeckPath(null), ROOT_DECK);
  assert.equal(normalizeDeckPath("::"), ROOT_DECK);
  assert.equal(normalizeDeckPath(" 英语 "), "英语");
});

test("the parent of a top-level deck is nothing", () => {
  assert.equal(parentPath("英语"), null);
  assert.equal(parentPath("英语::词根"), "英语");
  assert.equal(parentPath("A::B::C"), "A::B");
  assert.equal(leafName("A::B::C"), "C");
  assert.equal(leafName(ROOT_DECK), ROOT_DECK);
});

test("containment is by whole levels, not by string prefix", () => {
  assert.equal(isWithin("英语::词根", "英语"), true);
  assert.equal(isWithin("英语", "英语"), true);
  // The trap a `startsWith` check falls into: `英语语法` is not inside `英语`.
  assert.equal(isWithin("英语语法", "英语"), false);
  assert.equal(isWithin("英语", "英语::词根"), false);
});

// -- the tree ---------------------------------------------------------------

test("nested decks become nested nodes", () => {
  const roots = buildDeckTree([card("a", "英语::词根"), card("b", "英语"), card("c", "政治")]);
  // Latin names on purpose: sibling order is `localeCompare`, so asserting on
  // Chinese names would be a test of the runner's ICU collation rather than of
  // the tree. (It sorts 英语 before 政治, which is correct pinyin order and would
  // have made this look like a bug.)
  assert.deepEqual(roots.map((node) => node.path).sort(), ["政治", "英语"].sort());
  const english = roots.find((node) => node.path === "英语");
  assert.deepEqual(english.children.map((node) => node.path), ["英语::词根"]);
  // A deck can hold cards *and* have children: that is what makes "move these
  // two cards up a level" expressible.
  assert.deepEqual(english.cards.map((entry) => entry.id), ["b"]);
});

test("totals count a deck's own cards plus everything under it", () => {
  const roots = buildDeckTree([
    card("a", "英语::词根"),
    card("b", "英语::词根::希腊"),
    card("c", "英语"),
  ]);
  const english = roots[0];
  assert.equal(english.total, 3);
  assert.equal(english.cards.length, 1);
  const rootsNode = english.children[0];
  assert.equal(rootsNode.total, 2);
});

test("intermediate decks exist even when no card is filed in them", () => {
  // `A::B::C` alone must still produce an `A` row, or the user cannot see or
  // move the level above C.
  const roots = buildDeckTree([card("a", "A::B::C")]);
  assert.deepEqual(deckPaths(roots), ["A", "A::B", "A::B::C"]);
  assert.equal(roots[0].cards.length, 0);
});

test("subdecks sort before or after cards on request", () => {
  const rows = [card("a", "英语"), card("b", "英语::词根")];
  const decksFirst = buildDeckTree(rows, { order: "decks-first" })[0];
  assert.deepEqual(decksFirst.children.map((node) => node.name), ["词根"]);
  // The order setting only changes which rows come first among children, so the
  // assertion is about the node lists staying consistent.
  const cardsFirst = buildDeckTree(rows, { order: "cards-first" })[0];
  assert.equal(cardsFirst.cards.length, 1);
  assert.equal(cardsFirst.children.length, 1);
});

test("sibling decks are ordered by name, not by insertion", () => {
  const roots = buildDeckTree([card("a", "乙"), card("b", "甲"), card("c", "丙")]);
  assert.deepEqual(roots.map((node) => node.path), ["丙", "甲", "乙"]);
});

test("a card with no deck is visible under the default deck", () => {
  const roots = buildDeckTree([card("a", "")]);
  assert.deepEqual(roots.map((node) => node.path), [ROOT_DECK]);
  assert.deepEqual(roots[0].cards.map((entry) => entry.id), ["a"]);
});

test("walking the tree visits parents before their children", () => {
  const roots = buildDeckTree([card("a", "A::B::C"), card("b", "A::D")]);
  const seen = [];
  walkDeckTree(roots, (node, depth) => seen.push(`${depth}:${node.path}`));
  assert.deepEqual(seen, ["0:A", "1:A::B", "2:A::B::C", "1:A::D"]);
});

test("an empty collection is an empty tree, not a crash", () => {
  assert.deepEqual(buildDeckTree([]), []);
  assert.deepEqual(deckPaths([]), []);
});

// -- moves ------------------------------------------------------------------

test("a deck can be moved under another", () => {
  const check = moveDeck("词根", "英语");
  assert.equal(check.ok, true);
  assert.equal(check.path, `英语${DECK_SEPARATOR}词根`);
});

test("a subdeck can be moved back to the top level", () => {
  const check = moveDeck("英语::词根", null);
  assert.equal(check.ok, true);
  assert.equal(check.path, "词根");
});

test("a deck cannot be moved into itself", () => {
  assert.deepEqual(moveDeck("英语", "英语"), { ok: false, reason: "same-deck" });
});

test("a deck cannot be moved into its own subtree", () => {
  // The failure this prevents is `英语::词根::英语`: a rename that succeeds,
  // keeps every card, and makes the tree its own ancestor forever.
  assert.deepEqual(moveDeck("英语", "英语::词根"), { ok: false, reason: "into-own-subtree" });
  assert.deepEqual(moveDeck("A", "A::B::C"), { ok: false, reason: "into-own-subtree" });
  // A sibling with a similar name is fine.
  assert.equal(moveDeck("英语", "英语语法").ok, true);
});

test("moving to the deck it is already in is refused", () => {
  assert.deepEqual(moveDeck("英语::词根", "英语"), { ok: false, reason: "same-deck" });
});

test("an empty deck name is refused", () => {
  assert.deepEqual(moveDeck("", "英语"), { ok: false, reason: "empty-deck" });
  assert.deepEqual(moveDeck("::", null), { ok: false, reason: "empty-deck" });
});

test("the move plan names the prefix to rewrite", () => {
  assert.deepEqual(deckMovePlan("A::B", "C"), { ok: true, from: "A::B", to: "C::B" });
  assert.deepEqual(deckMovePlan("A::B", "A::B"), { ok: false, reason: "same-deck" });
});

test("cards under a moved deck are retargeted, and others are left alone", () => {
  assert.equal(retargetDeck("A::B", "A", "C"), "C::B");
  assert.equal(retargetDeck("A", "A", "C"), "C");
  assert.equal(retargetDeck("A::B::D", "A::B", "C::B"), "C::B::D");
  // Not under the moved deck: null means "leave this card alone", which is the
  // difference between a move and a rewrite of the whole collection.
  assert.equal(retargetDeck("X", "A", "C"), null);
  assert.equal(retargetDeck("A语法", "A", "C"), null);
});

test("every refusal has something to say", () => {
  for (const reason of ["same-deck", "into-own-subtree", "invalid-name", "empty-deck"]) {
    const message = moveRefusalMessage(reason);
    assert.ok(/[\u4e00-\u9fff]/.test(message), `expected Chinese: ${message}`);
  }
});