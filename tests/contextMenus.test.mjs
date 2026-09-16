/**
 * The right-click menus: structure per module, and when an event is ours.
 *
 * The menus are data, so what they contain and how they grey out is testable
 * without Obsidian. `detectSurface` is testable with fake elements because it
 * only ever asks two questions -- `contains` and `closest` -- which is also the
 * reason it cannot accidentally swallow Obsidian's own menu.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { detectSurface, menuFor } from "../.build/contextMenus.js";

const actions = (surface, input) => menuFor(surface, input).map((entry) => entry.action);

test("each module gets its own menu, not one global list", () => {
  const library = actions("library-card", { card: { id: "c1", suspended: false, hasLinks: true, hasFile: true } });
  const review = actions("review-card", { card: { id: "c1", suspended: false, hasLinks: true, hasFile: true } });
  const blank = actions("library-blank");
  const deck = actions("library-deck", { deck: { path: "甲", hasCards: true, childCount: 0, canResetOrder: false } });
  for (const list of [library, review, blank, deck]) assert.ok(list.length > 2);
  assert.notDeepEqual(library, review);
  assert.notDeepEqual(library, blank);
  assert.notDeepEqual(library, deck);
});

test("a library card menu offers study, edit, AI and delete in groups", () => {
  const entries = menuFor("library-card", {
    card: { id: "c1", suspended: false, hasLinks: true, hasFile: true },
  });
  assert.deepEqual(
    entries.map((entry) => entry.action),
    [
      "study", "restudy", "edit",
      "link", "unlink", "source", "filter-deck",
      "move-deck", "tags",
      "suspend", "bury",
      "ai-explain", "ai-keypoints", "ai-memory",
      "copy-id", "copy-prompt",
      "delete-marker", "delete",
    ],
  );
  for (let index = 1; index < entries.length; index += 1) {
    assert.ok(entries[index].group >= entries[index - 1].group);
  }
  assert.equal(entries.find((entry) => entry.action === "unlink").disabled, false);
  assert.equal(entries.find((entry) => entry.action === "suspend").title, "暂停");
  // Deleting the marker is offered only when this card is the last one using it.
  assert.equal(entries.find((entry) => entry.action === "delete-marker").disabled, true);

  const last = menuFor("library-card", {
    card: { id: "c1", suspended: false, hasLinks: true, hasFile: true, lastOnBlock: true },
  });
  assert.equal(last.find((entry) => entry.action === "delete-marker").disabled, false);
});

test("AI key-point generation is offered only for essay cards", () => {
  const recall = menuFor("library-card", {
    card: { id: "c1", suspended: false, hasLinks: false, hasFile: true, questionKind: "recall" },
  });
  assert.equal(recall.find((entry) => entry.action === "ai-keypoints").disabled, true);
  assert.equal(recall.find((entry) => entry.action === "ai-explain").disabled, undefined);

  const essay = menuFor("library-card", {
    card: { id: "c2", suspended: false, hasLinks: false, hasFile: true, questionKind: "essay" },
  });
  assert.equal(essay.find((entry) => entry.action === "ai-keypoints").disabled, false);
});
test("unavailable actions are disabled data, not click-time errors", () => {
  const card = menuFor("library-card", {
    card: { id: "c1", suspended: true, hasLinks: false, hasFile: false },
  });
  assert.equal(card.find((entry) => entry.action === "unlink").disabled, true);
  assert.equal(card.find((entry) => entry.action === "delete-marker").disabled, true);
  assert.equal(card.find((entry) => entry.action === "source").disabled, true);
  assert.equal(card.find((entry) => entry.action === "suspend").title, "恢复");

  const deck = menuFor("library-deck", {
    deck: { path: "甲", hasCards: false, childCount: 0, canResetOrder: false },
  });
  assert.equal(deck.find((entry) => entry.action === "reset-order").disabled, true);
  assert.equal(deck.find((entry) => entry.action === "delete-empty-deck").disabled, false);
});

test("review menus differ above and below the card", () => {
  const card = menuFor("review-card", {
    card: { id: "c1", suspended: false, hasLinks: false, hasFile: true },
    canReveal: false,
  });
  assert.equal(card.find((entry) => entry.action === "reveal").disabled, true);
  assert.ok(card.some((entry) => entry.action === "undo"));
  const blank = menuFor("review-blank", { randomOrder: false });
  assert.equal(blank.find((entry) => entry.action === "shuffle").disabled, true);
});

// -- detectSurface ------------------------------------------------------------

const inputSelector = "input, textarea, select, [contenteditable='true']";

function element({ closestMap = {}, matches = [] } = {}) {
  return {
    closest(selector) {
      if (matches.includes(selector)) return this;
      return closestMap[selector] ?? null;
    },
  };
}

function surfaceFor(target, { contains = true } = {}) {
  const root = { contains: () => contains };
  return detectSurface(target, root);
}

test("inputs and row action buttons keep their native menu", () => {
  const input = element({ matches: [inputSelector] });
  assert.equal(surfaceFor(input), null);
  const actions = element({ matches: [".sfc-row-actions"] });
  assert.equal(surfaceFor(actions), null);
});

test("each row type is recognised by its data attribute", () => {
  const card = { dataset: { cardId: "c1" } };
  const deck = { dataset: { deckPath: "甲/乙" } };
  const wrong = { dataset: { wrongId: "c2" } };
  const block = { dataset: { blockCardId: "c3" } };
  const review = { dataset: { reviewCardId: "c4" } };
  assert.deepEqual(surfaceFor(element({ closestMap: { "[data-card-id]": card } })), {
    kind: "library-card",
    id: "c1",
  });
  assert.deepEqual(surfaceFor(element({ closestMap: { "[data-deck-path]": deck } })), {
    kind: "library-deck",
    id: "甲/乙",
  });
  assert.deepEqual(surfaceFor(element({ closestMap: { "[data-wrong-id]": wrong } })), {
    kind: "wrong-row",
    id: "c2",
  });
  assert.deepEqual(surfaceFor(element({ closestMap: { "[data-block-card-id]": block } })), {
    kind: "block-card",
    id: "c3",
  });
  assert.deepEqual(surfaceFor(element({ closestMap: { "[data-review-card-id]": review } })), {
    kind: "review-card",
    id: "c4",
  });
});

test("a blank area falls back by tab, and outside the pane is not ours", () => {
  const library = element({ closestMap: { "[data-tab]": { dataset: { tab: "library" } } } });
  assert.deepEqual(surfaceFor(library), { kind: "library-blank" });
  const review = element({ closestMap: { "[data-tab]": { dataset: { tab: "review" } } } });
  assert.deepEqual(surfaceFor(review), { kind: "review-blank" });
  assert.equal(surfaceFor(element(), { contains: false }), null);
  const studio = element({ closestMap: { "[data-tab]": { dataset: { tab: "studio" } } } });
  assert.equal(surfaceFor(studio), null);
  assert.equal(surfaceFor(element()), null);
});

test("a nested card row wins over the blank pane behind it", () => {
  const card = { dataset: { cardId: "c1" } };
  const target = element({
    closestMap: { "[data-card-id]": card, "[data-tab]": { dataset: { tab: "library" } } },
  });
  assert.equal(surfaceFor(target).kind, "library-card");
});