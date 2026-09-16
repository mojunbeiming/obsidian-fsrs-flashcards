/**
 * When a refresh may reuse the current card.
 *
 * The bug this pins down was not in the renderer: a background scan called
 * `refresh()`, which advanced the queue and cleared the answer the user was
 * halfway through. The decision is a pure predicate so it can be tested without
 * Obsidian, a DOM or a scan.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { answerInProgress, answerStarted, shouldKeepCard } from "../.build/reviewState.js";

const state = (overrides = {}) => ({
  verdict: null,
  revealed: false,
  reply: { kind: "none" },
  ...overrides,
});

test("only the none reply counts as untouched", () => {
  assert.equal(answerStarted({ kind: "none" }), false);
  assert.equal(answerStarted({ kind: "text" }), true);
  assert.equal(answerStarted({ kind: "choice" }), true);
  assert.equal(answerStarted({ kind: "boolean" }), true);
});

test("an untouched card is not in progress", () => {
  assert.equal(answerInProgress(state()), false);
  assert.equal(shouldKeepCard("card-1", true, state()), false);
});

test("any typed, picked, revealed or graded answer is in progress", () => {
  assert.equal(answerInProgress(state({ reply: { kind: "text" } })), true);
  assert.equal(answerInProgress(state({ reply: { kind: "choice" } })), true);
  assert.equal(answerInProgress(state({ reply: { kind: "boolean" } })), true);
  assert.equal(answerInProgress(state({ revealed: true })), true);
  assert.equal(answerInProgress(state({ verdict: { correct: true } })), true);
  assert.equal(answerInProgress(state({ verdict: { correct: false } })), true);
  // A self-graded card still has a verdict object, with correct: null.
  assert.equal(answerInProgress(state({ verdict: { correct: null } })), true);
});

test("a card that is gone can never be kept", () => {
  assert.equal(shouldKeepCard(null, true, state({ revealed: true })), false);
  assert.equal(shouldKeepCard("card-1", false, state({ revealed: true })), false);
  assert.equal(shouldKeepCard(null, false, state()), false);
});

test("an in-progress card that still exists is kept", () => {
  assert.equal(shouldKeepCard("card-1", true, state({ revealed: true })), true);
  assert.equal(shouldKeepCard("card-1", true, state({ reply: { kind: "text" } })), true);
  assert.equal(shouldKeepCard("card-1", true, state({ verdict: { correct: null } })), true);
});