/**
 * Grading, as a pure function.
 *
 * Every question kind ends up in the same place: one rating out of four, fed to
 * the scheduler. What differs between kinds is only *how* that rating is
 * arrived at, and that is all this module decides. It has no Obsidian import,
 * no DOM and no clock, so the whole of grading is testable in one file.
 *
 * Three decisions shape it:
 *
 * 1. **One normalisation, shared by blanks and short answers.** There is exactly
 *    one `normalizeAnswer`, and both kinds call it. Two implementations would
 *    drift, and the symptom would be a phrase marked correct as a blank and
 *    wrong as a short answer -- a bug nobody would think to look for.
 * 2. **An automatic grade is a suggestion, not a verdict.** `judge` returns
 *    `correct: null` when a kind has no objective answer, and the caller keeps
 *    all four buttons live even when it returns true or false. A person who
 *    answered correctly but was marked wrong must be able to say so.
 * 3. **The asymmetry of being wrong is respected.** Marking a correct answer
 *    wrong costs one keypress to override; marking a wrong answer correct
 *    silently corrupts the interval. So loose matching is deliberately
 *    conservative, and its thresholds are settings rather than constants.
 */

import type { Card, CardContent } from "../sdk/src/types";
import { resolvedSlots, splitTemplate } from "./clozeDraft";
import type { Rating } from "../sdk/src/fsrs";

/** What the shortcut keys mean when a question type grades itself. */
export const CORRECT_RATING: Rating = 3;
export const WRONG_RATING: Rating = 1;

/** One line of the "here is what was wrong" table shown after grading. */
export interface JudgeItem {
  /** The blank ordinal, key-point ordinal or option letter. */
  label: string;
  correct: boolean;
  given: string;
  expected: string;
  /** Similarity, so a near miss can say *how* near. */
  ratio?: number;
}

/** What a question type and its settings decide about one answer. */
export interface JudgeResult {
  /**
   * `true` / `false` when the kind can grade itself, `null` when only the
   * person answering can say. Null is not "unknown": it is the honest answer
   * for a kind whose correctness is not mechanical.
   */
  correct: boolean | null;
  /** What to record in the log so the wrong list can say *what* was answered. */
  responseText?: string;
  /**
   * 0..1 for a partial answer, `null` when the kind cannot be scored
   * mechanically. This is what the rating table reads; `correct` stays binary
   * because "is this answer good enough" and "how good is it" are different
   * questions.
   */
  ratio?: number | null;
  /** Per-item breakdown, so a verdict can explain itself. */
  items?: JudgeItem[];
}

/** The ratio boundaries that turn partial credit into one of the four ratings. */
export interface RatioRule {
  /** At or above this, the answer is Easy. */
  easyRatio: number;
  /** At or above this, Good. */
  goodRatio: number;
  /** At or above this, Hard; below it, Again. */
  hardRatio: number;
}

export const DEFAULT_RATIO_RULE: RatioRule = { easyRatio: 1, goodRatio: 0.75, hardRatio: 0.4 };

/** The parts of the settings that change how grading behaves. */
export interface AnswerRule {
  /** Case matters when comparing typed answers. Off by default. */
  blankCaseSensitive: boolean;
  /** Short answers must match exactly rather than loosely. Off by default. */
  shortAnswerStrict: boolean;
  /** Bigram overlap at or above this counts as a match, when not strict. */
  shortAnswerOverlap: number;
  /** Multi-select: missing one correct option is not counted as wrong. */
  choicePartialCredit: boolean;
  /** Partial blank scores: 100% is Easy, then Good, then Hard, below is Again. */
  blankEasyRatio: number;
  blankGoodRatio: number;
  blankHardRatio: number;
  /** The same table for short answers. */
  shortEasyRatio: number;
  shortGoodRatio: number;
  shortHardRatio: number;
  /**
   * Below this fraction of the required key points, a short answer is wrong
   * regardless of optional points. 0 disables the gate, which is the default.
   */
  shortRequiredPointFloor: number;
}

