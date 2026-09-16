/**
 * Cardinality and validation for the card studio, without the DOM.
 *
 * The studio is a form, and a form is where a plugin most easily produces a card
 * that cannot be answered: a multiple choice question with no correct option, a
 * fill-in-the-blank with three blanks and two answers, a short answer with
 * nothing to compare against. Each of those is a card that would sit in the queue
 * forever, so each is refused **before** the note is touched.
 *
 * That ordering is the reason this is a separate module: validation has to run
 * before the marker is written, the marker write is not testable without
 * Obsidian, and a validator buried inside a view class cannot be tested at all.
 *
 * Pure: values in, a verdict out, no Obsidian.
 */

import type { BlankSpec, CardContent, ChoiceOption, KeyPoint, QuestionKind } from "../sdk/src/types";
import { SLOT_RE, fillSlotsExcept, slotsOf, validateTemplate } from "./clozeDraft";

/** What the studio form holds, before it becomes a `CardContent`. */
export interface StudioDraft {
  kind: QuestionKind;
  deck: string;
  tags: string[];
  promptSource: CardContent["promptSource"];
  promptInline: string;
  answer: string;
  options: ChoiceOption[];
  multi: boolean;
  shuffle: boolean;
  blanks: BlankSpec[];
  /** The cloze body with `n` markers; empty for a plain blank card. */
  template: string;
  /** Ask every blank on one card rather than one card per blank. */
  allBlanks: boolean;
  tf: boolean | null;
  keyPoints: KeyPoint[];
  explanation: string;
  body: string;
  accept: string[];
  grader: "self" | "accept";
}

export function emptyDraft(kind: QuestionKind = "recall"): StudioDraft {
  return {
    kind,
    deck: "",
    tags: [],
    // A card made from a selection reads its material from that passage; one
    // made from nothing has to carry its own question.
    promptSource: "live",
    promptInline: "",
    answer: "",
    options: [
      { text: "", correct: false },
      { text: "", correct: false },
    ],
    multi: false,
    shuffle: false,
    blanks: [{ answers: [""] }],
    template: "",
    allBlanks: false,
    tf: null,
    keyPoints: [],
    explanation: "",
    body: "",
    accept: [],
    grader: "self",
  };
}

/** The minimum number of options a choice question needs to be a question. */
export const MIN_OPTIONS = 2;

export interface DraftProblem {
  /** Which kind of problem, so the caller can phrase it in the user's language. */
  code:
    | "no-prompt"
    | "no-answer"
    | "too-few-options"
    | "no-correct-option"
    | "multi-needs-two"
    | "no-blank-answers"
    | "no-truth-value"
    | "no-accept-list"
    | "blank-count-mismatch"
    | "blank-slot-duplicate"
    | "blank-marker-unclosed"
    | "blank-slot-missing";
  /** How many are wrong, when the code says so. */
  count?: number;
  /** The user-facing sentence. Chinese, like the rest of the interface. */
  message: string;
}

/**
 * Is this draft a card yet?
 *
 * Returns **every** problem rather than the first, so the form can mark all the
 * offending fields at once. A user who has to submit four times to learn four
 * things will conclude the form is broken.
 */
