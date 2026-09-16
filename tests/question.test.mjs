/**
 * Grading, tested where it is decided.
 *
 * These are property-style assertions about a pure function: given this card and
 * this response, is the verdict right? Every kind gets the same treatment, which
 * is only possible because `judge` touches nothing but its arguments.
 *
 * The cases worth reading are the ones pinning down *conservatism*. Being marked
 * wrong wrongly costs the user one keypress; being marked right wrongly teaches
 * the scheduler a lie. So the ambiguous inputs -- a half-remembered definition, a
 * padded answer, a wrong option among the right ones -- all have explicit tests
 * saying which way they fall.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_ANSWER_RULE,
  DEFAULT_RATIO_RULE,
  acceptedShortAnswers,
  bigrams,
  containsAll,
  isOverride,
  isOverrideFor,
  judge,
  normalizeAnswer,
  optionLetter,
  overlapRatio,
  ratingFor,
  ratingForRatio,
  ratingForResult,
  ratioFromRating,
  answerRuleFrom,
} from "../.build/question.js";

const choice = (options, multi = false) => ({
  kind: "choice",
  promptSource: "inline",
  options: options.map(([text, correct]) => ({ text, correct })),
  multi,
});
const tf = (value) => ({ kind: "truefalse", promptSource: "inline", tf: value });
const blank = (answers, cue) => ({ kind: "blank", promptSource: "inline", blanks: [{ answers, cue }] });
const short = (answer, extra = {}) => ({ kind: "short", promptSource: "inline", answer, ...extra });
const custom = (accept, grader = "accept") => ({ kind: "custom", promptSource: "inline", custom: { grader, accept } });

const picked = (...selected) => ({ kind: "choice", selected });
const typed = (text) => ({ kind: "text", text });
const said = (value) => ({ kind: "boolean", value });
const rule = (overrides = {}) => ({ ...DEFAULT_ANSWER_RULE, ...overrides });

// -- normalisation ----------------------------------------------------------

test("normalisation folds the differences a person cannot reproduce", () => {
  assert.equal(normalizeAnswer("  Paris  "), "paris");
  assert.equal(normalizeAnswer("Paris", true), "Paris");
  assert.equal(normalizeAnswer("a\u3000b"), "a b");
  assert.equal(normalizeAnswer("a\u00a0b"), "a b");
  assert.equal(normalizeAnswer("a\nb"), "a b");
  assert.equal(normalizeAnswer("a   b"), "a b");
});

test("full-width punctuation matches its half-width twin", () => {
  assert.equal(normalizeAnswer("甲，乙"), normalizeAnswer("甲,乙"));
  assert.equal(normalizeAnswer("甲。"), normalizeAnswer("甲."));
  assert.equal(normalizeAnswer("（甲）"), normalizeAnswer("(甲)"));
  assert.equal(normalizeAnswer("甲？"), "甲?");
  assert.equal(normalizeAnswer("甲！"), "甲!");
  assert.equal(normalizeAnswer("什么：这样"), "什么:这样");
});

test("full-width Latin letters fold to ASCII", () => {
  assert.equal(normalizeAnswer("Ｐａｒｉｓ"), "paris");
});

test("normalisation is idempotent", () => {
  const once = normalizeAnswer("  甲：乙 。 ");
  assert.equal(normalizeAnswer(once), once);
});

// -- overlap ----------------------------------------------------------------

test("bigrams are character pairs, not words", () => {
  assert.deepEqual(bigrams("abcd"), ["ab", "bc", "cd"]);
  assert.deepEqual(bigrams("ab"), ["ab"]);
  assert.deepEqual(bigrams("a"), ["a"]);
  assert.deepEqual(bigrams(""), []);
  // Whitespace is not part of the measure: a wrapped answer is not a wrong one.
  assert.deepEqual(bigrams("a b"), ["ab"]);
});

test("overlap is measured against the expected answer, not the given one", () => {
  // The expected phrase is fully present, so a padded answer still scores 1.0.
  assert.equal(overlapRatio("剩余价值", "资本家占有了剩余价值，这是全部内容"), 1);
  // Half of the expected bigrams are missing.
  const half = overlapRatio("资本家无偿占有剩余价值", "资本家占有了");
  assert.ok(half > 0 && half < 1, `expected a partial score, got ${half}`);
  assert.equal(overlapRatio("", "anything"), 0);
  assert.equal(overlapRatio("abc", ""), 0);
});

test("an answer that repeats a bigram cannot count it twice", () => {
  // "ababab" has plenty of raw matches for "abab", but a multiset comparison
  // must still notice that the whole expected string is not there twice over.
  assert.equal(overlapRatio("abcd", "abcdabcd"), 1);
  assert.ok(overlapRatio("abcd", "ab") < 1);
});

test("containsAll requires every phrase, in any order", () => {
  assert.equal(containsAll("资本家无偿占有了剩余价值", ["剩余价值", "无偿"]), true);
  assert.equal(containsAll("资本家占有了剩余价值", ["剩余价值", "无偿"]), false);
  assert.equal(containsAll("anything", []), true);
});

// -- choice -----------------------------------------------------------------

test("a single-answer question is right only when exactly that option is picked", () => {
  const card = choice([["甲", false], ["乙", true], ["丙", false]]);
  assert.equal(judge(card, picked(1), rule()).correct, true);
  assert.equal(judge(card, picked(0), rule()).correct, false);
  assert.equal(judge(card, picked(1, 2), rule()).correct, false);
  assert.equal(judge(card, picked(), rule()).correct, false);
});

test("the recorded response reads as letters, not indices", () => {
  const card = choice([["甲", false], ["乙", true], ["丙", false]]);
  assert.equal(judge(card, picked(1), rule()).responseText, "B");
  assert.equal(judge(card, picked(0, 2), rule()).responseText, "AC");
  assert.equal(optionLetter(0), "A");
  assert.equal(optionLetter(25), "Z");
});

test("the response is recorded even when the options are malformed", () => {
  // A card with no correct option cannot be graded, but it can still be
  // answered, and the wrong list should be able to say what was picked.
  const card = choice([["甲", false], ["乙", false]]);
  const result = judge(card, picked(0), rule());
  assert.equal(result.correct, null);
  assert.equal(result.responseText, "A");
});

test("multi-select requires every correct option", () => {
  const card = choice([["甲", true], ["乙", true], ["丙", false]], true);
  assert.equal(judge(card, picked(0, 1), rule()).correct, true);
  assert.equal(judge(card, picked(0), rule()).correct, false); // missed one
  assert.equal(judge(card, picked(0, 1, 2), rule()).correct, false); // extra
});

test("a wrong option is never partially right, whatever the setting says", () => {
  const card = choice([["甲", true], ["乙", true], ["丙", false]], true);
  const partial = rule({ choicePartialCredit: true });
  assert.equal(judge(card, picked(0, 2), partial).correct, false);
  assert.equal(judge(card, picked(2), partial).correct, false);
});

test("partial credit only applies when more than one option is correct", () => {
  const card = choice([["甲", true], ["乙", true], ["丙", false]], true);
  assert.equal(judge(card, picked(0), rule({ choicePartialCredit: true })).correct, true);
  // With a single correct option there is nothing to be partial about.
  const single = choice([["甲", true], ["乙", false]]);
  assert.equal(judge(single, picked(1), rule({ choicePartialCredit: true })).correct, false);
  assert.equal(judge(single, picked(), rule({ choicePartialCredit: true })).correct, false);
});

test("selecting an option twice is the same as selecting it once", () => {
  const card = choice([["甲", true], ["乙", false]]);
  assert.equal(judge(card, picked(0, 0), rule()).correct, true);
  assert.equal(judge(card, picked(0, 0), rule()).responseText, "A");
});

// -- true / false -----------------------------------------------------------

test("true / false compares the choice with the stored truth value", () => {
  assert.equal(judge(tf(true), said(true), rule()).correct, true);
  assert.equal(judge(tf(true), said(false), rule()).correct, false);
  assert.equal(judge(tf(false), said(false), rule()).correct, true);
});

test("answering true / false with nothing counts as wrong", () => {
  const result = judge(tf(true), { kind: "none" }, rule());
  assert.equal(result.correct, false);
  assert.equal(result.responseText, "（未作答）");
});

test("a true / false card with no stored value cannot be graded", () => {
  assert.equal(judge({ kind: "truefalse", promptSource: "inline" }, said(true), rule()).correct, null);
});

// -- blank ------------------------------------------------------------------

test("a blank accepts any of its answers", () => {
  const card = blank(["剩余价值", "剩余价值量"]);
  assert.equal(judge(card, typed("剩余价值"), rule()).correct, true);
  assert.equal(judge(card, typed("剩余价值量"), rule()).correct, true);
  assert.equal(judge(card, typed("交换价值"), rule()).correct, false);
});

test("a blank ignores surrounding whitespace and case", () => {
  const card = blank(["Paris"]);
  assert.equal(judge(card, typed("  paris  "), rule()).correct, true);
  assert.equal(judge(card, typed("paris"), rule({ blankCaseSensitive: true })).correct, false);
  assert.equal(judge(card, typed("Paris"), rule({ blankCaseSensitive: true })).correct, true);
});

test("a per-blank case setting beats the global one", () => {
  const card = { kind: "blank", promptSource: "inline", blanks: [{ answers: ["Paris"], caseSensitive: true }] };
  assert.equal(judge(card, typed("paris"), rule()).correct, false);
});

test("a blank is not judged loosely", () => {
  // Deliberately: a blank is a recall of one exact item. Accepting a near miss
  // here would let a half-remembered term graduate.
  const card = blank(["剩余价值"]);
  assert.equal(judge(card, typed("资本家占有的剩余价值"), rule()).correct, false);
});

test("an empty answer to a blank is wrong, not ungraded", () => {
  const result = judge(blank(["甲"]), typed(""), rule());
  assert.equal(result.correct, false);
  assert.equal(result.responseText, "");
});

test("a blank card with no answers cannot be graded", () => {
  assert.equal(judge(blank([]), typed("甲"), rule()).correct, null);
  assert.equal(judge(blank(["   "]), typed("甲"), rule()).correct, null);
});

// -- short -------------------------------------------------------------------

test("a short answer accepts an exact match after normalisation", () => {
  const card = short("榨取剩余价值");
  assert.equal(judge(card, typed("榨取剩余价值"), rule()).correct, true);
  assert.equal(judge(card, typed(" 榨取剩余价值 "), rule()).correct, true);
});

test("strict mode refuses anything that is not an exact match", () => {
  const card = short("榨取剩余价值");
  const strict = rule({ shortAnswerStrict: true });
  assert.equal(judge(card, typed("资本家榨取剩余价值"), strict).correct, false);
  assert.equal(judge(card, typed("资本家榨取剩余价值"), rule()).correct, true);
});

test("loose mode accepts a near miss above the overlap threshold", () => {
  const card = short("资本家无偿占有剩余价值");
  assert.equal(judge(card, typed("资本家无偿占有了剩余价值"), rule()).correct, true);
  // A different claim entirely must not pass.
  assert.equal(judge(card, typed("剩余价值是劳动创造的"), rule()).correct, false);
});

test("the overlap threshold is a setting and it decides the borderline cases", () => {
  const card = short("资本家无偿占有剩余价值");
  const answer = "资本家占有";
  const lenient = rule({ shortAnswerOverlap: 0.3 });
  const harsh = rule({ shortAnswerOverlap: 0.95 });
  assert.equal(judge(card, typed(answer), lenient).correct, true);
  assert.equal(judge(card, typed(answer), harsh).correct, false);
});

test("a padded answer that contains the expected phrase is accepted", () => {
  // Asymmetry in action: extra words are not a wrong answer, because the
  // question asked whether the expected content is present.
  const card = short("剩余价值");
  assert.equal(judge(card, typed("我认为答案是剩余价值，因为资本家无偿占有了它"), rule()).correct, true);
});

test("required key points are a whitelist, checked before overlap", () => {
  const card = short("资本家无偿占有剩余价值", {
    keyPoints: [
      { text: "剩余价值", required: true },
      { text: "无偿", required: true },
    ],
  });
  assert.equal(judge(card, typed("资本家无偿占有了剩余价值"), rule()).correct, true);
  // Contains "剩余价值" but never says the appropriation is unpaid.
  assert.equal(judge(card, typed("资本家占有了剩余价值"), rule()).correct, false);
  // Only one key point but padded with the reference answer text.
  assert.equal(judge(card, typed("剩余价值"), rule()).correct, false);
});

test("an optional key point is not required", () => {
  const card = short("剩余价值", { keyPoints: [{ text: "无偿", required: false }] });
  assert.equal(judge(card, typed("剩余价值"), rule()).correct, true);
});

test("a multi-line reference answer offers each line as an alternative", () => {
  const card = short("剩余价值\n剩余价值量");
  assert.deepEqual(acceptedShortAnswers(card), ["剩余价值", "剩余价值量", "剩余价值\n剩余价值量"]);
  assert.equal(judge(card, typed("剩余价值量"), rule()).correct, true);
});

test("an explicit accept list wins over the reference answer", () => {
  const card = short("参考", { custom: { accept: ["甲", "乙"] } });
  assert.deepEqual(acceptedShortAnswers(card), ["甲", "乙"]);
  assert.equal(judge(card, typed("甲"), rule()).correct, true);
  assert.equal(judge(card, typed("参考"), rule()).correct, false);
});

test("a short-answer card with nothing to compare against is ungraded", () => {
  assert.equal(judge(short(""), typed("任何"), rule()).correct, null);
});

// -- self-assessed kinds -----------------------------------------------------

test("recall and essay are never graded automatically", () => {
  assert.equal(judge({ kind: "recall", promptSource: "live" }, { kind: "none" }, rule()).correct, null);
  assert.equal(judge({ kind: "essay", promptSource: "live", answer: "x" }, typed("y"), rule()).correct, null);
});

test("an unknown kind falls back to self-assessment rather than throwing", () => {
  assert.equal(judge({ kind: "mystery", promptSource: "inline" }, typed("x"), rule()).correct, null);
});

// -- custom ------------------------------------------------------------------

test("a custom card with an accept list grades itself", () => {
  const card = custom(["剩余价值", "surplus value"]);
  assert.equal(judge(card, typed("剩余价值"), rule()).correct, true);
  assert.equal(judge(card, typed("Surplus Value"), rule()).correct, true);
  assert.equal(judge(card, typed("交换价值"), rule()).correct, false);
});

test("a custom card set to self-assessment is left alone", () => {
  assert.equal(judge(custom(["甲"], "self"), typed("甲"), rule()).correct, null);
  assert.equal(judge({ kind: "custom", promptSource: "inline" }, typed("甲"), rule()).correct, null);
});

// -- rating ------------------------------------------------------------------

test("an automatic verdict maps to the configured rating", () => {
  const defaults = { correctRating: 3, wrongRating: 1 };
  assert.equal(ratingFor(true, defaults), 3);
  assert.equal(ratingFor(false, defaults), 1);
  assert.equal(ratingFor(true, { correctRating: 4, wrongRating: 2 }), 4);
});

test("ratio boundaries map to the four ratings", () => {
  const rule = DEFAULT_RATIO_RULE;
  assert.equal(ratingForRatio(1, rule), 4);
  assert.equal(ratingForRatio(0.99, rule), 3);
  assert.equal(ratingForRatio(0.75, rule), 3);
  assert.equal(ratingForRatio(0.74, rule), 2);
  assert.equal(ratingForRatio(0.4, rule), 2);
  assert.equal(ratingForRatio(0.39, rule), 1);
  assert.equal(ratingForRatio(0, rule), 1);
  // Out-of-range and NaN never produce a rating outside the four.
  assert.equal(ratingForRatio(-1, rule), 1);
  assert.equal(ratingForRatio(2, rule), 4);
  assert.equal(ratingForRatio(Number.NaN, rule), 1);
});

test("rating to ratio and back is the identity on all four ratings", () => {
  for (const rating of [1, 2, 3, 4]) {
    assert.equal(ratingForRatio(ratioFromRating(rating, DEFAULT_RATIO_RULE), DEFAULT_RATIO_RULE), rating);
  }
});

test("an override is recorded against the ratio's implied rating", () => {
  const rule = DEFAULT_RATIO_RULE;
  // Full and zero scores are unambiguous.
  assert.equal(isOverride(1, 4, rule), false);
  assert.equal(isOverride(1, 3, rule), true);
  assert.equal(isOverride(0, 1, rule), false);
  assert.equal(isOverride(0, 4, rule), true);
  // Partial credit: Good over a Hard ratio is an override; Again over Good is too.
  assert.equal(isOverride(0.5, 2, rule), false);
  assert.equal(isOverride(0.5, 3, rule), true);
  assert.equal(isOverride(0.8, 3, rule), false);
  assert.equal(isOverride(0.8, 1, rule), true);
  // No ratio: a self-assessed card has nothing to disagree with.
  assert.equal(isOverride(null, 1, rule), false);
  assert.equal(isOverride(null, 4, rule), false);
});

test("the whole verdict's implied rating keeps binary settings for ordinary cards", () => {
  const binary = { correctRating: 3, wrongRating: 1 };
  const ratios = DEFAULT_RATIO_RULE;
  assert.equal(ratingForResult({ correct: true, ratio: 1 }, binary, ratios), 3);
  assert.equal(ratingForResult({ correct: false, ratio: 0 }, binary, ratios), 1);
  assert.equal(ratingForResult({ correct: null, ratio: null }, binary, ratios), 3);
  // Partial credit falls through to the ratio table.
  assert.equal(ratingForResult({ correct: false, ratio: 0.8 }, binary, ratios), 3);
  assert.equal(ratingForResult({ correct: false, ratio: 0.5 }, binary, ratios), 2);
  assert.equal(ratingForResult({ correct: false, ratio: 0.2 }, binary, ratios), 1);
});

test("override detection over a whole verdict covers all four combinations", () => {
  const binary = { correctRating: 3, wrongRating: 1 };
  const ratios = DEFAULT_RATIO_RULE;
  const full = { correct: true, ratio: 1 };
  const partial = { correct: false, ratio: 0.5 };
  // accepted -> not an override; changed -> an override; for both verdicts.
  assert.equal(isOverrideFor(full, 3, binary, ratios), false);
  assert.equal(isOverrideFor(full, 2, binary, ratios), true);
  assert.equal(isOverrideFor(partial, 2, binary, ratios), false);
  assert.equal(isOverrideFor(partial, 1, binary, ratios), true);
  // A self-assessed result has no automatic verdict to override.
  assert.equal(isOverrideFor({ correct: null, ratio: null }, 4, binary, ratios), false);
});

test("the rule is read out of the settings object", () => {
  const read = answerRuleFrom({
    blankCaseSensitive: true,
    shortAnswerStrict: true,
    shortAnswerOverlap: 0.5,
    choicePartialCredit: true,
    blankEasyRatio: 1,
    blankGoodRatio: 0.7,
    blankHardRatio: 0.35,
    shortEasyRatio: 1,
    shortGoodRatio: 0.6,
    shortHardRatio: 0.3,
    shortRequiredPointFloor: 0.5,
  });
  assert.deepEqual(read, {
    blankCaseSensitive: true,
    shortAnswerStrict: true,
    shortAnswerOverlap: 0.5,
    choicePartialCredit: true,
    blankEasyRatio: 1,
    blankGoodRatio: 0.7,
    blankHardRatio: 0.35,
    shortEasyRatio: 1,
    shortGoodRatio: 0.6,
    shortHardRatio: 0.3,
    shortRequiredPointFloor: 0.5,
  });
  // And the defaults are the conservative ones.
  assert.equal(DEFAULT_ANSWER_RULE.choicePartialCredit, false);
  assert.equal(DEFAULT_ANSWER_RULE.shortAnswerStrict, false);
  assert.equal(DEFAULT_ANSWER_RULE.blankCaseSensitive, false);
  assert.ok(DEFAULT_ANSWER_RULE.shortAnswerOverlap >= 0.8);
  assert.equal(DEFAULT_ANSWER_RULE.shortRequiredPointFloor, 0);
});

test("grading the same card twice gives the same answer", () => {
  const card = choice([["甲", true], ["乙", false]]);
  const inputs = [picked(0), picked(1), picked()];
  for (const input of inputs) {
    const first = judge(card, input, rule());
    const second = judge(card, input, rule());
    assert.deepEqual(first, second);
  }
});

// -- partial credit -----------------------------------------------------------

const blankMulti = (template, blanks) => ({ kind: "blank", promptSource: "inline", template, blanks });
const graded = (values) => ({ kind: "blanks", values });
// The cloze markers are written as escapes so they survive transport intact.
const O = "\u27E6";
const C = "\u27E7";

test("a multi-blank card grades every hole and reports each one", () => {
  const card = blankMulti(`甲${O}0${C}乙${O}1${C}丙`, [{ answers: ["A"] }, { answers: ["B"] }]);
  const all = judge(card, graded([{ slot: 0, text: "A" }, { slot: 1, text: "B" }]), rule());
  assert.equal(all.correct, true);
  assert.equal(all.ratio, 1);
  assert.equal(all.items.length, 2);
  assert.deepEqual(all.items.map((item) => item.label), ["第 1 空", "第 2 空"]);
  const half = judge(card, graded([{ slot: 0, text: "A" }, { slot: 1, text: "Z" }]), rule());
  assert.equal(half.correct, false);
  assert.equal(half.ratio, 0.5);
  assert.equal(half.items[1].correct, false);
  assert.equal(half.items[1].given, "Z");
  assert.equal(half.items[1].expected, "B");
});

test("the order holes are filled in does not change the grade", () => {
  const card = blankMulti(`甲${O}0${C}乙${O}1${C}丙`, [{ answers: ["A"] }, { answers: ["B"] }]);
  const forward = judge(card, graded([{ slot: 0, text: "A" }, { slot: 1, text: "B" }]), rule());
  const backward = judge(card, graded([{ slot: 1, text: "B" }, { slot: 0, text: "A" }]), rule());
  assert.deepEqual(forward, backward);
});

test("an explicit slot survives answers being stored out of order", () => {
  const card = blankMulti(`甲${O}0${C}乙${O}1${C}丙`, [
    { answers: ["B"], slot: 1 },
    { answers: ["A"], slot: 0 },
  ]);
  assert.equal(judge(card, graded([{ slot: 0, text: "A" }, { slot: 1, text: "B" }]), rule()).correct, true);
});

test("a marker with no answer is a data problem, not a wrong answer", () => {
  const card = blankMulti(`甲${O}0${C}乙${O}1${C}丙`, [{ answers: ["A"] }]);
  const result = judge(card, graded([{ slot: 0, text: "A" }, { slot: 1, text: "B" }]), rule());
  assert.equal(result.correct, null);
  assert.equal(result.ratio, null);
  assert.equal(result.items[1].expected, "（缺少答案）");
});

test("blank answers are still exact, and a missing blank answer is wrong rather than ungraded", () => {
  const card = blankMulti(`甲${O}0${C}`, [{ answers: ["剩余价值"] }]);
  assert.equal(judge(card, graded([{ slot: 0, text: "资本家占有的剩余价值" }]), rule()).correct, false);
  const empty = judge(card, graded([{ slot: 0, text: "" }]), rule());
  assert.equal(empty.correct, false);
  assert.equal(empty.ratio, 0);
});

test("short answers score required and optional key points separately", () => {
  const card = short("标准答案", {
    keyPoints: [
      { text: "资本家", required: true },
      { text: "无偿", required: true },
      { text: "剩余价值", required: true },
    ],
  });
  const all = judge(card, typed("资本家无偿占有剩余价值"), rule());
  assert.equal(all.correct, true);
  assert.equal(all.ratio, 1);

  const two = judge(card, typed("资本家占有剩余价值"), rule());
  assert.equal(two.correct, false);
  assert.ok(Math.abs(two.ratio - 2 / 3) < 1e-9);
  assert.equal(two.items.filter((item) => item.correct).length, 2);

  const one = judge(card, typed("剩余价值"), rule());
  assert.ok(Math.abs(one.ratio - 1 / 3) < 1e-9);
  assert.equal(one.correct, false);
});

test("key point order never matters", () => {
  const card = short("标准答案", {
    keyPoints: [
      { text: "甲", required: true },
      { text: "乙", required: true },
    ],
  });
  assert.equal(judge(card, typed("乙甲"), rule()).correct, true);
  assert.equal(judge(card, typed("甲乙"), rule()).correct, true);
});

test("strict mode still gives partial credit for key points", () => {
  const card = short("标准答案", {
    keyPoints: [
      { text: "甲", required: true },
      { text: "乙", required: true },
    ],
  });
  const strict = rule({ shortAnswerStrict: true });
  assert.equal(judge(card, typed("甲乙"), strict).correct, true);
  const partial = judge(card, typed("甲"), strict);
  assert.equal(partial.correct, false);
  assert.ok(Math.abs(partial.ratio - 0.5) < 1e-9);
  // Without key points, strict refuses to guess from overlap at all.
  const free = short("剩余价值");
  assert.equal(judge(free, typed("剩余价值被资本家无偿占有"), strict).correct, false);
  assert.equal(judge(free, typed("剩余价值被资本家无偿占有"), rule()).correct, true);
});

test("the required-point floor can veto optional-point compensation", () => {
  const card = short("标准答案", {
    keyPoints: [
      { text: "甲", required: true },
      { text: "乙", required: true },
      { text: "丙", required: true },
      { text: "丁", required: false },
    ],
  });
  const floor = rule({ shortRequiredPointFloor: 0.6 });
  const result = judge(card, typed("甲丁"), floor);
  assert.equal(result.correct, false);
  assert.ok(Math.abs(result.ratio - 1 / 3) < 1e-9);
  // Disabled by default: the same answer gets the optional point's weight.
  const open = judge(card, typed("甲丁"), rule());
  assert.equal(open.ratio, (1 / 3) * 0.7 + 1 * 0.3);
});

test("the items table always carries the evidence for a verdict", () => {
  const card = blankMulti(`甲${O}0${C}`, [{ answers: ["A"] }]);
  const result = judge(card, graded([{ slot: 0, text: "A" }]), rule());
  assert.equal(result.items[0].label, "第 1 空");
  assert.equal(result.items[0].given, "A");
  assert.equal(result.items[0].expected, "A");
  assert.equal(result.items[0].ratio, 1);
});