export const DEFAULT_ANSWER_RULE: AnswerRule = {
  blankCaseSensitive: false,
  shortAnswerStrict: false,
  shortAnswerOverlap: 0.8,
  choicePartialCredit: false,
  blankEasyRatio: 1,
  blankGoodRatio: 0.75,
  blankHardRatio: 0.4,
  shortEasyRatio: 1,
  shortGoodRatio: 0.75,
  shortHardRatio: 0.4,
  shortRequiredPointFloor: 0,
};

// -- normalisation ----------------------------------------------------------

/**
 * Fold the differences a person cannot reasonably be asked to reproduce.
 *
 * NFKC rather than NFC: it also collapses full-width Latin and the ideographic
 * space, which is exactly what a Chinese IME produces when the user forgets to
 * switch. Then: trim, collapse internal whitespace (a line break from a wrapped
 * paste is not a wrong answer), and normalise full-width punctuation.
 */
export function normalizeAnswer(text: string, caseSensitive = false): string {
  let out = (text ?? "").normalize("NFKC");
  out = out.replace(/[\u3000\u00a0]/g, " ");
  out = out.replace(/[，、]/g, ",");
  out = out.replace(/[。]/g, ".");
  out = out.replace(/[；]/g, ";");
  out = out.replace(/[：]/g, ":");
  out = out.replace(/[（]/g, "(").replace(/[）]/g, ")");
  out = out.replace(/？/g, "?").replace(/！/g, "!");
  out = out.replace(/[「」『』“”]/g, String.fromCharCode(34));
  out = out.replace(/\s+/g, " ").trim();
  if (!caseSensitive) out = out.toLowerCase();
  return out;
}

/**
 * Character bigrams, ignoring whitespace.
 *
 * Not a word split. Chinese is not space-delimited, so a word-based overlap
 * would treat a whole twenty-character answer as one token and score every
 * attempt either 0 or 1. Bigrams are what makes 资本家无偿占有了剩余价值 and
 * 剩余价值被资本家无偿占有 recognisably close. Single characters fall back to
 * themselves so the measure stays defined.
 */
export function bigrams(text: string): string[] {
  const compact = text.replace(/\s+/g, "");
  if (compact.length === 0) return [];
  if (compact.length === 1) return [compact];
  const out: string[] = [];
  for (let index = 0; index + 1 < compact.length; index += 1) {
    out.push(compact.slice(index, index + 2));
  }
  return out;
}

/**
 * How much of the expected answer is present in the given one.
 *
 * **Asymmetric on purpose**: the denominator is the expected answer, not the
 * typed one. A long answer that contains the expected phrase scores 1.0 and is
 * accepted; a short one that misses half of it scores 0.5 and is not. The other
 * direction would reward padding, which is the opposite of what a study tool
 * should encourage.
 */
export function overlapRatio(expected: string, given: string): number {
  const want = bigrams(expected);
  if (want.length === 0) return 0;
  const have = new Map<string, number>();
  for (const gram of bigrams(given)) have.set(gram, (have.get(gram) ?? 0) + 1);
  let hit = 0;
  for (const gram of want) {
    const left = have.get(gram) ?? 0;
    if (left > 0) {
      hit += 1;
      have.set(gram, left - 1);
    }
  }
  return hit / want.length;
}

/** True when every phrase appears in the text, in any order. */
export function containsAll(text: string, phrases: string[], caseSensitive = false): boolean {
  const haystack = normalizeAnswer(text, caseSensitive);
  return phrases.every((phrase) => haystack.includes(normalizeAnswer(phrase, caseSensitive)));
}
// -- grading ----------------------------------------------------------------

/** A response as the answering UI produces it. */
export type Response =
  | { kind: "choice"; selected: number[] }
  | { kind: "text"; text: string }
  /**
   * A multi-blank answer, keyed by slot ordinal rather than position: filling
   * the second hole first must grade the same as filling them in order.
   */
  | { kind: "blanks"; values: { slot: number; text: string }[] }
  | { kind: "boolean"; value: boolean }
  | { kind: "none" };

