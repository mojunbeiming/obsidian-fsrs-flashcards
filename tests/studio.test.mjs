/**
 * The studio form: what it refuses, and what a filled form turns into.
 *
 * Every refusal here corresponds to a card that could not be answered -- a
 * choice question with no correct option, a blank with nothing to fill in, a
 * short answer with nothing to compare against. Each would sit in the queue
 * forever, and each is cheap to catch before the note is written to.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALL_KINDS,
  KIND_LABEL,
  MIN_OPTIONS,
  blankCards,
  draftToContent,
  emptyDraft,
  newBlank,
  previewOf,
  validateDraft,
} from "../.build/studio.js";

const draft = (overrides = {}) => ({ ...emptyDraft(), ...overrides });
const codes = (problems) => problems.map((problem) => problem.code);

// -- the empty form ---------------------------------------------------------

test("a fresh draft is a recall card with room for two options", () => {
  const fresh = emptyDraft();
  assert.equal(fresh.kind, "recall");
  assert.equal(fresh.promptSource, "live");
  assert.equal(fresh.options.length, MIN_OPTIONS);
  assert.equal(fresh.blanks.length, 1);
  assert.equal(fresh.tf, null);
});

test("an empty recall draft is refused for its missing answer", () => {
  assert.deepEqual(codes(validateDraft(emptyDraft())), ["no-answer"]);
});

test("every problem is reported at once, not just the first", () => {
  // A form that has to be submitted four times to learn four things reads as
  // broken; the user cannot tell progress from failure.
  const problems = validateDraft(draft({ kind: "choice", promptSource: "inline", promptInline: "" }));
  assert.deepEqual(codes(problems).sort(), ["no-correct-option", "no-prompt", "too-few-options"]);
});

test("messages are written in the interface language", () => {
  const problems = validateDraft(draft({ kind: "choice", options: [{ text: "", correct: false }] }));
  for (const problem of problems) {
    assert.ok(/[\u4e00-\u9fff]/.test(problem.message), `expected Chinese: ${problem.message}`);
    assert.ok(problem.message.length > 4);
  }
});

// -- the prompt -------------------------------------------------------------

test("a live prompt needs nothing typed, because the passage is the question", () => {
  assert.deepEqual(validateDraft(draft({ promptSource: "live", answer: "答案" })), []);
});

test("an inline prompt must actually be typed", () => {
  assert.deepEqual(codes(validateDraft(draft({ promptSource: "inline", answer: "答案" }))), ["no-prompt"]);
  assert.deepEqual(validateDraft(draft({ promptSource: "inline", promptInline: "问题？", answer: "答案" })), []);
});

test("a mixed prompt needs the written half", () => {
  assert.ok(codes(validateDraft(draft({ promptSource: "mixed", answer: "答案" }))).includes("no-prompt"));
  assert.deepEqual(validateDraft(draft({ promptSource: "mixed", promptInline: "问题？", answer: "答案" })), []);
});

// -- per kind ---------------------------------------------------------------

test("a choice question needs two filled options and one correct one", () => {
  const one = draft({ kind: "choice", options: [{ text: "甲", correct: true }, { text: "", correct: false }] });
  assert.deepEqual(codes(validateDraft(one)), ["too-few-options"]);
  const noCorrect = draft({
    kind: "choice",
    options: [{ text: "甲", correct: false }, { text: "乙", correct: false }],
  });
  assert.deepEqual(codes(validateDraft(noCorrect)), ["no-correct-option"]);
  const ok = draft({ kind: "choice", options: [{ text: "甲", correct: true }, { text: "乙", correct: false }] });
  assert.deepEqual(validateDraft(ok), []);
});

test("a multi-select question needs two correct options to be multi", () => {
  const one = draft({ kind: "choice", multi: true, options: [{ text: "甲", correct: true }, { text: "乙", correct: false }] });
  assert.deepEqual(codes(validateDraft(one)), ["multi-needs-two"]);
  const two = draft({ kind: "choice", multi: true, options: [{ text: "甲", correct: true }, { text: "乙", correct: true }] });
  assert.deepEqual(validateDraft(two), []);
});

test("a true / false card needs a truth value", () => {
  assert.deepEqual(codes(validateDraft(draft({ kind: "truefalse" }))), ["no-truth-value"]);
  assert.deepEqual(validateDraft(draft({ kind: "truefalse", tf: false })), []);
});

test("a blank needs at least one answer", () => {
  assert.deepEqual(codes(validateDraft(draft({ kind: "blank" }))), ["no-blank-answers"]);
  assert.deepEqual(validateDraft(draft({ kind: "blank", blanks: [{ answers: ["剩余价值"] }] })), []);
});

test("a short-answer card needs a reference answer", () => {
  assert.deepEqual(codes(validateDraft(draft({ kind: "short" }))), ["no-answer"]);
  assert.deepEqual(validateDraft(draft({ kind: "short", answer: "剩余价值" })), []);
});

test("an essay card needs either an answer or a key point", () => {
  assert.deepEqual(codes(validateDraft(draft({ kind: "essay" }))), ["no-answer"]);
  assert.deepEqual(validateDraft(draft({ kind: "essay", keyPoints: [{ text: "要点", required: true }] })), []);
  assert.deepEqual(validateDraft(draft({ kind: "essay", answer: "参考答案" })), []);
});

test("a custom card that grades itself needs nothing, an accept list needs entries", () => {
  assert.deepEqual(validateDraft(draft({ kind: "custom", grader: "self" })), []);
  assert.deepEqual(codes(validateDraft(draft({ kind: "custom", grader: "accept" }))), ["no-accept-list"]);
  assert.deepEqual(validateDraft(draft({ kind: "custom", grader: "accept", accept: ["甲"] })), []);
});

test("every kind is offered exactly once, with a label", () => {
  assert.equal(new Set(ALL_KINDS).size, ALL_KINDS.length);
  for (const kind of ALL_KINDS) {
    assert.ok(KIND_LABEL[kind], `missing label for ${kind}`);
    assert.ok(/[\u4e00-\u9fff]/.test(KIND_LABEL[kind]));
  }
});

// -- turning a draft into content -------------------------------------------

test("only the fields the kind uses are stored", () => {
  // A card that was a choice question yesterday must not keep three invisible
  // options that a later edit could resurrect.
  const content = draftToContent(
    draft({
      kind: "recall",
      answer: "剩余价值",
      options: [{ text: "甲", correct: true }, { text: "乙", correct: false }],
      blanks: [{ answers: ["废数据"] }],
      tf: true,
      keyPoints: [{ text: "废要点", required: true }],
      accept: ["废"],
      grader: "accept",
    }),
  );
  assert.equal(content.kind, "recall");
  assert.equal(content.answer, "剩余价值");
  assert.equal(content.options, undefined);
  assert.equal(content.blanks, undefined);
  assert.equal(content.tf, undefined);
  assert.equal(content.keyPoints, undefined);
  assert.equal(content.custom, undefined);
});

test("blank options are dropped, and a choice keeps only what was filled", () => {
  const content = draftToContent(
    draft({
      kind: "choice",
      options: [{ text: "甲", correct: true }, { text: "   ", correct: true }, { text: " 乙 ", correct: false }],
    }),
  );
  assert.deepEqual(content.options, [{ text: "甲", correct: true }, { text: "乙", correct: false }]);
});

test("an empty explanation and body are omitted rather than stored blank", () => {
  const bare = draftToContent(draft({ kind: "recall", answer: "甲" }));
  assert.equal(bare.explanation, undefined);
  assert.equal(bare.body, undefined);
  assert.equal(bare.promptInline, undefined);
  const filled = draftToContent(draft({ kind: "recall", answer: "甲", explanation: "因为", body: "材料" }));
  assert.equal(filled.explanation, "因为");
  assert.equal(filled.body, "材料");
});

test("a single blank is one card", () => {
  const cards = blankCards(draft({ kind: "blank", blanks: [{ answers: ["甲"] }] }));
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].blanks, [{ answers: ["甲"] }]);
});

test("several blanks become several cards, one per blank", () => {
  // Knowing two of three blanks is not knowing the sentence, and half right has
  // no honest mapping onto four ratings.
  const cards = blankCards(
    draft({ kind: "blank", blanks: [{ answers: ["甲"] }, { answers: ["乙"] }, { answers: ["丙"] }] }),
  );
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map((card) => card.blanks[0].answers[0]), ["甲", "乙", "丙"]);
  assert.ok(cards[1].explanation.includes("第 2 个空"));
});

test("blank entries with no answer do not become cards", () => {
  const cards = blankCards(draft({ kind: "blank", blanks: [{ answers: ["甲"] }, { answers: ["  "] }] }));
  assert.equal(cards.length, 1);
});

// -- the preview ------------------------------------------------------------

test("the preview prefers what the card shows, and strips markup", () => {
  assert.equal(previewOf(draft({ kind: "recall", promptSource: "inline", promptInline: "**问题**？" })), "问题？");
  assert.equal(previewOf(draft({ kind: "recall", answer: "只有答案" })), "只有答案");
});

test("a long preview is clipped to one line", () => {
  const long = "甲".repeat(200);
  const preview = previewOf(draft({ kind: "recall", promptSource: "inline", promptInline: long }));
  assert.equal(preview.length, 80);
  assert.ok(preview.endsWith("…"));
});

test("a fresh blank starts with one empty answer", () => {
  assert.deepEqual(newBlank(), { answers: [""] });
});

// -- cloze templates ----------------------------------------------------------

const O = "\u27E6";
const C = "\u27E7";

test("a template stores answers against their marker ordinals", () => {
  const content = draftToContent(
    draft({
      kind: "blank",
      template: `甲${O}0${C}乙${O}1${C}丙`,
      blanks: [{ answers: ["x"] }, { answers: ["y"] }],
    }),
  );
  assert.equal(content.template, `甲${O}0${C}乙${O}1${C}丙`);
  assert.deepEqual(content.blanks.map((blank) => blank.answers[0]), ["x", "y"]);
  assert.deepEqual(content.blanks.map((blank) => blank.slot), [0, 1]);
});

test("allBlanks asks every hole on one card", () => {
  const cards = blankCards(
    draft({
      kind: "blank",
      allBlanks: true,
      template: `甲${O}0${C}乙${O}1${C}丙`,
      blanks: [{ answers: ["x"] }, { answers: ["y"] }],
    }),
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0].allBlanks, true);
  assert.equal(cards[0].blanks.length, 2);
  assert.equal(cards[0].template, `甲${O}0${C}乙${O}1${C}丙`);
});

test("without allBlanks a template still splits into one card per hole, in context", () => {
  const cards = blankCards(
    draft({
      kind: "blank",
      template: `甲${O}0${C}乙${O}1${C}丙`,
      blanks: [{ answers: ["x"] }, { answers: ["y"] }],
      explanation: "出处",
    }),
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].template, `甲${O}0${C}乙y丙`);
  assert.equal(cards[1].template, `甲x乙${O}1${C}丙`);
  assert.deepEqual(cards.map((card) => card.explanation), ["出处  第 1 个空", "出处  第 2 个空"]);
  assert.deepEqual(cards.map((card) => card.blanks[0].slot), [0, 1]);
  // There is exactly one live marker on each split card.
  assert.equal((cards[0].template.match(/\u27E6\d+\u27E7/g) ?? []).length, 1);
  assert.equal((cards[1].template.match(/\u27E6\d+\u27E7/g) ?? []).length, 1);
});

test("allBlanks without a hole in the template is refused before saving", () => {
  const problems = validateDraft(draft({ kind: "blank", allBlanks: true, blanks: [{ answers: ["x"] }] }));
  assert.ok(problems.some((problem) => problem.code === "blank-count-mismatch"));
});

test("a template that asks for an answer the form does not have is refused", () => {
  const problems = validateDraft(
    draft({
      kind: "blank",
      template: `甲${O}0${C}乙${O}1${C}`,
      blanks: [{ answers: ["x"] }],
    }),
  );
  assert.ok(problems.some((problem) => problem.code === "blank-slot-missing"));
});

test("a heading that merely contains a bracket is not a hole", () => {
  const problems = validateDraft(
    draft({
      kind: "blank",
      template: "这个问题里有[方括号]但没有挖空",
      blanks: [{ answers: ["x"] }],
    }),
  );
  assert.deepEqual(problems, []);
});