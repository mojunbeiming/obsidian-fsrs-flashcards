/**
 * Extracting cards: what is asked for, and what is accepted back.
 *
 * Both halves are asserted here because both fail silently. A prompt that lets a
 * model invent answers still returns well-formed JSON, and a parser that drops a
 * malformed card still returns a list -- the difference is only visible when you
 * compare what was in the picture against what arrived.
 *
 * The property that matters most is the last section: **every card this module
 * accepts is a card the studio would also accept.** That is checked by running
 * the studio's own `validateDraft`, not a copy of its rules, so the two cannot
 * drift into disagreeing about what a fill-in-the-blank question needs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildAnalyzePrompts,
  buildCardPrompts,
  inferAnswerPresent,
  materialSummaryLine,
  parseAnalyzeReply,
  parseCardSet,
} from "../.build/aiCards.js";
import { emptyDraft, validateDraft, draftToContent } from "../.build/studio.js";

/** A reply as a model would send it: JSON, usually fenced, sometimes chatty. */
const reply = (payload) => `好的，这是结果：\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;

// ---------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------

test("the prompt carries the no-invention rule, which is why it exists", () => {
  const { system } = buildCardPrompts({ autoKind: true, kinds: [] });
  assert.match(system, /不要猜/);
  assert.match(system, /读不出|看不清/);
});

test("the prompt names every field each kind needs", () => {
  const { system } = buildCardPrompts({ autoKind: true, kinds: [] });
  // A blank card without its answers is the failure this paragraph prevents:
  // the card looks correct and is unanswerable.
  assert.match(system, /\[\[1\]\]/);
  assert.match(system, /blanks\[0\]/);
  assert.match(system, /至少一个 correct/);
  assert.match(system, /tf 用 true 或 false/);
  assert.match(system, /keyPoints/);
});

test("the prompt pins one hole per blank card, so partial knowledge is not graded wrong", () => {
  const { system } = buildCardPrompts({ autoKind: true, kinds: [] });
  assert.match(system, /一个空一张卡/);
});

test("the prompt asks for one JSON object and nothing else", () => {
  const { system, user } = buildCardPrompts({ autoKind: true, kinds: [] });
  assert.match(system, /只输出一个 JSON 对象/);
  assert.match(user, /最多 \d+ 张/);
});

test("auto kind lets the model choose; a fixed kind does not", () => {
  const auto = buildCardPrompts({ autoKind: true, kinds: ["recall", "choice"] });
  assert.match(auto.system, /根据材料自己判断/);
  assert.match(auto.system, /recall/);
  assert.match(auto.system, /choice/);

  const fixed = buildCardPrompts({ autoKind: false, kinds: ["blank"] });
  assert.match(fixed.system, /全部用「填空」/);
  assert.match(fixed.system, /kind 必须和上面要求的题型一致/);
});

test("a fixed kind list is respected even when the caller passes none enabled", () => {
  // An empty list would otherwise produce a prompt that names no kind at all,
  // and a model with no allowed kind answers with whatever it likes.
  const { system } = buildCardPrompts({ autoKind: true, kinds: [] });
  assert.match(system, /recall/);
});

test("a selection travels in the user prompt, an image does not", () => {
  const selection = buildCardPrompts({
    autoKind: true,
    kinds: [],
    source: "selection",
    selectionText: "细胞壁的主要成分是纤维素。",
  });
  assert.match(selection.user, /细胞壁的主要成分是纤维素/);
  assert.match(selection.user, /选中内容/);

  const image = buildCardPrompts({ autoKind: true, kinds: [], source: "image" });
  assert.match(image.user, /图片/);
  assert.equal(image.user.includes("选中内容"), false);
});

test("the requested card count reaches both prompts", () => {
  const { user } = buildCardPrompts({ autoKind: true, kinds: [], maxCards: 3 });
  assert.match(user, /最多 3 张/);
});

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

test("a fenced reply parses, because models fence regardless of instruction", () => {
  const result = parseCardSet(
    reply({ cards: [{ kind: "recall", prompt: "水的化学式？", answer: "H2O" }], warnings: [] }),
  );
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].kind, "recall");
  assert.equal(result.candidates[0].draft.answer, "H2O");
  assert.deepEqual(result.candidates[0].problems, []);
});

test("warnings from the model are kept, not swallowed", () => {
  const result = parseCardSet(reply({ cards: [], warnings: ["第 2 张图右下角字太小"] }));
  assert.deepEqual(result.warnings, ["第 2 张图右下角字太小"]);
  assert.equal(result.candidates.length, 0);
});

test("a reply that is not JSON, or has no cards array, explains itself", () => {
  const prose = parseCardSet("这张图我看不清。");
  assert.equal(prose.candidates.length, 0);
  assert.match(prose.warnings[0], /无法解析/);

  const noArray = parseCardSet(reply({ warnings: [] }));
  assert.match(noArray.warnings.join(" "), /没有 cards 数组/);
});

test("an entry that is not a card is reported with its position, not dropped", () => {
  const result = parseCardSet(
    reply({
      cards: [{ kind: "recall", prompt: "好的？", answer: "是" }, "我不是一张卡", { kind: "未知", prompt: "x" }],
    }),
  );
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(
    result.rejected.map((entry) => entry.index),
    [2, 3],
  );
  assert.match(result.rejected[0].reason, /不是一个卡片对象/);
});

test("a card the model flagged unreadable is kept and marked", () => {
  // Dropping it would hide the one signal that the material was unsuitable, and
  // the user would see a short list with no explanation.
  const result = parseCardSet(reply({ cards: [{ kind: "recall", prompt: "x?", answer: "y", unreadable: true }] }));
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].unreadable, true);
});

test("options accept both the documented shape and a bare string", () => {
  const result = parseCardSet(
    reply({
      cards: [
        {
          kind: "choice",
          prompt: "哪个是质数？",
          options: [{ text: "4", correct: false }, { text: "7", correct: true }, "9"],
        },
      ],
    }),
  );
  const options = result.candidates[0].draft.options;
  assert.equal(options.length, 3);
  assert.deepEqual(options[1], { text: "7", correct: true });
  assert.deepEqual(options[2], { text: "9", correct: false });
});

test("the card count is capped, and the cap is announced", () => {
  const cards = Array.from({ length: 5 }, (_, index) => ({ kind: "recall", prompt: `q${index}`, answer: "a" }));
  const limited = parseCardSet(reply({ cards }), { maxCards: 2 });
  assert.equal(limited.candidates.length, 2);
  assert.match(limited.warnings.join(" "), /超出上限/);

  const unlimited = parseCardSet(reply({ cards }));
  assert.equal(unlimited.candidates.length, 5);
});

// ---------------------------------------------------------------------------
// Every accepted card is one the studio would accept
// ---------------------------------------------------------------------------

test("each kind survives the studio's own validator", () => {
  const result = parseCardSet(
    reply({
      cards: [
        { kind: "recall", prompt: "光合作用的场所？", answer: "叶绿体" },
        { kind: "choice", prompt: "哪个是质数？", options: [{ text: "7", correct: true }, { text: "8", correct: false }] },
        { kind: "blank", prompt: "水的化学式是 [[1]]。", blanks: [["H2O"]] },
        { kind: "truefalse", prompt: "光速是有限的。", tf: true },
        { kind: "short", prompt: "为什么天空是蓝色的？", answer: "瑞利散射" },
        { kind: "essay", prompt: "论述工业化与城市化的关系。", keyPoints: [{ text: "劳动力转移", required: true }] },
      ],
    }),
  );
  assert.equal(result.candidates.length, 6);
  for (const candidate of result.candidates) {
    assert.deepEqual(candidate.problems, [], `${candidate.kind} 应当通过校验`);
    // The validator is the studio's, so an accepted draft must also convert.
    assert.doesNotThrow(() => draftToContent(candidate.draft));
  }
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.kind),
    ["recall", "choice", "blank", "truefalse", "short", "essay"],
  );
});

test("a card the model sent incomplete is reported with the real reason", () => {
  // The parser does not repair these -- the *studio's* validator names what is
  // wrong, so the panel can say "选择题至少需要 2 个选项，现在填了 1 个" rather
  // than a second, differently-worded rule that would drift from the form's.
  const result = parseCardSet(
    reply({
      cards: [
        { kind: "choice", prompt: "只有一个选项？", options: [{ text: "唯一", correct: true }] },
        { kind: "recall", prompt: "没有答案的问题？" },
        { kind: "blank", prompt: "空的句子 [[1]]。" },
      ],
    }),
  );
  const problems = result.candidates.map((candidate) => candidate.problems.join(" "));
  assert.match(problems[0], /至少需要 2 个选项/);
  assert.match(problems[1], /需要答案/);
  assert.match(problems[2], /至少需要一个空/);
});

test("a blank card with a template but no answers cannot pass, and says so", () => {
  const result = parseCardSet(reply({ cards: [{ kind: "blank", prompt: "细胞膜是 [[1]] 的。", blanks: [] }] }));
  assert.equal(result.candidates.length, 1);
  assert.ok(result.candidates[0].problems.length > 0);
});

test("a blank card whose holes live in the prompt still gets its answers", () => {
  const result = parseCardSet(reply({ cards: [{ kind: "blank", prompt: "水的化学式是 [[1]]。", answer: "H2O" }] }));
  assert.deepEqual(result.candidates[0].problems, []);
  assert.deepEqual(result.candidates[0].draft.template, "水的化学式是 [[1]]。");
  assert.deepEqual(result.candidates[0].draft.blanks, [{ answers: ["H2O"] }]);
});

// ---------------------------------------------------------------------------
// Round trip through the real studio types
// ---------------------------------------------------------------------------

test("a parsed draft converts to content that keeps the model's answer", () => {
  const result = parseCardSet(
    reply({ cards: [{ kind: "recall", prompt: "π 约等于？", answer: "3.14159", explanation: "圆周率" }] }),
  );
  const content = draftToContent(result.candidates[0].draft);
  assert.equal(content.kind, "recall");
  assert.equal(content.promptInline, "π 约等于？");
  assert.equal(content.answer, "3.14159");
  assert.equal(content.explanation, "圆周率");
});

test("an empty draft is invalid, which is what makes the panel's marking meaningful", () => {
  // The control: if `validateDraft` did not reject anything, every assertion in
  // the validity section above would pass for the wrong reason.
  assert.ok(validateDraft(emptyDraft("recall")).length > 0);
});
// ---------------------------------------------------------------------------
// Recognition: the verdict in front of the cards
// ---------------------------------------------------------------------------

test("the analyze prompt asks what the material is before what card to make", () => {
  const { system } = buildAnalyzePrompts({ source: "text", text: "  光合作用把光能转成化学能。" });
  assert.match(system, /knowledge/);
  assert.match(system, /recitation/);
  assert.match(system, /questionType/);
  assert.match(system, /answerPresent/);
  assert.match(system, /没有答案/);
});

test("the analyze prompt carries the no-invention rule too", () => {
  const { system } = buildAnalyzePrompts();
  assert.match(system, /不要猜/);
  assert.match(system, /读不出|看不清/);
});

test("explanation is forbidden unless the caller asked for it", () => {
  const off = buildAnalyzePrompts({ generateExplanation: false });
  const on = buildAnalyzePrompts({ generateExplanation: true });
  assert.match(off.system, /explanation 一律写 null/);
  assert.match(on.system, /## 记忆技巧/);
});

test("text material travels in the user prompt, images do not", () => {
  const text = "  一段知识点。  ";
  const { user } = buildAnalyzePrompts({ source: "text", text });
  assert.match(user, /一段知识点/);
  assert.match(user, /6 字/);
  const image = buildAnalyzePrompts({ source: "image" });
  assert.doesNotMatch(image.user, /一段知识点/);
  assert.match(image.user, /图片/);
});

test("a reply carries both the verdict and the cards", () => {
  const result = parseAnalyzeReply(
    reply({
      material: {
        category: "question",
        questionType: "single_choice",
        summary: "一道关于光合作用的选择题",
        reasons: ["有题干", "有四个选项"],
      },
      cards: [
        {
          kind: "choice",
          prompt: "光合作用发生在哪里？",
          options: [
            { text: "叶绿体", correct: true },
            { text: "线粒体", correct: false },
          ],
        },
      ],
      warnings: [],
    }),
  );
  assert.equal(result.material.category, "question");
  assert.equal(result.material.questionType, "single_choice");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].kind, "choice");
  assert.equal(result.candidates[0].answerPresent, true);
});

test("a question the material did not answer stays unanswered and is flagged", () => {
  const result = parseAnalyzeReply(
    reply({
      material: { category: "question", questionType: "short", summary: "一道简答题" },
      cards: [{ kind: "short", prompt: "简述光合作用的意义。", answerPresent: false }],
      warnings: [],
    }),
  );
  const candidate = result.candidates[0];
  assert.equal(candidate.answerPresent, false);
  assert.equal(candidate.draft.answer, "", "没有答案就不能被填一个");
});

test("an omitted answerPresent is inferred from the card's own answer fields", () => {
  assert.equal(inferAnswerPresent({ kind: "choice", prompt: "q", options: [{ text: "a", correct: false }] }), false);
  assert.equal(inferAnswerPresent({ kind: "choice", prompt: "q", options: [{ text: "a", correct: true }] }), true);
  assert.equal(inferAnswerPresent({ kind: "truefalse", prompt: "q" }), false);
  assert.equal(inferAnswerPresent({ kind: "truefalse", prompt: "q", tf: false }), true);
  assert.equal(inferAnswerPresent({ kind: "short", prompt: "q" }), false);
  assert.equal(inferAnswerPresent({ kind: "short", prompt: "q", answer: "a" }), true);
  assert.equal(inferAnswerPresent({ kind: "blank", prompt: "x [[1]]", blanks: [[""]] }), false);
  assert.equal(inferAnswerPresent({ kind: "blank", prompt: "x [[1]]", blanks: [["答案"]] }), true);
});

test("the summary line names the category, the type and the kind filled", () => {
  assert.match(
    materialSummaryLine({ category: "knowledge", questionType: null, summary: "", reasons: [] }, null),
    /知识点/,
  );
  assert.match(
    materialSummaryLine({ category: "question", questionType: "multiple_choice", summary: "", reasons: [] }, null),
    /多选/,
  );
  assert.match(
    materialSummaryLine({ category: "recitation", questionType: null, summary: "", reasons: [] }, null),
    /背诵/,
  );
});

test("a reply without a verdict still produces usable cards", () => {
  const result = parseAnalyzeReply(reply({ cards: [{ kind: "recall", prompt: "q", answer: "a" }] }));
  assert.equal(result.material, null);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].answerPresent, true);
});
test("a card keeps the note path the material labelled", () => {
  const result = parseAnalyzeReply(
    reply({
      material: { category: "knowledge", questionType: null, summary: "线代第七章" },
      cards: [{ kind: "recall", prompt: "第七章讲什么", answer: "特征值与特征向量", sourcePath: "学习/线代.md" }],
    }),
  );
  assert.equal(result.candidates[0].sourcePath, "学习/线代.md");
});