/** Letters for the option buttons, so the log reads AC rather than 0,2. */
export function optionLetter(index: number): string {
  return String.fromCharCode("A".charCodeAt(0) + (index % 26));
}

export function judge(content: CardContent, response: Response, rule: AnswerRule): JudgeResult {
  switch (content.kind) {
    case "choice":
      return judgeChoice(content, response, rule);
    case "truefalse":
      return judgeTrueFalse(content, response);
    case "blank":
      return judgeBlank(content, response, rule);
    case "short":
      return judgeShort(content, response, rule);
    case "custom":
      return judgeCustom(content, response, rule);
    case "recall":
    case "essay":
      // Nothing mechanical to compare. The four buttons are the grading.
      return { correct: null };
    default:
      return { correct: null };
  }
}

function judgeChoice(content: CardContent, response: Response, rule: AnswerRule): JudgeResult {
  const options = content.options ?? [];
  const correct = options
    .map((option, index) => (option.correct ? index : -1))
    .filter((index) => index >= 0);
  const selected =
    response.kind === "choice" ? [...new Set(response.selected)].sort((a, b) => a - b) : [];
  const text = selected.map(optionLetter).join("");
  const items: JudgeItem[] = options.map((option, index) => {
    const picked = selected.includes(index);
    return {
      label: optionLetter(index),
      correct: option.correct === picked,
      given: picked ? "选中" : "未选",
      expected: option.correct ? "正确选项" : "干扰项",
      ratio: option.correct === picked ? 1 : 0,
    };
  });

  if (!correct.length) return { correct: null, ratio: null, responseText: text, items };

  const hit = selected.filter((index) => correct.includes(index)).length;
  const missed = correct.filter((index) => !selected.includes(index)).length;
  const extra = selected.length - hit;

  // A wrong option is never partially right, whatever the setting says.
  if (extra > 0) return { correct: false, ratio: 0, responseText: text, items };
  if (missed === 0) return { correct: true, ratio: 1, responseText: text, items };
  // Missing one of several correct options: wrong unless partial credit is on,
  // and the setting only has a meaning once more than one option is correct.
  const partial = rule.choicePartialCredit && correct.length > 1;
  return { correct: partial, ratio: hit / correct.length, responseText: text, items };
}

/**
 * True / false.
 *
 * The "write the correct version instead" variant is deliberately not graded
 * here: the truth value is the question, and a second free-text answer would
 * turn a two-second card into a typing exercise. The typed correction is still
 * recorded by the caller, as context for the wrong list.
 */
function judgeTrueFalse(content: CardContent, response: Response): JudgeResult {
  const items: JudgeItem[] = [];
  if (typeof content.tf !== "boolean") return { correct: null, ratio: null, items };
  const given = response.kind === "boolean" ? response.value : null;
  if (given === null) {
    return {
      correct: false,
      ratio: 0,
      responseText: "（未作答）",
      items: [{ label: "判断", correct: false, given: "未作答", expected: content.tf ? "真" : "假", ratio: 0 }],
    };
  }
  const ok = given === content.tf;
  return {
    correct: ok,
    ratio: ok ? 1 : 0,
    responseText: given ? "真" : "假",
    items: [
      {
        label: "判断",
        correct: ok,
        given: given ? "真" : "假",
        expected: content.tf ? "真" : "假",
        ratio: ok ? 1 : 0,
      },
    ],
  };
}

/** Everything the user typed, as one string for the log. */
function responseTextOf(response: Response): string {
  if (response.kind === "text") return response.text.trim();
  if (response.kind === "blanks") {
    return response.values
      .map((value) => value.text.trim())
      .filter(Boolean)
      .join("；");
  }
  return "";
}

/** How a case setting resolves for one blank. */
function blankCase(blank: { caseSensitive?: boolean } | undefined, rule: AnswerRule): boolean {
  return blank?.caseSensitive ?? rule.blankCaseSensitive;
}

function acceptedFor(blank: { answers: string[] } | undefined): string[] {
  return (blank?.answers ?? []).filter((answer) => answer.trim().length > 0);
}

