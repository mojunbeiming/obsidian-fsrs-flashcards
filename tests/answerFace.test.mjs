/**
 * The answer face, which the desktop pane and the phone page must share.
 *
 * These cases are the kinds: each one answers a different way, and a kind that
 * silently answers with an empty string is the bug this module exists to stop.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { answerBodyText, correctAnswerText } from "../.build/answerFace.js";

const card = (content) => ({ id: "c1", deck: "d", file: "n.md", content });

test("correctAnswerText answers every mechanical kind", () => {
  assert.equal(correctAnswerText(card({ kind: "blank", promptSource: "inline", blanks: [{ answers: ["甲", "A"] }, { answers: ["乙"] }] })), "甲 / A / 乙");
  assert.equal(correctAnswerText(card({ kind: "choice", promptSource: "inline", options: [{ text: "x", correct: true }, { text: "y", correct: false }, { text: "z", correct: true }] })), "AC");
  assert.equal(correctAnswerText(card({ kind: "truefalse", promptSource: "inline", tf: true })), "真");
  assert.equal(correctAnswerText(card({ kind: "truefalse", promptSource: "inline", tf: false })), "假");
  assert.equal(correctAnswerText(card({ kind: "short", promptSource: "inline", answer: "  答案  " })), "答案");
  assert.equal(correctAnswerText(card({ kind: "recall", promptSource: "inline", answer: "背诵" })), "背诵");
  assert.equal(correctAnswerText(card({ kind: "essay", promptSource: "inline", answer: "论述" })), "论述");
});

test("correctAnswerText follows the custom grader", () => {
  assert.equal(correctAnswerText(card({ kind: "custom", promptSource: "inline", custom: { grader: "accept", accept: ["对", "正确"] } })), "对 / 正确");
  assert.equal(correctAnswerText(card({ kind: "custom", promptSource: "inline", custom: { grader: "manual" }, answer: "自评答案" })), "自评答案");
});

test("a card with no content answers with nothing, not with undefined", () => {
  assert.equal(correctAnswerText({ id: "c", deck: "d", file: "f" }), "");
  assert.equal(correctAnswerText(card({ kind: "choice", promptSource: "inline" })), "");
});

test("answerBodyText prefers authored text, then the note back, then the one-line answer", () => {
  const c = card({ kind: "short", promptSource: "inline", answer: "存储的答案" });
  assert.equal(answerBodyText(c, "笔记背面"), "存储的答案");
  assert.equal(answerBodyText(card({ kind: "short", promptSource: "inline" }), "笔记背面"), "笔记背面");
  assert.equal(answerBodyText(card({ kind: "blank", promptSource: "inline", blanks: [{ answers: ["甲"] }] }), "  "), "甲");
  assert.equal(answerBodyText(card({ kind: "short", promptSource: "inline" }), null), "");
});