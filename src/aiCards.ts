/**
 * Turning material into cards: the prompt, the reply, and the draft.
 *
 * Everything here is pure, and that is the point of the module existing at all.
 * The two things that decide whether AI card making is useful rather than
 * annoying are **what the prompt asks for** and **what is accepted back**, and
 * neither can be inspected by clicking around: a prompt that quietly permits
 * invented answers produces plausible cards, and a parser that quietly drops
 * malformed ones produces a short list that looks like the model's choice.
 * Both are asserted in `tests/aiCards.test.mjs` instead.
 *
 * ## The three decisions worth knowing
 *
 * **Answers may not be invented.** The system prompt says so and the reply
 * format gives the model a way to comply: an `unreadable` flag on a card whose
 * material could not be read, and `warnings` for material it understood badly.
 * A model with no way to say "I cannot read this" says something instead.
 *
 * **Validity is decided by the studio's own validator, not by a second one.**
 * `parseCardSet` builds `StudioDraft` values and runs the same `validateDraft`
 * the form runs, so a card the extractor accepts cannot be one the form would
 * refuse. A second, more permissive check here is exactly how the two would
 * drift into disagreeing about what a blank question needs.
 *
 * **A card that fails validation is reported, never dropped.** The list of
 * rejected cards reaches the panel with the validator's own reason, because "the
 * model gave me six and I see four" is not something a user can act on.
 */
import type { ChoiceOption, QuestionKind } from "../sdk/src/types";
import {
  AI_JSON_ONLY_RULE,
  AI_NO_INVENTION_RULE,
  extractJsonObject,
  joinPrompt,
} from "../sdk/src/ai/aiOutput";
import { KIND_LABEL, emptyDraft, validateDraft, type StudioDraft } from "./studio";

/** Which kinds the extractor may produce when the user has not narrowed them. */
export const DEFAULT_AI_KINDS: QuestionKind[] = ["recall", "choice", "blank", "truefalse", "short", "essay"];

/** What one card looks like in the reply. Every field is optional but `kind`. */
export interface AiCard {
  kind: QuestionKind;
  /** The question. For `blank` this is the sentence with its holes marked. */
  prompt: string;
  answer?: string;
  options?: ChoiceOption[];
  multi?: boolean;
  /** Only meaningful for `truefalse`. */
  tf?: boolean;
  /** The cloze sentence, with `[[1]]`, `[[2]]` in place of the holes. */
  blankTemplate?: string;
  /** One entry per hole, in reading order; the first is an accepted answer. */
  blanks?: string[][];
  keyPoints?: { text: string; required: boolean }[];
  accept?: string[];
  explanation?: string;
  /** A deck the model proposes from the material, used only when `deckHint` is on. */
  deckHint?: string;
  tags?: string[];
  /** Set by the model when the material for this card could not be read. */
  unreadable?: boolean;
  /**
   * Whether the material actually contained an answer.
   *
   * `false` is a fact the model reports, not a failure: a workbook page often has
   * questions without their answers, and the one thing the extractor must not do
   * is supply one. The panel turns it into a gate on explanation generation.
   */
  answerPresent?: boolean;
  /** Which page/image the material came from, for the card body. */
  sourcePage?: number;
  /**
   * The vault note a card came from, when the material was a set of files.
   *
   * The panel uses it to link the saved card back to that note; without it a
   * folder of notes produces anonymous cards the user cannot trace.
   */
  sourcePath?: string;
}

export interface AiCardSet {
  cards: AiCard[];
  /** Things the model could not read or had to skip. Shown, never swallowed. */
  warnings: string[];
}

/** One card as the panel shows it, with the validator's verdict attached. */
export interface AiCardCandidate {
  /** 1-based, so a message can say "第 3 张" and match what is on screen. */
  index: number;
  kind: QuestionKind;
  /** A one-line preview, from the same function the card list uses. */
  preview: string;
  draft: StudioDraft;
  /** Empty means the draft is savable exactly as it stands. */
  problems: string[];
  /** The material for this card could not be read; the panel dims it. */
  unreadable: boolean;
  /**
   * False when the material had no answer for this card.
   *
   * The form is still filled and savable -- the user knows the answer even when
   * the page did not print it -- but "generate explanation" waits for them.
   */
  answerPresent: boolean;
  /** The note this card should be linked to, read from the reply. */
  sourcePath?: string;
}

