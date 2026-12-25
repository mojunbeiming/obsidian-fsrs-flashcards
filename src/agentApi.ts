/**
 * The public flashcard API a local agent reaches through `obsidian eval`.
 *
 * The agent owns reasoning and tools; this object owns the domain boundary. It
 * accepts untrusted JSON from an agent, validates through the same card/plan
 * paths the UI uses, and returns a structured verdict instead of silently
 * dropping bad entries. The implementation is injected so the adapter can be
 * tested without Obsidian or a real plugin instance.
 */

import type { AgentContext } from "./agentContext";
import { AGENT_API_VERSION, agentGuides, type AgentGuideBundle } from "./agentGuide";

export interface StageCardsInput {
  cards: unknown[];
  deck?: string;
  tags?: string[];
  sourcePaths?: string[];
  instruction?: string;
}

export interface StageCardsRejection {
  index: number;
  reason: string;
}

export interface StageCardsResult {
  ok: boolean;
  accepted: number;
  rejected: StageCardsRejection[];
  warnings: string[];
  batchId?: string;
}

export interface SavePlanResult {
  ok: boolean;
  errors: string[];
}

export interface StageTasksInput {
  title?: string;
  instruction?: string;
  items: unknown[];
}

export interface StageTasksResult {
  ok: boolean;
  accepted: number;
  rejected: { index: number; reason: string }[];
  batchId?: string;
}

export interface AgentApiDeps {
  /** The current vault/domain snapshot. */
  context(): AgentContext;
  /** Validate and stage cards; never write the card store. */
  stageCards(input: StageCardsInput): StageCardsResult;
  /** Validate and persist a plan. */
  savePlan(plan: unknown): SavePlanResult;
  /** Validate and stage task-plan items; never writes tasks. */
  stageTasks(input: StageTasksInput): StageTasksResult;
  /** A compact progress snapshot, provider-neutral. */
  progress(): unknown;
}

/** The object installed as `window.sfcFlashcards`. */
export interface FlashcardAgentApi {
  readonly version: number;
  getContext(): AgentContext;
  getGuide(): AgentGuideBundle;
  stageCards(input: unknown): StageCardsResult;
  savePlan(input: unknown): SavePlanResult;
  stageTasks(input: unknown): StageTasksResult;
  getProgress(): unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0).map((entry) => entry.trim());
}

/** Parse the object-or-JSON-string shape an eval invocation can produce. */
export function readStageInput(value: unknown): StageCardsInput | null {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (Array.isArray(raw)) raw = { cards: raw };
  const record = asRecord(raw);
  if (!record) return null;
  const cards = Array.isArray(record.cards) ? record.cards : Array.isArray(record.items) ? record.items : null;
  if (!cards) return null;
  return {
    cards,
    deck: typeof record.deck === "string" ? record.deck.trim() : "",
    tags: asStringList(record.tags),
    sourcePaths: asStringList(record.sourcePaths),
    instruction: typeof record.instruction === "string" ? record.instruction.trim() : "",
  };
}

/** Task plans may arrive as an array, an items object, or JSON. */
export function readStageTasksInput(value: unknown): StageTasksInput | null {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (Array.isArray(raw)) raw = { items: raw };
  const record = asRecord(raw);
  if (!record) return null;
  const items = Array.isArray(record.items) ? record.items : Array.isArray(record.tasks) ? record.tasks : null;
  if (!items) return null;
  return {
    items,
    title: typeof record.title === "string" ? record.title.trim() : "",
    instruction: typeof record.instruction === "string" ? record.instruction.trim() : "",
  };
}

/** Plan payloads may arrive as `{plan}` or as the plan itself. */
export function readPlanInput(value: unknown): unknown {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  const record = asRecord(raw);
  if (!record) return null;
  return record.plan !== undefined ? record.plan : raw;
}

function failed(reason: string): StageCardsResult {
  return { ok: false, accepted: 0, rejected: [{ index: 0, reason }], warnings: [] };
}

/**
 * Build the API object.
 *
 * Every method is synchronous and returns plain JSON: `obsidian eval` prints a
 * return value, and a Promise would be reported as `[object Promise]` before
 * the plugin could answer.
 */
export function createAgentApi(deps: AgentApiDeps): FlashcardAgentApi {
  const api: FlashcardAgentApi = {
    version: AGENT_API_VERSION,
    getContext: () => ({ ...deps.context(), version: AGENT_API_VERSION }),
    getGuide: () => agentGuides(),
    stageCards: (input: unknown): StageCardsResult => {
      const parsed = readStageInput(input);
      if (!parsed) return failed("stageCards 需要一个 { cards: [...] } 对象，或一个卡片数组。");
      if (!parsed.cards.length) return failed("cards 为空。");
      try {
        return deps.stageCards(parsed);
      } catch (error) {
        return failed("stageCards 失败：" + (error instanceof Error ? error.message : String(error)));
      }
    },
    savePlan: (input: unknown): SavePlanResult => {
      const plan = readPlanInput(input);
      if (!plan) return { ok: false, errors: ["savePlan 需要一个计划对象。"] };
      try {
        return deps.savePlan(plan);
      } catch (error) {
        return { ok: false, errors: ["savePlan 失败：" + (error instanceof Error ? error.message : String(error))] };
      }
    },
    stageTasks: (input: unknown): StageTasksResult => {
      const parsed = readStageTasksInput(input);
      if (!parsed) return { ok: false, accepted: 0, rejected: [{ index: 0, reason: "stageTasks 需要一个 { items: [...] } 对象或数组。" }] };
      try {
        return deps.stageTasks(parsed);
      } catch (error) {
        return { ok: false, accepted: 0, rejected: [{ index: 0, reason: "stageTasks 失败：" + (error instanceof Error ? error.message : String(error)) }] };
      }
    },
    getProgress: () => deps.progress(),
  };
  return Object.freeze(api);
}
