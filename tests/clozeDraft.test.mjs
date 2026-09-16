/**
 * The cloze template maths.
 *
 * Every case here is a way a hole and its answer can drift apart: a duplicate
 * ordinal, a missing answer, a deleted middle hole shifting the rest. The
 * functions are pure, so each drift is one assertion rather than a manual
 * session in the form.
 *
 * The marker characters are written as \u escapes so the test file survives
 * every encoding and transport between authoring and this checkout.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SLOT_CLOSE,
  SLOT_OPEN,
  cutSlot,
  fillSlots,
  fillSlotsExcept,
  removeSlot,
  resolvedSlots,
  slotOf,
  slotsOf,
  splitTemplate,
  validateTemplate,
} from "../.build/clozeDraft.js";

const O = SLOT_OPEN;
const C = SLOT_CLOSE;

test("slotsOf finds every ordinal, deduplicated and sorted", () => {
  assert.deepEqual(slotsOf(""), []);
  assert.deepEqual(slotsOf("没有空"), []);
  assert.deepEqual(slotsOf(`${O}0${C}`), [0]);
  assert.deepEqual(slotsOf(`A${O}2${C}B${O}0${C}C${O}2${C}`), [0, 2]);
  assert.deepEqual(slotsOf(`${O}10${C}${O}3${C}`), [3, 10]);
});

test("cutSlot wraps the selection and allocates the next ordinal", () => {
  const first = cutSlot("资本主义的本质", 0, 4);
  assert.equal(first.template, `${O}0${C}的本质`);
  assert.equal(first.slot, 0);
  assert.equal(first.removed, "资本主义");

  const second = cutSlot(first.template, first.template.length - 2, first.template.length);
  assert.equal(second.slot, 1);
  assert.equal(second.removed, "本质");
  assert.equal(second.template, `${O}0${C}的${O}1${C}`);

  // An empty selection still produces a well-formed marker; the UI is the layer
  // that refuses to call it without a selection.
  const empty = cutSlot("甲乙", 1, 1);
  assert.equal(empty.template, `甲${O}0${C}乙`);
  assert.equal(empty.removed, "");

  // Bounds are clamped rather than producing half a marker.
  assert.equal(cutSlot("甲乙", -5, 99).template, `${O}0${C}`);
});

test("splitTemplate keeps text, holes and empty edges in order", () => {
  assert.deepEqual(splitTemplate(""), [{ kind: "text", text: "" }]);
  assert.deepEqual(splitTemplate(`${O}0${C}`), [{ kind: "slot", slot: 0 }]);
  assert.deepEqual(splitTemplate(`A${O}0${C}B`), [
    { kind: "text", text: "A" },
    { kind: "slot", slot: 0 },
    { kind: "text", text: "B" },
  ]);
  assert.deepEqual(splitTemplate(`${O}0${C}${O}1${C}`), [
    { kind: "slot", slot: 0 },
    { kind: "slot", slot: 1 },
  ]);
  // An unclosed marker is plain text; validation is what reports it.
  const unclosed = splitTemplate(`A${O}0B`);
  assert.equal(unclosed.length, 1);
  assert.equal(unclosed[0].kind, "text");
});

test("fillSlots follows the slot order, not the answer index", () => {
  assert.equal(fillSlots(`A${O}0${C}B${O}1${C}`, ["甲", "乙"]), "A甲B乙");
  assert.equal(fillSlots(`A${O}2${C}B${O}0${C}`, ["甲", "乙"]), "A乙B甲");
  // A gap is still filled by the next answer in order.
  assert.equal(fillSlots(`A${O}0${C}B${O}5${C}`, ["甲", "乙"]), "A甲B乙");
  assert.equal(fillSlots(`A${O}0${C}B`, []), "AB");
  assert.equal(fillSlots("没有空", ["甲"]), "没有空");
});

test("fillSlotsExcept leaves exactly one hole live", () => {
  const template = `A${O}0${C}B${O}1${C}C${O}2${C}`;
  assert.equal(
    fillSlotsExcept(template, [{ answers: ["x"] }, { answers: ["y"] }, { answers: ["z"] }], 1),
    `AxB${O}1${C}Cz`,
  );
  assert.equal(
    fillSlotsExcept(template, [{ answers: ["x"] }, { answers: [] }, { answers: ["z"] }], 1),
    `AxB${O}1${C}Cz`,
  );
});

test("removeSlot renumbers later holes and their answers", () => {
  const template = `A${O}0${C}B${O}1${C}C${O}2${C}D`;
  const blanks = [{ answers: ["x"] }, { answers: ["y"] }, { answers: ["z"] }];
  const removed = removeSlot(template, blanks, 1);
  assert.equal(removed.template, `A${O}0${C}BC${O}1${C}D`);
  assert.deepEqual(removed.blanks.map((blank) => blank.answers[0]), ["x", "z"]);
  assert.deepEqual(removed.blanks.map((blank) => blank.slot), [0, 1]);

  const first = removeSlot(template, blanks, 0);
  assert.equal(first.template, `AB${O}0${C}C${O}1${C}D`);
  assert.deepEqual(first.blanks.map((blank) => blank.answers[0]), ["y", "z"]);
  assert.deepEqual(first.blanks.map((blank) => blank.slot), [0, 1]);

  const last = removeSlot(template, blanks, 2);
  assert.equal(last.template, `A${O}0${C}B${O}1${C}CD`);
  assert.deepEqual(last.blanks.map((blank) => blank.answers[0]), ["x", "y"]);
});

test("removeSlot with an explicit slot does not touch the others", () => {
  const template = `A${O}0${C}B${O}1${C}`;
  const blanks = [
    { answers: ["y"], slot: 1 },
    { answers: ["x"], slot: 0 },
  ];
  const removed = removeSlot(template, blanks, 1);
  assert.equal(removed.template, `A${O}0${C}B`);
  assert.deepEqual(removed.blanks.map((blank) => [blank.answers[0], blank.slot]), [["x", 0]]);
});

test("slotOf and resolvedSlots agree on explicit and implicit slots", () => {
  assert.equal(slotOf({ answers: [] }, 3), 3);
  assert.equal(slotOf({ answers: [], slot: 2 }, 3), 2);
  assert.deepEqual(resolvedSlots(`${O}0${C}${O}2${C}`, [{ answers: [] }, { answers: [] }]), [0, 2]);
  assert.deepEqual(resolvedSlots(`${O}0${C}${O}2${C}`, [{ answers: [], slot: 9 }]), [9]);
});

test("validateTemplate accepts a template whose holes all have answers", () => {
  const problems = validateTemplate(`A${O}0${C}B${O}1${C}`, [{ answers: ["x"] }, { answers: ["y"] }]);
  assert.deepEqual(problems, []);
  // No template at all is the legacy single-blank shape, not an error.
  assert.deepEqual(validateTemplate("", [{ answers: ["x"] }]), []);
  // A template-less multi-blank draft is the legacy split-card shape; the form
  // still accepts it and `blankCards` still makes one card per answer.
  assert.deepEqual(validateTemplate("", [{ answers: ["x"] }, { answers: ["y"] }]), []);
});

test("validateTemplate refuses duplicates, unclosed markers and orphan rows", () => {
  const duplicate = validateTemplate(`A${O}0${C}B${O}0${C}`, [{ answers: ["x"] }]);
  assert.equal(duplicate[0].code, "blank-slot-duplicate");

  const unclosed = validateTemplate(`A${O}0B`, [{ answers: ["x"] }]);
  assert.equal(unclosed[0].code, "blank-marker-unclosed");

  const missing = validateTemplate(`A${O}0${C}B${O}1${C}`, [{ answers: ["x"] }]);
  assert.ok(missing.some((problem) => problem.code === "blank-slot-missing"));

  const extra = validateTemplate(`A${O}0${C}`, [{ answers: ["x"] }, { answers: ["y"] }]);
  assert.ok(extra.some((problem) => problem.code === "blank-count-mismatch"));

  const blankAnswer = validateTemplate(`A${O}0${C}`, [{ answers: ["   "] }]);
  assert.ok(blankAnswer.some((problem) => problem.code === "no-blank-answers"));
});

test("a template with a gap validates without renumbering", () => {
  // Gaps are unusual but legal: the ordinals are labels, and the renderer reads
  // the order from the markers rather than assuming 0..n-1.
  const problems = validateTemplate(`A${O}0${C}B${O}5${C}`, [
    { answers: ["x"], slot: 0 },
    { answers: ["y"], slot: 5 },
  ]);
  assert.deepEqual(problems, []);
});