/**
 * The cloze template: where the holes are, and what happens when one moves.
 *
 * A blank question is two parallel things -- a template with `n` markers and
 * an answer list -- and almost every bug in such a feature comes from the two
 * drifting apart: delete a middle blank and every answer after it is off by
 * one, add an answer row nobody asked for and it is silently dropped. The
 * operations that keep them in step are pure and live here, so they are tested
 * without a DOM or a form.
 *
 * ` ` (U+27E6/U+27E7, mathematical double brackets) is the marker on purpose:
 * it is not Markdown syntax, it cannot be confused with `[[wikilinks]]` or
 * `{{c1::cloze}}`, and it reads visually as a box.
 *
 * Pure: no Obsidian import, no DOM, no clock.
 */

import type { BlankSpec } from "../sdk/src/types";
import type { DraftProblem } from "./studio";

// Written as escapes for the same reason the marker was chosen at all: it must
// survive every editor, encoding and transport between authoring and Obsidian.
export const SLOT_OPEN = "\u27E6";
export const SLOT_CLOSE = "\u27E7";
/** Matches one well-formed marker. Unclosed markers are handled as text. */
export const SLOT_RE = /\u27E6(\d+)\u27E7/g;

export type TemplateSegment =
  | { kind: "text"; text: string }
  | { kind: "slot"; slot: number };

/** Every marker ordinal, deduplicated and sorted ascending. */
export function slotsOf(template: string): number[] {
  const seen = new Set<number>();
  for (const match of template.matchAll(SLOT_RE)) seen.add(Number(match[1]));
  return [...seen].sort((a, b) => a - b);
}

/** The slot number a blank is attached to: explicit, or its array position. */
export function slotOf(blank: BlankSpec, index: number): number {
  return typeof blank.slot === "number" && Number.isInteger(blank.slot) && blank.slot >= 0
    ? blank.slot
    : index;
}

/**
 * The slot number for each blank, in array order.
 *
 * When a template exists and a blank has no explicit slot, the blanks are read
 * as parallel to the sorted markers (the form writes them that way). Falling
 * back to the raw array index would mis-map `0  2` after a deletion even
 * though the list and the markers still line up visually.
 */
export function resolvedSlots(template: string, blanks: BlankSpec[]): number[] {
  const markers = slotsOf(template);
  return blanks.map((blank, index) =>
    typeof blank.slot === "number" && Number.isInteger(blank.slot) && blank.slot >= 0
      ? blank.slot
      : (markers[index] ?? index),
  );
}

/** Split a template into literal text and slot positions, in reading order. */
export function splitTemplate(template: string): TemplateSegment[] {
  const segments: TemplateSegment[] = [];
  let cursor = 0;
  for (const match of template.matchAll(SLOT_RE)) {
    const at = match.index ?? 0;
    if (at > cursor) segments.push({ kind: "text", text: template.slice(cursor, at) });
    segments.push({ kind: "slot", slot: Number(match[1]) });
    cursor = at + match[0].length;
  }
  if (cursor < template.length) segments.push({ kind: "text", text: template.slice(cursor) });
  if (!segments.length) segments.push({ kind: "text", text: template });
  return segments;
}

/** The next unused ordinal; `[start, end)` becomes one new marker. */
export function cutSlot(
  template: string,
  start: number,
  end: number,
): { template: string; slot: number; removed: string } {
  const from = Math.max(0, Math.min(start, template.length));
  const to = Math.max(from, Math.min(end, template.length));
  const removed = template.slice(from, to);
  const existing = slotsOf(template);
  const slot = existing.length ? existing[existing.length - 1] + 1 : 0;
  const next = `${template.slice(0, from)}${SLOT_OPEN}${slot}${SLOT_CLOSE}${template.slice(to)}`;
  return { template: next, slot, removed };
}

/** Replace every marker with the answer at the same position in the list. */
export function fillSlots(template: string, answers: string[]): string {
  const order = slotsOf(template);
  return splitTemplate(template)
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      const index = order.indexOf(segment.slot);
      return index >= 0 ? (answers[index] ?? "") : "";
    })
    .join("");
}

/**
 * Fill every marker except one with its answer.
 *
 * This is what a split card renders: one live hole, the rest of the sentence
 * present as text, so the blank is still in context instead of being a riddle
 * about an unseen sentence.
 */