export interface AiCardParseResult {
  candidates: AiCardCandidate[];
  warnings: string[];
  /** Entries that were not cards at all, with the reason, so nothing is silent. */
  rejected: { index: number; reason: string }[];
}

export const AI_CARD_KINDS_LABEL = KIND_LABEL;

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

export interface CardPromptOptions {
  /** The kinds the reply may use. Ignored when `autoKind`. */
  kinds: QuestionKind[];
  /** Let the model pick each card's kind from the material. */
  autoKind: boolean;
  /** The language answers should be written in. Chinese, like the interface. */
  language?: string;
  /** Where the material came from, so the model can say which page a card is from. */
  source: "image" | "selection";
  /** The selected note text, when the material is a passage rather than a picture. */
  selectionText?: string;
  /** How many cards to ask for at most. */
  maxCards: number;
}

/**
 * The system prompt.
 *
 * Written as an ordered list of obligations rather than a paragraph, because a
 * model follows the parts it can check itself against -- and every clause here
 * exists because of a specific way the reply goes wrong without it:
 *
 * * without the no-invention rule, a blurry photograph produces confident cards
 *   about whatever the model recognises;
 * * without `unreadable`, a model that cannot read an image has no move except
 *   to invent;
 * * without the per-kind field list, `blank` cards arrive with the answer in the
 *   prompt, which makes the card unanswerable *and* looks correct;
 * * without the sentence about one hole per card, a three-hole sentence becomes
 *   one card that grades "wrong" for knowing two thirds of it.
 */
export function buildCardSystemPrompt(options: CardPromptOptions): string {
  const kinds = options.kinds.length ? options.kinds : DEFAULT_AI_KINDS;
  const kindList = options.autoKind
    ? `根据材料自己判断每张卡最合适的题型，只能从这些里选：${kinds.map(kindSpec).join("；")}。`
    : `全部用「${KIND_LABEL[kinds[0]]}」题型（${kindSpec(kinds[0])}）。`;
  return joinPrompt(
    "你是一个把学习材料转成记忆卡片（flashcard）的助手，面向中文使用者。",
    AI_NO_INVENTION_RULE,
    `语言：${options.language ?? "材料是什么语言就用什么语言"}；术语保留原文，不要翻译。`,
    kindList,
    joinPrompt(
      "每种题型的字段（只有这些，不要加别的）：",
      "- recall（背诵）：prompt 是问题，answer 是答案，explanation 可选。",
      "- choice（选择）：prompt 是问题，options 是 2-6 个选项，每个 {text, correct}，至少一个 correct；只有两个以上正确项时才写 multi: true。",
      "- blank（填空）：prompt 是完整的句子，把要考的地方写成 [[1]]、[[2]]（序号从 1 开始），blanks 是二维数组：blanks[0] 是第一个空的答案数组。**一个空一张卡**，所以每张 blank 卡只留一个空。",
      "- truefalse（判断）：prompt 是一个陈述句，tf 用 true 或 false 表示这个陈述对不对。",
      "- short（简答）：prompt 是问题，answer 是参考答案。",
      "- essay（解答/作文）：prompt 是题目，answer 是参考答案，keyPoints 是 [{text, required}] 要点表。",
    ),
    options.autoKind ? "" : "输出里每张卡的 kind 必须和上面要求的题型一致。",
    joinPrompt(
      "输出格式：",
      '{"cards":[{"kind":"recall","prompt":"...","answer":"...","explanation":"..."}],"warnings":["..."]}',
      `cards 最多 ${options.maxCards} 张，按重要程度从高到低排。`,
      "读不出内容的卡片不要写进 cards；把原因写进 warnings（例如「第 2 张图右下角字太小，读不出来」）。",
      "warnings 是字符串数组，没有就写 []。",
    ),
    AI_JSON_ONLY_RULE,
  );
}

/**
 * The user prompt.
 *
 * The material itself is not in here when it came from an image: it travels as
 * an image part on the same message, because a prompt that says "the image
 * above" and an attachment that is not above it is a mismatch the model has to
 * guess about.
 */