export function validateDraft(draft: StudioDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const hasInline = draft.promptInline.trim().length > 0;
  // A blank card's question can be a cloze template rather than the plain
  // inline prompt field; both are self-contained text written in the form.
  const hasTemplate = draft.kind === "blank" && draft.template.trim().length > 0;
  // `live` means the question *is* the linked passage, so it always has one --
  // whether a selection actually exists is the caller's business, because only
  // the caller can see the editor. Refusing here would make the validator
  // disagree with the form about a case it cannot observe.
  const hasPrompt = draft.promptSource === "live" ? true : hasInline || hasTemplate;
  if (!hasPrompt) {
    problems.push({ code: "no-prompt", message: "请填写题干，或把题干来源改成「关联段落」。" });
  }
  if (draft.promptSource === "mixed" && !hasInline && !hasTemplate) {
    problems.push({ code: "no-prompt", message: "题干来源选了「关联段落 + 手写」，请补上手写部分。" });
  }

  switch (draft.kind) {
    case "recall": {
      if (!draft.answer.trim()) {
        problems.push({ code: "no-answer", message: "背诵卡需要答案。" });
      }
      break;
    }
    case "choice": {
      const filled = draft.options.filter((option) => option.text.trim().length > 0);
      if (filled.length < MIN_OPTIONS) {
        problems.push({
          code: "too-few-options",
          count: filled.length,
          message: `选择题至少需要 ${MIN_OPTIONS} 个选项，现在填了 ${filled.length} 个。`,
        });
      }
      const correct = filled.filter((option) => option.correct).length;
      if (correct === 0) {
        problems.push({ code: "no-correct-option", message: "请至少勾选一个正确选项。" });
      }
      if (draft.multi && correct < 2) {
        problems.push({ code: "multi-needs-two", message: "多选题需要勾选两个或更多正确选项。" });
      }
      break;
    }
    case "truefalse": {
      if (typeof draft.tf !== "boolean") {
        problems.push({ code: "no-truth-value", message: "判断题请选择「真」或「假」。" });
      }
      break;
    }
    case "blank": {
      const blanks = draft.blanks.filter((blank) => blank.answers.some((answer) => answer.trim().length > 0));
      if (!blanks.length) {
        problems.push({ code: "no-blank-answers", message: "填空题至少需要一个空及其答案。" });
      }
      const template = draft.template.trim();
      if (template) problems.push(...validateTemplate(template, draft.blanks));
      // "One card asks every blank" only makes sense with holes to ask about.
      // Without the check the card would silently fall back to a single input,
      // which looks like the setting was ignored.
      if (draft.allBlanks && !slotsOf(template).length) {
        problems.push({
          code: "blank-count-mismatch",
          message: "「一张卡问所有空」需要先在题干里圈出至少一个空。",
        });
      }
      break;
    }
    case "short": {
      if (!draft.answer.trim()) {
        problems.push({ code: "no-answer", message: "简答题需要参考答案，否则无从判卷。" });
      }
      break;
    }
    case "essay": {
      const points = draft.keyPoints.filter((point) => point.text.trim().length > 0);
      if (!draft.answer.trim() && !points.length) {
        problems.push({ code: "no-answer", message: "解答或作文卡至少要有参考答案或一条要点。" });
      }
      break;
    }
    case "custom": {
      const accept = draft.accept.filter((entry) => entry.trim().length > 0);
      if (draft.grader === "accept" && !accept.length) {
        problems.push({ code: "no-accept-list", message: "判卷方式选了「接受列表」，请至少填一条可接受答案。" });
      }
      break;
    }
    default:
      break;
  }

  return problems;
}

/**
 * Turn a draft into stored content.
 *
 * Fields that do not belong to the chosen kind are dropped rather than kept as
 * leftover state: a card that is a choice question today and a recall card
 * tomorrow must not keep three invisible options that a later edit could
 * accidentally resurrect.
 */