function judgeBlank(content: CardContent, response: Response, rule: AnswerRule): JudgeResult {
  const blanks = content.blanks ?? [];
  if (!blanks.length) return { correct: null, ratio: null, responseText: responseTextOf(response) };

  const template = (content.template ?? "").trim();
  const markers = template
    ? splitTemplate(template)
        .filter((segment): segment is { kind: "slot"; slot: number } => segment.kind === "slot")
        .map((segment) => segment.slot)
    : [];

  if (markers.length > 1) {
    const slots = resolvedSlots(template, blanks);
    const bySlot = new Map<number, (typeof blanks)[number]>();
    blanks.forEach((blank, index) => bySlot.set(slots[index], blank));
    const values = new Map<number, string>();
    if (response.kind === "blanks") {
      for (const value of response.values) values.set(value.slot, value.text);
    } else if (response.kind === "text" && markers.length === 1) {
      values.set(markers[0], response.text);
    }

    let dataProblem = false;
    let hits = 0;
    const items: JudgeItem[] = markers.map((slot, index) => {
      const blank = bySlot.get(slot);
      const accepted = acceptedFor(blank);
      const given = (values.get(slot) ?? "").trim();
      const label = `第 ${index + 1} 空`;
      if (!blank || !accepted.length) {
        dataProblem = true;
        return { label, correct: false, given, expected: "（缺少答案）", ratio: 0 };
      }
      const caseSensitive = blankCase(blank, rule);
      const target = normalizeAnswer(given, caseSensitive);
      const ok = accepted.some((candidate) => normalizeAnswer(candidate, caseSensitive) === target);
      if (ok) hits += 1;
      return { label, correct: ok, given, expected: accepted.join(" / "), ratio: ok ? 1 : 0 };
    });
    const responseText = items
      .map((item, index) => `第 ${index + 1} 空：${item.given || "（空）"}`)
      .join("；");
    // A missing answer is a data problem, not a wrong answer: saying "wrong"
    // would send the user looking for a study mistake that does not exist.
    if (dataProblem) return { correct: null, ratio: null, responseText, items };
    return { correct: hits === markers.length, ratio: hits / markers.length, responseText, items };
  }

  // One blank per card: either a legacy card with no template (the studio used
  // to split a multi-blank question into one card per blank) or a hand-authored
  // single blank. Grading stays exact -- a near miss on one term is a miss.
  const spec = blanks[0];
  const given =
    response.kind === "blanks"
      ? (response.values[0]?.text ?? "").trim()
      : response.kind === "text"
        ? response.text.trim()
        : "";
  const accepted = acceptedFor(spec);
  if (!accepted.length) return { correct: null, ratio: null, responseText: given };

  const caseSensitive = blankCase(spec, rule);
  const target = normalizeAnswer(given, caseSensitive);
  const ok = accepted.some((candidate) => normalizeAnswer(candidate, caseSensitive) === target);
  return {
    correct: ok,
    ratio: ok ? 1 : 0,
    responseText: given,
    items: [
      { label: "第 1 空", correct: ok, given, expected: accepted.join(" / "), ratio: ok ? 1 : 0 },
    ],
  };
}