export function buildCardUserPrompt(options: CardPromptOptions): string {
  if (options.source === "selection") {
    const text = (options.selectionText ?? "").trim();
    return joinPrompt(
      `下面是一段笔记的选中内容（${text.length} 字）。把它做成卡片。`,
      "---",
      text,
      "---",
      `最多 ${options.maxCards} 张。`,
    );
  }
  return joinPrompt(
    "下面是我给的图片（可能是笔记、教材页、板书或截图）。读出里面的内容并做成卡片。",
    `最多 ${options.maxCards} 张。`,
    "如果一张图里有多个独立知识点，每个知识点至少一张卡；如果整张图只讲了一件事，一张卡也可以。",
  );
}

/**
 * Both prompts at once, for the panel and for the tests.
 *
 * A named wrapper rather than two calls at each site: the panel must send the
 * pair from one place, or a test that asserts on the system prompt is not
 * asserting on what the plugin actually sends. Every option has a default here
 * so a caller (and a test) only states what it cares about.
 */
export function buildCardPrompts(options: Partial<CardPromptOptions> = {}): { system: string; user: string } {
  const resolved: CardPromptOptions = {
    kinds: options.kinds ?? DEFAULT_AI_KINDS,
    autoKind: options.autoKind ?? true,
    language: options.language,
    source: options.source ?? "image",
    selectionText: options.selectionText,
    maxCards: options.maxCards ?? 20,
  };
  return { system: buildCardSystemPrompt(resolved), user: buildCardUserPrompt(resolved) };
}

/** One kind, with its required fields, for the system prompt. */
function kindSpec(kind: QuestionKind): string {  switch (kind) {
    case "recall":
      return "recall 需要 answer";
    case "choice":
      return "choice 需要 options，且至少一个 correct";
    case "blank":
      return "blank 需要 prompt 里的空和对应 blanks";
    case "truefalse":
      return "truefalse 需要 tf";
    case "short":
      return "short 需要 answer";
    case "essay":
      return "essay 需要 answer 或至少一条 keyPoints";
    default:
      return "custom 需要 answer";
  }
}

// ---------------------------------------------------------------------------
// The reply
// ---------------------------------------------------------------------------

const KNOWN_KINDS = new Set<string>(["recall", "choice", "blank", "truefalse", "short", "essay", "custom"]);

/**
 * Parse a reply into cards, keeping every problem visible.
 *
 * The reply is a model's output, so nothing about it is trusted: the object may
 * be missing, `cards` may not be an array, an entry may be a string, `options`
 * may hold numbers. Each of those produces a `rejected` entry with the position
 * and the reason rather than a thrown error, because a half-usable reply is
 * still worth showing -- and because a parse that throws would lose the four
 * cards that *were* well formed over the one that was not.
 */
export function parseCardSet(replyText: string, options: { maxCards?: number } = {}): AiCardParseResult {
  const empty: AiCardParseResult = { candidates: [], warnings: [], rejected: [] };
  const extracted = extractJsonObject(replyText);
  if (!extracted.ok) {
    return { ...empty, warnings: [`模型回复无法解析：${extracted.reason}`], rejected: [{ index: 0, reason: extracted.excerpt }] };
  }
  const payload = extracted.value as { cards?: unknown; warnings?: unknown };
  const warnings = Array.isArray(payload.warnings)
    ? payload.warnings.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  if (!Array.isArray(payload.cards)) {
    return { ...empty, warnings: [...warnings, "模型回复里没有 cards 数组。"] };
  }
  const limit = options.maxCards && options.maxCards > 0 ? options.maxCards : Number.POSITIVE_INFINITY;
  const candidates: AiCardCandidate[] = [];
  const rejected: { index: number; reason: string }[] = [];
  payload.cards.forEach((entry, position) => {
    const index = position + 1;
    if (candidates.length >= limit) return;
    const card = asAiCard(entry);
    if (!card) {
      rejected.push({ index, reason: "这一项不是一个卡片对象（缺少 kind 或 prompt）。" });
      return;
    }
    // A card the model itself flagged as unreadable is kept but marked: dropping
    // it would hide the one signal that says the material was unsuitable.
    candidates.push(candidateFor(card, index));
  });
  if (payload.cards.length > candidates.length + rejected.length) {
    warnings.push(`超出上限（${limit} 张）的卡片已忽略。`);
  }
  return { candidates, warnings, rejected };
}

