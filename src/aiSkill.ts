/**
 * The skill this plugin registers with the host.
 *
 * The host owns the model and the key; this plugin owns the prompt, the parse,
 * the draft preview and the write, and `open` hands control back to its own
 * studio view. The metadata is what the host lists, so a user who installs the
 * host sees the feature by name even before opening the flashcards pane.
 */

import { AI_SKILL_API_VERSION, type AiSkillDefinition } from "../sdk/src/ai/aiSkill";

export function flashcardsSkill(open: () => void | Promise<void>): AiSkillDefinition {
  return {
    id: "flashcards.makeCards",
    version: AI_SKILL_API_VERSION,
    minHostVersion: 1,
    title: "flashcards.makeCards  AI 制卡",
    description: "读入文本、选区或图片，生成卡片草稿；草稿必须逐条确认后才会写入。",
    entry: "view",
    open,
  };
}