function judgeShort(content: CardContent, response: Response, rule: AnswerRule): JudgeResult {
  const given = response.kind === "text" ? response.text.trim() : "";
  const accepted = acceptedShortAnswers(content);
  if (!accepted.length) return { correct: null, ratio: null, responseText: given };

  for (const candidate of accepted) {
    if (normalizeAnswer(given) === normalizeAnswer(candidate)) {
      return {
        correct: true,
        ratio: 1,
        responseText: given,
        items: [{ label: "答案", correct: true, given, expected: candidate, ratio: 1 }],
      };
    }
  }

  const points = (content.keyPoints ?? []).filter((point) => point.text.trim().length > 0);
  const required = points.filter((point) => point.required);
  const optional = points.filter((point) => !point.required);
  const hitPoint = (text: string) => containsAll(given, [text]);
  const items: JudgeItem[] = [];

  if (points.length) {
    const requiredHits = required.filter((point) => hitPoint(point.text)).length;
    const optionalHits = optional.filter((point) => hitPoint(point.text)).length;
    const requiredPart = required.length ? requiredHits / required.length : 1;
    const optionalPart = optional.length ? optionalHits / optional.length : 1;
    // With only one kind of point present, its weight is the whole score --
    // otherwise "all required points written" would cap at 0.7 and never count
    // as correct.
    const ratio =
      required.length && optional.length
        ? requiredPart * 0.7 + optionalPart * 0.3
        : required.length
          ? requiredPart
          : optionalPart;
    for (const point of required) {
      const hit = hitPoint(point.text);
      items.push({
        label: `要点 ${items.length + 1}`,
        correct: hit,
        given: hit ? "已写出" : "没写",
        expected: point.text,
        ratio: hit ? 1 : 0,
      });
    }
    for (const point of optional) {
      const hit = hitPoint(point.text);
      items.push({
        label: `可选要点 ${items.length + 1}`,
        correct: hit,
        given: hit ? "已写出" : "没写",
        expected: point.text,
        ratio: hit ? 1 : 0,
      });
    }
    if (rule.shortRequiredPointFloor > 0 && required.length && requiredPart < rule.shortRequiredPointFloor) {
      return { correct: false, ratio: requiredPart, responseText: given, items };
    }
    return { correct: ratio >= rule.shortAnswerOverlap, ratio, responseText: given, items };
  }

  // No key points: overlap is the only signal, and strict mode deliberately
  // refuses to use it -- exact matches were handled above, so nothing remains.
  const best = accepted.reduce((top, candidate) => Math.max(top, overlapRatio(candidate, given)), 0);
  const ratio = rule.shortAnswerStrict ? 0 : best;
  items.push({
    label: "回答",
    correct: ratio >= rule.shortAnswerOverlap,
    given,
    expected: accepted[0],
    ratio,
  });
  return { correct: ratio >= rule.shortAnswerOverlap, ratio, responseText: given, items };
}

function judgeCustom(content: CardContent, response: Response, rule: AnswerRule): JudgeResult {
  const custom = content.custom ?? {};
  if (custom.grader !== "accept") return { correct: null, ratio: null };
  const accepted = (custom.accept ?? []).filter((entry) => entry.trim().length > 0);
  if (!accepted.length) return { correct: null, ratio: null };
  const given = response.kind === "text" ? response.text.trim() : "";
  const caseSensitive = rule.blankCaseSensitive;
  const target = normalizeAnswer(given, caseSensitive);
  const ok = accepted.some((candidate) => normalizeAnswer(candidate, caseSensitive) === target);
  return {
    correct: ok,
    ratio: ok ? 1 : 0,
    responseText: given,
    items: [{ label: "答案", correct: ok, given, expected: accepted.join(" / "), ratio: ok ? 1 : 0 }],
  };
}
/**
 * What a short answer accepts: the explicit alternatives when given, otherwise
 * the reference answer on its own.
 */
export function acceptedShortAnswers(content: CardContent): string[] {
  const explicit = (content.custom?.accept ?? []).filter((entry) => entry.trim().length > 0);
  if (explicit.length) return explicit;
  const answer = (content.answer ?? "").trim();
  if (!answer) return [];
  // A reference answer written across several lines is a list of alternatives
  // only when it is one: each line is offered, and the whole block is offered
  // too, because a worked solution is a legitimate thing to compare against.
  const lines = answer.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length > 1 ? [...lines, answer] : [answer];
}

// -- rating -----------------------------------------------------------------

/** Which rating a *binary* automatic grade implies, before the user can disagree. */
export function ratingFor(
  correct: boolean | null,
  rule: { correctRating: Rating; wrongRating: Rating },
): Rating {
  if (correct === true) return rule.correctRating;
  if (correct === false) return rule.wrongRating;
  return CORRECT_RATING; // unused: a null grade never picks a rating on its own
}

/** Map a 0..1 partial score onto the four ratings. */
export function ratingForRatio(ratio: number, rule: RatioRule): Rating {
  const value = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  if (value >= rule.easyRatio) return 4;
  if (value >= rule.goodRatio) return 3;
  if (value >= rule.hardRatio) return 2;
  return 1;
}

