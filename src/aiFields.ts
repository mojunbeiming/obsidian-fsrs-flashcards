/**
 * One-field generation: the prompt for "write this part", and the write-back.
 *
 * The extraction pass fills a whole card from material; this pass exists for the
 * other direction -- the card exists already, and the user wants one part of it
 * completed, rewritten or explained. The two must not share a prompt: an
 * extractor asked to "improve the explanation" would be free to change the
 * question, and a field generator that listed every field would tempt the model
 * to return a new card instead of the one part it was asked for.
 *
 * What is shared is the rule: only the card's own information plus the user's
 * instruction, never invented facts. `answerReady` is the local half of that
 * rule -- an explanation of an answer the user has not confirmed is an
 * explanation of the model's guess, so the button is disabled before the request
 * is built rather than refused after it is paid for.
 *
 * Pure: no Obsidian, no DOM, no transport.
 */

import { AI_JSON_ONLY_RULE, extractJsonObject, joinPrompt } from "../sdk/src/ai/aiOutput";
import type { ChoiceOption, KeyPoint } from "../sdk/src/types";
import { KIND_LABEL, draftToContent, validateDraft, type StudioDraft } from "./studio";

export type AiFieldTarget = "prompt" | "answer" | "options" | "explanation" | "keyPoints";

export const AI_FIELD_LABEL: Record<AiFieldTarget, string> = {
  prompt: "题干",
  answer: "答案",
  options: "选项",
  explanation: "解析",
  keyPoints: "要点",
};

export interface FieldPromptInput {
  target: AiFieldTarget;
  /** The user's own instruction; the dialog supplies it and may leave it empty. */
  instruction: string;
  draft: StudioDraft;
  /** The linked passage when there is one, so generation can stay grounded. */
  sourceExcerpt?: string;
  language?: string;
}

/** Whether the card has an answer yet. The explanation gate reads this. */
export function answerReady(draft: StudioDraft): boolean {
  switch (draft.kind) {
    case "choice":
      return draft.options.some((option) => option.text.trim().length > 0 && option.correct);
    case "truefalse":
      return typeof draft.tf === "boolean";
    case "blank":
      return draft.blanks.some((blank) => blank.answers.some((answer) => answer.trim().length > 0));
    case "recall":
    case "short":
    case "essay":
    case "custom":
      return (
        draft.answer.trim().length > 0 ||
        draft.keyPoints.some((point) => point.text.trim().length > 0) ||
        draft.accept.some((entry) => entry.trim().length > 0)
      );
    default:
      return draft.answer.trim().length > 0;
  }
}

