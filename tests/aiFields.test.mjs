/**
 * One-field generation: the gate, the prompt, and the write-back.
 *
 * The gate is asserted first because it is the part that saves a request: a
 * model asked to explain an answer the user has not confirmed explains a guess.
 * The write-back is asserted with a second field left in place, because "only
 * this field changed" is the property that makes the whole feature safe to use
 * on a card whose other fields the user wrote by hand.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  answerReady,
  applyFieldValue,
  buildExplanationPrompts,
  buildFieldPrompts,
  cardContext,
  parseFieldReply,
} from "../.build/aiFields.js";
import { emptyDraft } from "../.build/studio.js";

const reply = (payload) => `好的：\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\``;

test("answerReady is false until the card actually has an answer", () => {
  const recall = emptyDraft("recall");
  assert.equal(answerReady(recall), false);
  assert.equal(answerReady({ ...recall, answer: "光合作用把光能转成化学能" }), true);

  const choice = { ...emptyDraft("choice"), options: [{ text: "A", correct: false }, { text: "B", correct: false }] };
  assert.equal(answerReady(choice), false);
  assert.equal(answerReady({ ...choice, options: [{ text: "A", correct: true }, { text: "B", correct: false }] }), true);

  const tf = emptyDraft("truefalse");
  assert.equal(answerReady(tf), false);
  assert.equal(answerReady({ ...tf, tf: false }), true, "false 也是一个确认过的判断值");

  const blank = emptyDraft("blank");
  assert.equal(answerReady(blank), false);
  assert.equal(answerReady({ ...blank, blanks: [{ answers: ["叶绿体"] }] }), true);

  const essay = emptyDraft("essay");
  assert.equal(answerReady(essay), false);
  assert.equal(answerReady({ ...essay, keyPoints: [{ text: "光反应", required: true }] }), true);
});

test("the field prompt says one part only, and carries the card as context", () => {
  const draft = { ...emptyDraft("recall"), promptInline: "光合作用的意义", answer: "把光能转成化学能" };
  const { system, user } = buildFieldPrompts({ target: "explanation", instruction: "用口诀帮我记住", draft });
  assert.match(system, /只生成/);
  assert.match(system, /不要改动其它部分/);
  assert.match(system, /不得编造/);
  assert.match(user, /光合作用的意义/);
  assert.match(user, /用口诀帮我记住/);
  assert.match(user, /## 记忆技巧/);
});

test("cardContext lists the fields the model needs and caps long ones", () => {
  const draft = { ...emptyDraft("recall"), promptInline: "题", answer: "a".repeat(50) };
  const context = cardContext(draft, 10);
  assert.match(context, /题干\/总结：题/);
  assert.match(context, /答案：a{10}\.\.\./);
});

test("the explanation prompt folds the requested sections in", () => {
  const draft = { ...emptyDraft("recall"), promptInline: "题", answer: "答" };
  const { user } = buildExplanationPrompts(draft, { parts: ["解析", "记忆技巧"] });
  assert.match(user, /分节包含：解析 \/ 记忆技巧/);
});

test("a field reply is parsed according to its target", () => {
  const text = parseFieldReply(reply({ value: "## 解析\n因为所以" }), "explanation");
  assert.equal(text.ok, true);
  assert.match(text.value, /因为所以/);

  const options = parseFieldReply(
    reply({ value: [{ text: "叶绿体", correct: true }, { text: "线粒体", correct: false }] }),
    "options",
  );
  assert.equal(options.ok, true);
  assert.equal(options.value.length, 2);
  assert.equal(options.value[0].correct, true);

  const points = parseFieldReply(reply({ value: [{ text: "要点一", required: true }] }), "keyPoints");
  assert.equal(points.ok, true);
  assert.equal(points.value[0].required, true);

  const bad = parseFieldReply(reply({ value: 42 }), "explanation");
  assert.equal(bad.ok, false);
});

test("applyFieldValue changes only the target field", () => {
  const draft = {
    ...emptyDraft("recall"),
    promptInline: "题干",
    answer: "答案",
    explanation: "旧解析",
  };
  const applied = applyFieldValue(draft, "explanation", "新解析");
  assert.equal(applied.draft.explanation, "新解析");
  assert.equal(applied.draft.promptInline, "题干");
  assert.equal(applied.draft.answer, "答案");
  assert.deepEqual(applied.problems, []);
});

test("applyFieldValue ignores a value of the wrong shape rather than coercing it", () => {
  const draft = { ...emptyDraft("recall"), promptInline: "题干", answer: "答案" };
  const applied = applyFieldValue(draft, "answer", { text: "不是字符串" });
  assert.equal(applied.draft.answer, "答案");
});

test("applyFieldValue replaces options and key points wholesale", () => {
  const choice = { ...emptyDraft("choice"), promptInline: "题" };
  const applied = applyFieldValue(choice, "options", [
    { text: "A", correct: true },
    { text: "B", correct: false },
    { text: "  ", correct: true },
  ]);
  assert.equal(applied.draft.options.length, 2);
  assert.equal(applied.draft.options[0].correct, true);

  const essay = { ...emptyDraft("essay"), promptInline: "题" };
  const points = applyFieldValue(essay, "keyPoints", [{ text: "要点", required: false }]);
  assert.equal(points.draft.keyPoints.length, 1);
});