/** Reverse of `ratingForRatio`, so a rating can be compared on the same scale. */
export function ratioFromRating(rating: Rating, rule: RatioRule): number {
  switch (rating) {
    case 4:
      return rule.easyRatio;
    case 3:
      return rule.goodRatio;
    case 2:
      return rule.hardRatio;
    default:
      return 0;
  }
}

/**
 * Whether the user accepted the automatic grade or overrode it.
 *
 * Recorded rather than inferred later: "the machine said wrong and the person
 * said good" is the signal that a grading rule needs loosening, and it cannot
 * be recovered from the log once the automatic verdict is not stored. With
 * partial credit the comparison must be against the *ratio's* implied rating,
 * not against a binary pass/fail -- otherwise "Good over a Hard" would be
 * recorded as an override, and "Again over Good" would not be.
 */
export function isOverride(ratio: number | null, rating: Rating, rule: RatioRule): boolean {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return false;
  return rating !== ratingForRatio(ratio, rule);
}

/**
 * The rating an automatic verdict suggests.
 *
 * A fully right or fully wrong answer keeps the user's configured binary
 * ratings (`correctRating` / `wrongRating`), so an upgrade does not silently
 * change how ordinary cards are scheduled. Partial answers are what the ratio
 * table is for.
 */
export function ratingForResult(
  result: Pick<JudgeResult, "correct" | "ratio">,
  rule: { correctRating: Rating; wrongRating: Rating },
  ratios: RatioRule,
): Rating {
  if (result.correct === null) return CORRECT_RATING;
  const ratio = result.ratio;
  if (result.correct === true && (ratio === null || ratio === undefined || ratio >= 1)) {
    return ratingFor(true, rule);
  }
  if (result.correct === false && (ratio === null || ratio === undefined || ratio <= 0)) {
    return ratingFor(false, rule);
  }
  return ratingForRatio(ratio ?? 0, ratios);
}

/** `isOverride`, for a whole verdict rather than a bare ratio. */
export function isOverrideFor(
  result: Pick<JudgeResult, "correct" | "ratio">,
  rating: Rating,
  rule: { correctRating: Rating; wrongRating: Rating },
  ratios: RatioRule,
): boolean {
  if (result.correct === null) return false;
  return rating !== ratingForResult(result, rule, ratios);
}

/** The ratio table a question kind reads: blanks and short answers have their own. */
export function ratioRuleFor(rule: AnswerRule, kind: "blank" | "short"): RatioRule {
  return kind === "blank"
    ? { easyRatio: rule.blankEasyRatio, goodRatio: rule.blankGoodRatio, hardRatio: rule.blankHardRatio }
    : { easyRatio: rule.shortEasyRatio, goodRatio: rule.shortGoodRatio, hardRatio: rule.shortHardRatio };
}

/** The rule, read out of the settings object in one place. */
export function answerRuleFrom(settings: {
  blankCaseSensitive: boolean;
  shortAnswerStrict: boolean;
  shortAnswerOverlap: number;
  choicePartialCredit: boolean;
  blankEasyRatio: number;
  blankGoodRatio: number;
  blankHardRatio: number;
  shortEasyRatio: number;
  shortGoodRatio: number;
  shortHardRatio: number;
  shortRequiredPointFloor: number;
}): AnswerRule {
  return {
    blankCaseSensitive: settings.blankCaseSensitive,
    shortAnswerStrict: settings.shortAnswerStrict,
    shortAnswerOverlap: settings.shortAnswerOverlap,
    choicePartialCredit: settings.choicePartialCredit,
    blankEasyRatio: settings.blankEasyRatio,
    blankGoodRatio: settings.blankGoodRatio,
    blankHardRatio: settings.blankHardRatio,
    shortEasyRatio: settings.shortEasyRatio,
    shortGoodRatio: settings.shortGoodRatio,
    shortHardRatio: settings.shortHardRatio,
    shortRequiredPointFloor: settings.shortRequiredPointFloor,
  };
}

export type { Card };