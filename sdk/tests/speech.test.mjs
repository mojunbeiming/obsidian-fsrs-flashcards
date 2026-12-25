/**
 * Speech shaping: what the voice is actually told.
 *
 * These assertions are about the text, not the audio: a Markdown image read out
 * loud or a budget prefix ("二十五秒") is a bug the user hears rather than sees.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cardAnswerSpeech,
  cardQuestionSpeech,
  splitSpeech,
  speechCacheName,
  speechCachePath,
  speechText,
  speechTextTag,
} from "../.build/speech.js";

const card = {
  id: "gt3-001",
  file: "cards.md",
  kind: "basic",
  deck: "国考::图形推理",
  tags: ["图形推理", "数量", "P1"],
  state: "new",
  due: "2026-11-17",
  learningStep: null,
  stability: 0,
  difficulty: 0,
  reps: 0,
  lapses: 0,
  intervalDays: 0,
  lastReview: null,
  suspended: false,
  preview: "⏱25s｜图形49·案例49.2.1 内外不规则+出头｜![[gti-049.2.1-q.png]] 问号处该选哪一项？（选项见图内 A–D）",
};

test("speechText drops the time budget and the image embed", () => {
  const text = speechText("⏱25s｜图形49·案例49.2.1 内外不规则+出头｜![[gti-049.2.1-q.png]]\n问号处该选哪一项？");
  assert.equal(text.includes("25s"), false);
  assert.equal(text.includes("gti-049"), false);
  assert.match(text, /问号处该选哪一项/);
});

test("speechText keeps link aliases and strips markup", () => {
  assert.equal(speechText("看 [[01 索引|总纲]] 的 **重点**"), "看 总纲 的 重点");
  assert.equal(speechText("没有链接的 [文字](https://example.com)"), "没有链接的 文字");
});

test("speechText cuts long text at a sentence end", () => {
  // Six characters reach into the second sentence, so the cut backs up to the
  // first full stop instead of slicing mid-sentence.
  const text = speechText("第一句话。第二句话。第三句话。", 6);
  assert.equal(text, "第一句话。");
});

test("cardQuestionSpeech reads the options by letter", () => {
  const withOptions = {
    ...card,
    content: {
      kind: "choice",
      promptSource: "inline",
      promptInline: "图形序列的规律是什么？",
      options: [
        { text: "对称", correct: true },
        { text: "笔画", correct: false },
        { text: "位置", correct: false },
        { text: "数量", correct: false },
      ],
    },
  };
  const text = cardQuestionSpeech(withOptions);
  assert.match(text, /图形序列的规律是什么/);
  assert.match(text, /A、对称；B、笔画/);
});

test("cardAnswerSpeech prefers the answer text and appends the explanation", () => {
  const answered = {
    ...card,
    content: { kind: "choice", promptSource: "inline", answer: "C", explanation: "内外不规则加出头，所以是一笔画。" },
  };
  const text = cardAnswerSpeech(answered);
  assert.match(text, /^C。?/);
  assert.match(text, /一笔画/);
});

test("splitSpeech keeps sentences whole and never exceeds the limit", () => {
  const pieces = splitSpeech("一二三四五。六七八九十。十一十二。", 8);
  assert.ok(pieces.length >= 2);
  for (const piece of pieces) assert.ok(piece.length <= 8, piece);
  assert.equal(pieces.join(""), "一二三四五。六七八九十。十一十二。");
});

test("splitSpeech returns nothing for empty text", () => {
  assert.deepEqual(splitSpeech("   "), []);
});

test("speechCacheName is stable for the same text and changes for a new one", () => {
  const a = speechCacheName("gt3-001", "question", "同样的文字", "wav");
  const b = speechCacheName("gt3-001", "question", "同样的文字", "wav");
  const c = speechCacheName("gt3-001", "question", "改过的文字", "wav");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^S-gt3-001-question-[0-9a-f]{12}\.wav$/);
});

test("speechCachePath tolerates empty and slashed folders", () => {
  assert.equal(speechCachePath("13天冲刺/_语音", "a.wav"), "13天冲刺/_语音/a.wav");
  assert.equal(speechCachePath("/13天冲刺/_语音/", "a.wav"), "13天冲刺/_语音/a.wav");
  assert.equal(speechCachePath("", "a.wav"), "a.wav");
});

test("speechTextTag is deterministic and content-addressed", () => {
  assert.equal(speechTextTag("abc"), speechTextTag("abc"));
  assert.notEqual(speechTextTag("abc"), speechTextTag("abd"));
  assert.equal(speechTextTag("abc").length, 12);
});