export function draftToContent(draft: StudioDraft): CardContent {
  const base: CardContent = {
    kind: draft.kind,
    promptSource: draft.promptSource,
  };
  const prompt = draft.promptInline.trim();
  if (prompt) base.promptInline = prompt;
  const explanation = draft.explanation.trim();
  if (explanation) base.explanation = explanation;
  const body = draft.body.trim();
  if (body) base.body = body;

  const answer = draft.answer.trim();
  if (answer && (draft.kind === "recall" || draft.kind === "short" || draft.kind === "essay")) {
    base.answer = answer;
  }

  switch (draft.kind) {
    case "choice":
      base.options = draft.options
        .filter((option) => option.text.trim().length > 0)
        .map((option) => ({ text: option.text.trim(), correct: option.correct }));
      base.multi = draft.multi;
      if (draft.shuffle) base.shuffle = true;
      break;
    case "truefalse":
      if (typeof draft.tf === "boolean") base.tf = draft.tf;
      break;
    case "blank": {
      const template = draft.template.trim();
      const markers = template ? slotsOf(template) : [];
      base.blanks = draft.blanks
        .map((blank, index) => ({
          answers: blank.answers.map((entry) => entry.trim()).filter(Boolean),
          ...(blank.cue && blank.cue.trim() ? { cue: blank.cue.trim() } : {}),
          ...(blank.caseSensitive ? { caseSensitive: true } : {}),
          // The Nth answer belongs to the Nth marker in reading order; storing
          // the ordinal makes that explicit so a later deletion cannot shift it.
          ...(markers.length ? { slot: markers[index] ?? index } : {}),
        }))
        .filter((blank) => blank.answers.length > 0);
      if (template) base.template = template;
      if (draft.allBlanks) base.allBlanks = true;
      break;
    }
    case "essay":
      base.keyPoints = draft.keyPoints
        .filter((point) => point.text.trim().length > 0)
        .map((point) => ({ text: point.text.trim(), required: point.required }));
      break;
    case "custom":
      base.custom = {
        grader: draft.grader,
        ...(draft.grader === "accept"
          ? { accept: draft.accept.map((entry) => entry.trim()).filter(Boolean) }
          : {}),
      };
      break;
    default:
      break;
  }
  return base;
}

/**
 * One card per blank, unless the author asked for them together.
 *
 * A three-blank sentence is three separate things to recall -- knowing two of
 * them is not knowing the sentence -- so splitting stays the default and keeps
 * the card count and the binary grading existing decks already have. When the
 * holes are authored as one sentence the studio can instead ask them all at
 * once; that is an explicit switch (`allBlanks`), never an upgrade surprise.
 *
 * Split cards keep the sentence inline with every other blank filled in, so the
 * one live hole is still in context. Legacy cards without a template keep the
 * old full-width single input exactly as they were.
 */
export function blankCards(draft: StudioDraft): CardContent[] {
  const blanks = draft.blanks.filter((blank) => blank.answers.some((answer) => answer.trim().length > 0));
  if (draft.allBlanks) {
    const one = draftToContent(draft);
    one.allBlanks = true;
    return [one];
  }
  if (blanks.length <= 1) return [draftToContent(draft)];
  const template = draft.template.trim();
  const markers = template ? slotsOf(template) : [];
  return blanks.map((blank, index) => {
    const target = markers.length ? (markers[index] ?? index) : index;
    const content = draftToContent({ ...draft, blanks: [blank], template: "" });
    if (template) {
      content.template = fillSlotsExcept(template, draft.blanks, target);
      content.blanks = [{ ...blank, slot: target }];
    }
    // Recorded so the card can say which blank it asks about.
    content.explanation = [draft.explanation.trim(), `第 ${index + 1} 个空`].filter(Boolean).join("  ");
    return content;
  });
}
/** A one-line summary for the card list and the block picker. */
export function previewOf(draft: StudioDraft): string {
  const template = draft.kind === "blank" ? draft.template.replace(SLOT_RE, "") : "";
  const source = template.trim()
    ? template
    : draft.promptSource === "inline"
      ? draft.promptInline
      : [draft.promptInline, draft.body].filter(Boolean).join(" ");
  const clean = source.replace(/[#*`>[\]]/g, "").replace(/\s+/g, " ").trim();
  if (clean) return clean.length <= 80 ? clean : `${clean.slice(0, 79)}…`;
  const answer = draft.answer.replace(/\s+/g, " ").trim();
  return answer.length <= 80 ? answer : `${answer.slice(0, 79)}…`;
}

/** The label a question kind shows in the interface. */
export const KIND_LABEL: Record<QuestionKind, string> = {
  recall: "背诵",
  choice: "选择",
  blank: "填空",
  truefalse: "判断",
  short: "简答",
  essay: "解答/作文",
  custom: "自定义",
};

/** Every kind, in the order the studio offers them. */
export const ALL_KINDS: QuestionKind[] = ["recall", "choice", "blank", "truefalse", "short", "essay", "custom"];

/** A blank to start from when the studio switches to the blank kind. */
export function newBlank(): BlankSpec {
  return { answers: [""] };
}