/** One raw entry, or null when it is not shaped like a card at all. */
function asAiCard(entry: unknown): AiCard | null {
  if (!entry || typeof entry !== "object") return null;
  const raw = entry as Record<string, unknown>;
  const kind = typeof raw.kind === "string" ? raw.kind : "";
  if (!KNOWN_KINDS.has(kind)) return null;
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
  const template = typeof raw.blankTemplate === "string" ? raw.blankTemplate.trim() : "";
  // A blank card carries its question in the template; every other kind needs
  // `prompt`. Requiring `prompt` on all of them would reject a legitimate blank.
  if (!prompt && !(kind === "blank" && template)) return null;
  return {
    kind: kind as QuestionKind,
    prompt: prompt || template,
    answer: asText(raw.answer),
    options: asOptions(raw.options),
    multi: raw.multi === true,
    tf: typeof raw.tf === "boolean" ? raw.tf : undefined,
    blankTemplate: template || undefined,
    blanks: asBlanks(raw.blanks),
    keyPoints: asKeyPoints(raw.keyPoints),
    accept: asStringList(raw.accept),
    explanation: asText(raw.explanation),
    deckHint: asText(raw.deckHint),
    tags: asStringList(raw.tags),
    unreadable: raw.unreadable === true,
    sourcePath: asText(raw.sourcePath),
  };
}

function asText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function asStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = value.map((entry) => asText(entry)).filter((entry): entry is string => entry !== undefined);
  return kept.length ? kept : undefined;
}

function asOptions(value: unknown): ChoiceOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: ChoiceOption[] = [];
  for (const entry of value) {
    // A bare string is accepted as a wrong option: models drop the wrapper
    // constantly, and refusing it would throw away an otherwise fine card over
    // a shape the panel can repair in one click.
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) kept.push({ text, correct: false });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as { text?: unknown; correct?: unknown };
    const text = asText(raw.text);
    if (!text) continue;
    kept.push({ text, correct: raw.correct === true });
  }
  return kept.length ? kept : undefined;
}

function asBlanks(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: string[][] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) kept.push([text]);
      continue;
    }
    if (!Array.isArray(entry)) continue;
    const answers = entry.map((answer) => asText(answer)).filter((answer): answer is string => answer !== undefined);
    if (answers.length) kept.push(answers);
  }
  return kept.length ? kept : undefined;
}

function asKeyPoints(value: unknown): { text: string; required: boolean }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: { text: string; required: boolean }[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) kept.push({ text, required: false });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as { text?: unknown; required?: unknown };
    const text = asText(raw.text);
    if (!text) continue;
    kept.push({ text, required: raw.required === true });
  }
  return kept.length ? kept : undefined;
}

/**
 * A parsed card as a draft, with the studio's own verdict attached.
 *
 * The kind is forced onto the draft even when the model sent a different one:
 * the draft's `kind` decides which fields the form renders and which of the
 * others `draftToContent` keeps, so a mismatch between the two would show the
 * model's content in a form that cannot hold it.
 */
function candidateFor(card: AiCard, index: number): AiCardCandidate {
  const draft = cardToDraft(card, { deck: "", tags: [], promptSource: "live" });
  const problems = draftProblems(draft);
  return {
    index,
    kind: draft.kind,
    preview: card.prompt.length <= 60 ? card.prompt : `${card.prompt.slice(0, 59)}…`,
    draft,
    problems,
    unreadable: card.unreadable === true,
    answerPresent: inferAnswerPresent(card),
    ...(card.sourcePath ? { sourcePath: card.sourcePath } : {}),
  };
}

/**
 * An `AiCard` as the studio's own draft type.
 *
 * `base` supplies what the form already knows -- the deck in the field, the tags
 * typed in, whether the prompt is the linked passage or inline text -- because
 * the extractor has no opinion about any of them and inventing one here would
 * silently override the user's own form state.
 */