export function fillSlotsExcept(template: string, blanks: BlankSpec[], keepSlot: number): string {
  const order = slotsOf(template);
  return splitTemplate(template)
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      if (segment.slot === keepSlot) return `${SLOT_OPEN}${segment.slot}${SLOT_CLOSE}`;
      const index = order.indexOf(segment.slot);
      const answer = (blanks[index]?.answers ?? []).find((entry) => entry.trim().length > 0);
      return answer ?? "";
    })
    .join("");
}

/** Delete a slot, then renumber every later one so answers stay aligned. */
export function removeSlot(
  template: string,
  blanks: BlankSpec[],
  slot: number,
): { template: string; blanks: BlankSpec[] } {
  const nextTemplate = template.split(`${SLOT_OPEN}${slot}${SLOT_CLOSE}`).join("");
  const slots = resolvedSlots(template, blanks);
  const kept: BlankSpec[] = [];
  blanks.forEach((blank, index) => {
    const resolved = slots[index];
    if (resolved === slot) return;
    kept.push({ ...blank, slot: resolved > slot ? resolved - 1 : resolved });
  });
  const renumbered = nextTemplate.replace(SLOT_RE, (_whole, digits: string) => {
    const value = Number(digits);
    return `${SLOT_OPEN}${value > slot ? value - 1 : value}${SLOT_CLOSE}`;
  });
  return { template: renumbered, blanks: kept };
}

/**
 * Every way template and answers disagree.
 *
 * Refusing at save time rather than repairing silently is deliberate: a card
 * whose answers shifted by one grades correctly and answers the wrong question,
 * and the user is the only one who can say which is the real one.
 */
export function validateTemplate(template: string, blanks: BlankSpec[]): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (template.trim().length === 0) return problems;

  const raw = [...template.matchAll(SLOT_RE)].map((match) => Number(match[1]));
  const duplicates = [...new Set(raw.filter((value, index) => raw.indexOf(value) !== index))].sort((a, b) => a - b);
  if (duplicates.length) {
    problems.push({
      code: "blank-slot-duplicate",
      count: duplicates.length,
      message: `空位序号重复：${duplicates.map((value) => `${SLOT_OPEN}${value}${SLOT_CLOSE}`).join("、")}。每个空位只能出现一次。`,
    });
  }

  // Any `` not followed by digits and `` is a typo the user meant as a hole.
  const unclosed = template.replace(SLOT_RE, "");
  if (unclosed.includes(SLOT_OPEN)) {
    problems.push({
      code: "blank-marker-unclosed",
      message: `有空位标记没有写完整：一个「${SLOT_OPEN}」后面要跟数字和「${SLOT_CLOSE}」。`,
    });
  }

  const markers = slotsOf(template);
  if (!markers.length) {
    if (blanks.length > 1) {
      problems.push({
        code: "blank-count-mismatch",
        count: blanks.length,
        message: `有 ${blanks.length} 个空的答案，但题干里没有任何 ${SLOT_OPEN}n${SLOT_CLOSE} 标记。请先在题干里圈出要挖掉的内容。`,
      });
    }
    return problems;
  }

  const bySlot = new Map<number, BlankSpec>();
  blanks.forEach((blank, index) => {
    const key = slotOf(blank, index);
    if (!bySlot.has(key)) bySlot.set(key, blank);
  });
  for (const marker of markers) {
    const blank = bySlot.get(marker);
    if (!blank) {
      problems.push({
        code: "blank-slot-missing",
        count: 1,
        message: `第 ${SLOT_OPEN}${marker}${SLOT_CLOSE} 个空没有对应的答案行。`,
      });
      continue;
    }
    if (!blank.answers.some((answer) => answer.trim().length > 0)) {
      problems.push({
        code: "no-blank-answers",
        count: 1,
        message: `第 ${SLOT_OPEN}${marker}${SLOT_CLOSE} 个空还没有可接受的答案。`,
      });
    }
  }
  if (blanks.length > markers.length) {
    problems.push({
      code: "blank-count-mismatch",
      count: blanks.length - markers.length,
      message: `有 ${blanks.length - markers.length} 行答案找不到对应的空位（空位只有 ${markers.length} 个）。`,
    });
  }
  return problems;
}