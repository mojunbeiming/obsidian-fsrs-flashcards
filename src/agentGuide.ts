/**
 * The agent-facing contract: API version and the card/plan guides.
 *
 * Kept in its own module, free of Obsidian imports, because three consumers
 * need the exact same text: the in-plugin chat's installable skill, the
 * `getGuide()` plugin API the agent calls, and the tests. A second copy would
 * drift the moment one of them changed.
 */

/** Bump only when the shape of a `window.sfcFlashcards` method changes. */
export const AGENT_API_VERSION = 3;

export const CARD_GUIDE = `# 闪卡制卡指南

你要把学习材料转成闪卡草稿。**只通过插件 API 暂存草稿，不要改笔记、不要改 data.json。**

## 题型与字段（只有这些）

- recall（背诵）：prompt 是问题，answer 是答案，explanation 可选。
- choice（选择）：prompt 是问题，options 是 2-6 个 {text, correct}，至少一个 correct；两个以上正确项才写 multi: true。
- blank（填空）：prompt 是完整句子，把要考的地方写成 [[1]]、[[2]]；blanks 是二维数组，blanks[0] 是第一个空的答案数组。一个空一张卡。
- truefalse（判断）：prompt 是陈述句，tf 是 true/false。
- short（简答）：prompt 是问题，answer 是参考答案。
- essay（解答/作文）：prompt 是题目，answer 是参考答案，keyPoints 是 [{text, required}]。
- custom（自定义）：prompt + answer，accept 可选。

## 输出

调用 window.sfcFlashcards.stageCards({cards: [...], deck, tags, sourcePaths, instruction})。
每个卡片对象至少要有 kind 与 prompt；答案只能来自材料，读不出来就写进 warnings，不要编。
返回 {ok, accepted, rejected, warnings, batchId}；被拒绝的卡片带 index 与 reason，改完再提交。
`;

export const PLAN_GUIDE = `# 闪卡学习计划指南

先读 window.sfcFlashcards.getContext() 里的当前域、节点读数、牌组计数、复习与巩固数据，再按用户的目标生成计划。
**只通过插件 API 保存计划，不要改笔记或 data.json。**

计划对象：
{"version":1,"id":"...","title":"...","createdAt":"ISO","updatedAt":"ISO","createdBy":"agent",
 "goal":{"examDay":"YYYY-MM-DD 或 null","targetScore":0-100 或 null,"dailyMinutes":1-1440,"notes":""},
 "horizon":{"startDay":"YYYY-MM-DD","endDay":"YYYY-MM-DD"},
 "targets":[{"deck":"...","newPerDay":0-200,"reviewsPerDay":0-200,"minutesPerDay":0-1440}],
 "milestones":[{"day":"YYYY-MM-DD","label":"...","kind":"rank|node|goal|custom","value":0}],
 "applyToQueue":false}

调用 window.sfcFlashcards.savePlan({plan: {...}})。targets 的 deck 用上下文里的 deck 名；
horizon 不超过 730 天；milestones 必须在 horizon 内。返回 {ok, errors}。
`;

export const TASK_GUIDE = [
  "# 闪卡任务计划指南",
  "",
  "先读 window.sfcFlashcards.getContext() 与聊天里的 [Vault context]，了解当前任务与复习情况。",
  "只暂存任务草稿，不要直接写任务笔记，也不要把任务写进闪卡 data.json。",
  "",
  "调用 window.sfcFlashcards.stageTasks({title, instruction, items:[...]})。",
  "每个 item 的字段：",
  "- kind：task / goal / habit，默认 task。",
  "- description：必填，一句话。",
  "- due / scheduled / start：YYYY-MM-DD；三者最多一个；不确定就留空，不要编日期。",
  "- priority：highest / high / medium / low / lowest，或留空。",
  "- recurrence：重复规则文本，例如 every day、每周一；不确定就留空。",
  "- target：正整数；只有目标/习惯才需要。",
  "- tags：字符串数组；note：备注；linkedDeckId：关联牌组。",
  "",
  "返回 {ok, accepted, rejected, batchId}。rejected 带 index 与 reason；修好后再提交。",
  "成功后任务只在草稿箱，告诉用户在任务草稿箱确认；不要自己写任务。",
  "当前用户指令优先；任务日期、优先级和重复规则不能凭空推测。",
].join("\n");

export interface AgentGuideBundle {
  version: number;
  cards: string;
  plan: string;
  tasks: string;
}

/** One stable bundle for the skill and the API. */
export function agentGuides(): AgentGuideBundle {
  return { version: AGENT_API_VERSION, cards: CARD_GUIDE, plan: PLAN_GUIDE, tasks: TASK_GUIDE };
}