export function cardToDraft(card: AiCard, base: { deck: string; tags: string[]; promptSource: StudioDraft["promptSource"] }): StudioDraft {
  const draft = emptyDraft(card.kind);
  draft.deck = base.deck;
  draft.tags = [...base.tags];
  draft.promptSource = base.promptSource;
  draft.promptInline = card.prompt;
  if (card.answer) draft.answer = card.answer;
  if (card.explanation) draft.explanation = card.explanation;
  if (card.options?.length) draft.options = card.options.map((option) => ({ ...option }));
  if (card.multi !== undefined) draft.multi = card.multi;
  if (card.tf !== undefined) draft.tf = card.tf;
  if (card.keyPoints?.length) draft.keyPoints = card.keyPoints.map((point) => ({ ...point }));
  if (card.accept?.length) draft.accept = [...card.accept];
  if (card.kind === "blank") applyBlank(draft, card);
  return draft;
}

/**
 * A blank card's template and answers.
 *
 * The two accepted shapes are "a template with numbered holes plus a list of
 * answers" and "a prompt that already contains the holes". In the second case the
 * answers have to come from somewhere, and the only honest source is `blanks` --
 * a `blank` card with holes and no answers is refused by the validator, and
 * filling them from the *explanations* would be inventing answers.
 */
function applyBlank(draft: StudioDraft, card: AiCard): void {
  const template = (card.blankTemplate ?? card.prompt).trim();
  draft.template = template;
  const answers = card.blanks?.length ? card.blanks : card.answer ? [[card.answer]] : [];
  draft.blanks = answers.length
    ? answers.map((group) => ({ answers: [...group] }))
    : [{ answers: [""] }];
}

/** The validator's messages for a draft, in the interface language. */
export function draftProblems(draft: StudioDraft): string[] {
  return validateDraft(draft).map((problem) => problem.message);
}
// ---------------------------------------------------------------------------
// Recognition: what the material is, before what card to make of it
// ---------------------------------------------------------------------------

export type AiMaterialCategory = "knowledge" | "recitation" | "question";

export type AiQuestionType = "single_choice" | "multiple_choice" | "blank" | "truefalse" | "short" | "essay";

export interface AiMaterialVerdict {
  category: AiMaterialCategory;
  /** Null for knowledge/recitation, or for a question with no fixed shape. */
  questionType: AiQuestionType | null;
  /** One sentence on what the material says; the front of a recall card uses it. */
  summary: string;
  language?: string;
  /** The model's own reasons, shown so a wrong verdict is arguable rather than mysterious. */
  reasons: string[];
}

export const MATERIAL_LABEL: Record<AiMaterialCategory, string> = {
  knowledge: "知识点",
  recitation: "背诵内容",
  question: "题目",
};

export const QUESTION_TYPE_LABEL: Record<AiQuestionType, string> = {
  single_choice: "单选",
  multiple_choice: "多选",
  blank: "填空",
  truefalse: "判断",
  short: "简答",
  essay: "解答/作文",
};

/** The studio kind a recognized question type maps to. */
export const QUESTION_TYPE_KIND: Record<AiQuestionType, QuestionKind> = {
  single_choice: "choice",
  multiple_choice: "choice",
  blank: "blank",
  truefalse: "truefalse",
  short: "short",
  essay: "essay",
};

export interface AiAnalyzeResult extends AiCardParseResult {
  /** Null when the reply carried no usable verdict; the cards are still usable. */
  material: AiMaterialVerdict | null;
}

export interface AnalyzePromptOptions {
  /** Where the material came from. The two text sources share a prompt body. */
  source: "text" | "selection" | "image";
  /** The text itself, for the two text sources. */
  text?: string;
  /** The kinds the reply may use. Ignored when `autoKind`. */
  kinds: QuestionKind[];
  autoKind: boolean;
  language?: string;
  /** Let the model fill `explanation` too. Off by default: the user asks for it. */
  generateExplanation: boolean;
  maxCards: number;
}

/**
 * The system prompt for the recognition pass.
 *
 * It is the old card prompt with a verdict in front of it, and that order is the
 * point: the model has to say what the material *is* before it may say what card
 * to make of it, and the panel shows the verdict next to the filled form. The
 * answer rule is the one clause that changed meaning: "do not invent" now has a
 * structured way to comply -- `answerPresent: false` -- because a workbook page
 * without its answers is a completely normal thing to photograph.
 */