/** Trim text to a budget, marking the cut with ASCII dots so it is visible. */
function clip(text: string, limit: number): string {
  const clean = text.trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit)}...`;
}

/**
 * The card as context, capped so an essay's own explanation cannot fill the
 * window the new field needs. The cap is per line, not per card, because which
 * line is long is exactly what the model needs to see.
 */
export function cardContext(draft: StudioDraft, limit = 1200): string {
  const content = draftToContent(draft);
  const lines: string[] = [`题型：${KIND_LABEL[draft.kind]}`];
  if (content.promptInline) lines.push(`题干/总结：${clip(content.promptInline, limit)}`);
  if (content.template) lines.push(`填空模板：${clip(content.template, limit)}`);
  if (content.options?.length) {
    lines.push(
      `选项：${content.options
        .map((option, index) => `${String.fromCharCode(65 + index)}. ${clip(option.text, 200)}${option.correct ? "（正确）" : ""}`)
        .join("；")}`,
    );
  }
  if (typeof content.tf === "boolean") lines.push(`判断：${content.tf ? "正确" : "错误"}`);
  if (content.answer) lines.push(`答案：${clip(content.answer, limit)}`);
  if (content.keyPoints?.length) lines.push(`要点：${content.keyPoints.map((point) => clip(point.text, 200)).join("；")}`);
  if (content.explanation) lines.push(`现有解析：${clip(content.explanation, limit)}`);
  if (content.body) lines.push(`卡片正文：${clip(content.body, limit)}`);
  return lines.join("\n");
}

/** The JSON shape one target expects back. */
function replyShape(target: AiFieldTarget): string {
  if (target === "options") return '{"value":[{"text":"...","correct":true}]}';
  if (target === "keyPoints") return '{"value":[{"text":"...","required":true}]}';
  return '{"value":"..."}';
}

export function buildFieldPrompts(input: FieldPromptInput): { system: string; user: string } {
  const label = AI_FIELD_LABEL[input.target];
  const system = joinPrompt(
    "你是一个帮助中文学习者完善闪卡的助手。",
    `只生成这张卡的「${label}」部分，不要改动其它部分，也不要重新输出整张卡。`,
    "只能依据卡片已有信息和用户的要求。不得编造事实、答案、出处；看不出来的地方就让内容保持保守。",
    `语言：${input.language ?? "与卡片一致"}；术语保留原文。`,
    `只输出一个 JSON 对象：${replyShape(input.target)}。`,
    AI_JSON_ONLY_RULE,
  );
  const user = joinPrompt(
    "卡片现状：",
    cardContext(input.draft),
    input.sourceExcerpt
      ? joinPrompt("关联材料（节选）：", "---", clip(input.sourceExcerpt, 3000), "---")
      : "",
    `本次只生成「${label}」这一个部分。`,
    input.instruction.trim() ? `用户要求：${input.instruction.trim()}` : "用户没有额外要求，按最有助于复习和记忆的方式写。",
    input.target === "explanation"
      ? "解析用 Markdown 分节，可以包含：## 解析 / ## 要点 / ## 理解 / ## 记忆技巧。"
      : "",
    input.target === "options" && input.draft.kind === "choice"
      ? "选项保持 2-6 个；哪些是正确项依据卡片现有的答案或正确项标记，不要自己改判。"
      : "",
    input.target === "keyPoints" ? "每条要点写成一个对象，required 表示是否必须答到。" : "",
  );
  return { system, user };
}

/** The explanation request, which is the field request with the section list folded in. */
export function buildExplanationPrompts(
  draft: StudioDraft,
  options: { parts: string[]; instruction?: string; sourceExcerpt?: string },
): { system: string; user: string } {
  const parts = options.parts.length ? options.parts : ["解析", "要点"];
  const instruction = [options.instruction?.trim(), `分节包含：${parts.join(" / ")}。`]
    .filter(Boolean)
    .join(" ");
  return buildFieldPrompts({
    target: "explanation",
    instruction,
    draft,
    sourceExcerpt: options.sourceExcerpt,
  });
}

export type FieldParseResult =
  | { ok: true; value: string | ChoiceOption[] | KeyPoint[] }
  | { ok: false; reason: string; excerpt?: string };

export function parseFieldReply(replyText: string, target: AiFieldTarget): FieldParseResult {
  const extracted = extractJsonObject(replyText);
  if (!extracted.ok) return { ok: false, reason: extracted.reason, excerpt: extracted.excerpt };
  const value = (extracted.value as { value?: unknown }).value;
  if (target === "options") {
    const options = asOptions(value);
    return options ? { ok: true, value: options } : { ok: false, reason: "回复里没有可用的选项数组。" };
  }
  if (target === "keyPoints") {
    const points = asKeyPoints(value);
    return points ? { ok: true, value: points } : { ok: false, reason: "回复里没有可用的要点数组。" };
  }
  const text = typeof value === "string" ? value.trim() : "";
  return text ? { ok: true, value: text } : { ok: false, reason: "回复里没有文本内容。" };
}

function asOptions(value: unknown): ChoiceOption[] | null {
  if (!Array.isArray(value)) return null;
  const kept: ChoiceOption[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as { text?: unknown; correct?: unknown };
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (!text) continue;
    kept.push({ text, correct: raw.correct === true });
  }
  return kept.length ? kept : null;
}

function asKeyPoints(value: unknown): KeyPoint[] | null {
  if (!Array.isArray(value)) return null;
  const kept: KeyPoint[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as { text?: unknown; required?: unknown };
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (!text) continue;
    kept.push({ text, required: raw.required === true });
  }
  return kept.length ? kept : null;
}

function cloneDraft(draft: StudioDraft): StudioDraft {
  return {
    ...draft,
    tags: [...draft.tags],
    options: draft.options.map((option) => ({ ...option })),
    blanks: draft.blanks.map((blank) => ({ ...blank, answers: [...blank.answers] })),
    keyPoints: draft.keyPoints.map((point) => ({ ...point })),
    accept: [...draft.accept],
  };
}

export interface FieldApplyResult {
  draft: StudioDraft;
  /** The validator's messages after the write, so the panel can mark the field. */
  problems: string[];
}

/**
 * Write one field back into a draft, leaving every other field untouched.
 *
 * A value of the wrong shape is ignored rather than coerced: the alternative --
 * writing `[object Object]` into an answer -- looks like a successful generation
 * and is exactly the failure the parse step exists to prevent.
 */
export function applyFieldValue(draft: StudioDraft, target: AiFieldTarget, value: unknown): FieldApplyResult {
  const next = cloneDraft(draft);
  switch (target) {
    case "prompt":
      if (typeof value === "string" && value.trim()) next.promptInline = value.trim();
      break;
    case "answer":
      if (typeof value === "string" && value.trim()) next.answer = value.trim();
      break;
    case "explanation":
      if (typeof value === "string" && value.trim()) next.explanation = value.trim();
      break;
    case "options":
      if (Array.isArray(value) && value.length) {
        next.options = value
          .filter((entry): entry is ChoiceOption => Boolean(entry) && typeof entry === "object")
          .map((entry) => ({ text: String(entry.text ?? "").trim(), correct: entry.correct === true }))
          .filter((entry) => entry.text.length > 0);
      }
      break;
    case "keyPoints":
      if (Array.isArray(value) && value.length) {
        next.keyPoints = value
          .filter((entry): entry is KeyPoint => Boolean(entry) && typeof entry === "object")
          .map((entry) => ({ text: String(entry.text ?? "").trim(), required: entry.required === true }))
          .filter((entry) => entry.text.length > 0);
      }
      break;
  }
  return { draft: next, problems: validateDraft(next).map((problem) => problem.message) };
}