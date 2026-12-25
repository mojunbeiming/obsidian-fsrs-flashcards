import test from "node:test";
import assert from "node:assert/strict";

import { AGENT_SKILL_RELATIVE, buildAgentSkill } from "../.build/agentSkill.js";

const skill = buildAgentSkill({ dataDir: "C:/Vault/.obsidian/plugins/flashcards", cli: "obsidian" });

test("skill declares the API version and the CLI entry points", () => {
  assert.match(skill, /^---\nname: flashcards/m);
  assert.match(skill, /API is version 3/);
  assert.match(skill, /obsidian eval code="JSON\.stringify\(window\.sfcFlashcards\.getContext\(\)\)"/);
  assert.match(skill, /window\.sfcFlashcards\.stageCards/);
  assert.match(skill, /window\.sfcFlashcards\.savePlan/);
  assert.match(skill, /window\.sfcFlashcards\.stageTasks/);
  assert.match(skill, /闪卡任务计划指南/);
  assert.match(skill, /Import AI result|导入 AI 结果/);
});

test("skill carries the fallback path and the card/plan guides", () => {
  assert.equal(AGENT_SKILL_RELATIVE, ".dsh/skills/flashcards/SKILL.md");
  assert.match(skill, /C:\/Vault\/\.obsidian\/plugins\/flashcards\/agent\/out\/latest\.json/);
  assert.match(skill, /闪卡制卡指南/);
  assert.match(skill, /闪卡学习计划指南/);
});

test("skill does not name a remote URL", () => {
  assert.doesNotMatch(skill, /https?:\/\//i);
});