function analyzeSystemPrompt(options: AnalyzePromptOptions): string {
  const kinds = options.kinds.length ? options.kinds : DEFAULT_AI_KINDS;
  const kindList = options.autoKind
    ? `根据识别结果选用最合适的题型，只能从这些里选：${kinds.map(kindSpec).join("；")}。`
    : `全部使用「${KIND_LABEL[kinds[0]]}」题型（${kindSpec(kinds[0])}）。`;
  return joinPrompt(
    "你是一个把学习材料先识别、再转成记忆卡片的助手，面向中文使用者。",
    AI_NO_INVENTION_RULE,
    joinPrompt(
      "先判断材料属于哪一类，写进 material.category：",
      "- knowledge：概念、定义、特征、分类、原理等知识点。",
      "- recitation：需要逐字或成段记住的原文、条文、诗词、定义表述等背诵材料。",
      "- question：带着设问、本身就是一道或几道练习题的题目。",
      "如果 category 是 question，再判断 material.questionType，从 single_choice（单选）、" +
        "multiple_choice（多选）、blank（填空）、truefalse（判断）、short（简答）、essay（解答/作文）里选一个；" +
        "其它情况 questionType 写 null。",
      "material.summary 用一句话说清这段材料讲什么；material.reasons 用一两条短语说明判断依据。",
    ),
    kindList,
    joinPrompt(
      "每种题型的字段（只有这些，不要加别的）：",
      "- recall（背诵）：front 是整段材料的总结；back 是分条的知识要点并附上需要记住的原文；不要改写原文。",
      "- choice（选择）：front 是题干，options 是 2-6 个选项，每个 {text, correct}；只有两个以上正确项时才写 multi: true。",
      "- blank（填空）：front 是完整的句子，把要考的地方写成 [[1]]、[[2]]（序号从 1 开始），blanks 是二维数组；**一个空一张卡**。",
      "- truefalse（判断）：front 是一个陈述句，tf 用 true 或 false。",
      "- short（简答）：front 是问题，back 是参考答案。",
      "- essay（解答/作文）：front 是题目，back 是参考答案，keyPoints 是 [{text, required}] 要点表。",
    ),
    options.autoKind ? "" : "输出里每张卡的 kind 必须和上面要求的题型一致。",
    "**答案只能来自材料。**材料里没有答案、没有正确项标记的题目：answerPresent 写 false，back 留空，" +
      "选择题的 correct 全部写 false；不要猜。有答案才写 answerPresent: true 并填入。",
    options.generateExplanation
      ? "explanation 可以用 Markdown 分节：## 解析 / ## 要点 / ## 理解 / ## 记忆技巧；仍然只能依据材料，不得编造。"
      : "explanation 一律写 null：用户会在需要时单独要求生成。",
    joinPrompt(
      "输出格式（一个 JSON 对象，不要 markdown 代码块）：",
      '{"material":{"category":"knowledge","questionType":null,"summary":"...","language":"zh","reasons":["..."]},' +
        '"cards":[{"kind":"recall","front":"...","back":"...","answerPresent":true,"sourcePath":"笔记路径"}],"warnings":[]}',
      `cards 最多 ${options.maxCards} 张，按重要程度从高到低排。`,
      "如果材料按「### 笔记：标题 / 路径：路径」分节给出，把该节路径写进这张卡的 sourcePath；手打文本或图片则省略。",
      "读不出内容的卡片不要写进 cards；把原因写进 warnings。",
      "warnings 是字符串数组，没有就写 []。",
    ),
    AI_JSON_ONLY_RULE,
  );
}

/** The user prompt: the material, with where it came from. */
function analyzeUserPrompt(options: AnalyzePromptOptions): string {
  if (options.source === "image") {
    return joinPrompt(
      "下面是我给的图片（可能是笔记、教材页、板书或截图）。先识别里面的内容是什么，再做卡。",
      `最多 ${options.maxCards} 张。`,
      "如果一张图里有多个独立知识点或题目，每个至少一张卡；整张图只讲一件事时，一张卡也可以。",
    );
  }
  const text = (options.text ?? "").trim();
  return joinPrompt(
    `下面是一段${options.source === "selection" ? "从笔记里选中的" : ""}材料（${text.length} 字）。先识别它是什么，再做卡。`,
    "---",
    text,
    "---",
    `最多 ${options.maxCards} 张。`,
  );
}

/** Both prompts at once, with every option defaulted so a caller states only what it cares about. */
export function buildAnalyzePrompts(options: Partial<AnalyzePromptOptions> = {}): { system: string; user: string } {
  const resolved: AnalyzePromptOptions = {
    source: options.source ?? "text",
    text: options.text,
    kinds: options.kinds ?? DEFAULT_AI_KINDS,
    autoKind: options.autoKind ?? true,
    language: options.language,
    generateExplanation: options.generateExplanation ?? false,
    maxCards: options.maxCards ?? 20,
  };
  return { system: analyzeSystemPrompt(resolved), user: analyzeUserPrompt(resolved) };
}

/** A reply with its cards **and** the verdict the cards were made from. */
export function parseAnalyzeReply(replyText: string, options: { maxCards?: number } = {}): AiAnalyzeResult {
  const base = parseCardSet(replyText, options);
  const extracted = extractJsonObject(replyText);
  const payload = extracted.ok ? (extracted.value as { material?: unknown } | null) : null;
  return { ...base, material: payload ? asMaterialVerdict(payload.material) : null };
}

const MATERIAL_CATEGORIES: ReadonlySet<string> = new Set(["knowledge", "recitation", "question"]);
const QUESTION_TYPES: ReadonlySet<string> = new Set([
  "single_choice",
  "multiple_choice",
  "blank",
  "truefalse",
  "short",
  "essay",
]);

/** One verdict from a reply, or null when the model did not provide a usable one. */
function asMaterialVerdict(value: unknown): AiMaterialVerdict | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const category =
    typeof raw.category === "string" && MATERIAL_CATEGORIES.has(raw.category)
      ? (raw.category as AiMaterialCategory)
      : null;
  if (!category) return null;
  const questionType =
    category === "question" && typeof raw.questionType === "string" && QUESTION_TYPES.has(raw.questionType)
      ? (raw.questionType as AiQuestionType)
      : null;
  return {
    category,
    questionType,
    summary: asText(raw.summary) ?? "",
    language: asText(raw.language),
    reasons: asStringList(raw.reasons) ?? [],
  };
}

/**
 * Whether a card carries an answer, when the model did not say.
 *
 * The field is optional in the reply because models drop booleans, and reading a
 * missing flag as "yes" would defeat the gate the flag exists for. The fallback
 * therefore inspects the card's own answer fields: what is present is present,
 * and what is absent is exactly what the user has to confirm.
 */
export function inferAnswerPresent(card: AiCard): boolean {
  if (typeof card.answerPresent === "boolean") return card.answerPresent;
  switch (card.kind) {
    case "choice":
      return (card.options ?? []).some((option) => option.correct);
    case "truefalse":
      return typeof card.tf === "boolean";
    case "blank":
      return (
        (card.blanks ?? []).some((group) => group.some((answer) => answer.trim().length > 0)) ||
        Boolean((card.answer ?? "").trim())
      );
    case "recall":
    case "short":
    case "essay":
    case "custom":
      return Boolean((card.answer ?? "").trim()) || Boolean((card.keyPoints ?? []).length);
    default:
      return true;
  }
}

/** The one-line verdict the panel puts above the filled form. */
export function materialSummaryLine(material: AiMaterialVerdict | null, fallbackKind: QuestionKind | null): string {
  if (!material) return fallbackKind ? `已按「${KIND_LABEL[fallbackKind]}」卡填充` : "内容已填入制卡表单";
  const head = material.questionType
    ? `识别为：${MATERIAL_LABEL[material.category]} / ${QUESTION_TYPE_LABEL[material.questionType]}`
    : `识别为：${MATERIAL_LABEL[material.category]}`;
  if (material.questionType) return `${head}，已按「${KIND_LABEL[QUESTION_TYPE_KIND[material.questionType]]}」卡填充`;
  if (material.category === "question") return `${head}，已填入制卡表单`;
  return `${head}，已按「${KIND_LABEL.recall}」卡填充`;
}