/**
 * Task plans: one validated, ordered shape that both the model reply and the
 * draft inbox can agree on.
 *
 * ## Why this is pure and strict
 *
 * The planner's two failure modes are invisible from the outside. A date that
 * is not `YYYY-MM-DD` is written into a note that no calendar ever reads, and a
 * third date field quietly makes the other two meaningless. So every field is
 * checked here, against the same `isDay` the todo plugin uses, **before**
 * anything reaches a draft or a note.
 *
 * The policy is "reject, do not repair":
 *
 * * an item whose kind, description or dates cannot be read is **left out** and
 *   reported in `rejected` with a reason the caller can show;
 * * an invalid optional value (a priority the line format has no symbol for, a
 *   zero target) rejects the whole item rather than being cleared, because a
 *   silently missing deadline or target is exactly the failure this module
 *   exists to prevent.
 *
 * A whole-plan problem (bad JSON, no items at all) is reported with `index: 0`
 * so the two kinds of rejection are distinguishable.
 *
 * ## The one cross-field rule
 *
 * `due`, `scheduled` and `start` mean three different things and the todo
 * line format can carry all three, but a plan cannot say "this is due Friday
 * and also scheduled Friday and also starts Friday" without pretending they are
 * independent. At most one may be present, as in the existing AI task planner.
 */

import { isDay } from "../sdk/src/clock";

/** The three kinds of entity the todo plugin has, in the order a plan reads. */
export type TaskKind = "task" | "goal" | "habit";

/** The five priorities the task line format has symbols for. */
export type TaskPriority = "highest" | "high" | "medium" | "low" | "lowest";

export const TASK_KINDS: readonly TaskKind[] = ["task", "goal", "habit"];
export const TASK_PRIORITIES: readonly TaskPriority[] = ["highest", "high", "medium", "low", "lowest"];

/**
 * How many entries one plan may contain.
 *
 * The same ceiling the draft store uses for a batch. A plan longer than this is
 * almost certainly a model looping, and staging a hundred items is already more
 * than a person will review in one sitting.
 */
export const MAX_TASK_PLAN_ITEMS = 100;

/** One normalized entry. Absent optional fields are explicit nulls, not holes. */
export interface TaskPlanItem {
  kind: TaskKind;
  description: string;
  /** At most one of the three dates is ever non-null. */
  due: string | null;
  scheduled: string | null;
  start: string | null;
  priority: TaskPriority | null;
  /** A recurrence rule as text; the todo plugin owns its dialect. */
  recurrence: string | null;
  /** A positive count for a goal, or a per-occurrence quota for a habit. */
  target: number | null;
  tags: string[];
  note: string;
  /** The deck a task should be linked to, when the plan came from study material. */
  linkedDeckId: string | null;
}

export interface TaskPlanRejection {
  /** 1-based position in the input; 0 when the whole input is unusable. */
  index: number;
  reason: string;
}

export interface TaskPlanResult {
  /** True only when every entry was accepted and the plan is not empty. */
  ok: boolean;
  items: TaskPlanItem[];
  rejected: TaskPlanRejection[];
  title: string;
}

const KIND_SET = new Set<string>(TASK_KINDS);
const PRIORITY_SET = new Set<string>(TASK_PRIORITIES);

/**
 * Normalize anything a planner might hand us into a checked plan.
 *
 * Accepts:
 *
 * * an **array** of entries (title is `""`);
 * * an **object** with an `items` array and optional `title`;
 * * a **JSON string** of either of those;
 * * a **single item object** (a one-item plan), for callers that only have one.
 *
 * Unknown keys are ignored rather than copied, so a model that invents a field
 * cannot smuggle it into a note.
 */
export function normalizeTaskPlan(
  input: unknown,
  options: { maxItems?: number } = {},
): TaskPlanResult {
  const failed = (reason: string): TaskPlanResult => ({
    ok: false,
    items: [],
    rejected: [{ index: 0, reason }],
    title: "",
  });

  let value: unknown = input;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return failed("没有任何任务内容。");
    try {
      value = JSON.parse(text);
    } catch (error) {
      return failed(`JSON 解析失败：${messageOf(error)}`);
    }
  }

  let rawItems: unknown[];
  let title = "";
  if (Array.isArray(value)) {
    rawItems = value;
  } else if (isRecord(value) && Array.isArray(value.items)) {
    rawItems = value.items;
    title = textOf(value.title) ?? "";
  } else if (isRecord(value) && value.items !== undefined) {
    return failed("items 必须是一个数组。");
  } else if (isRecord(value)) {
    // A bare item is accepted as a one-item plan: an agent that only found one
    // thing to do should not have to wrap it in an envelope to be understood.
    rawItems = [value];
  } else {
    return failed("输入必须是一个任务条目、条目数组，或带 items 的计划对象。");
  }

  const maxItems =
    options.maxItems && Number.isFinite(options.maxItems) && options.maxItems > 0
      ? Math.floor(options.maxItems)
      : MAX_TASK_PLAN_ITEMS;
  const items: TaskPlanItem[] = [];
  const rejected: TaskPlanRejection[] = [];
  rawItems.forEach((entry, position) => {
    const index = position + 1;
    if (items.length >= maxItems) {
      rejected.push({ index, reason: `超出上限（${maxItems} 条），这一项已忽略。` });
      return;
    }
    const outcome = normalizeItem(entry);
    if (!outcome.ok) {
      rejected.push({ index, reason: `第 ${index} 项：${outcome.reason}` });
      return;
    }
    items.push(outcome.item);
  });
  if (items.length === 0 && rejected.length === 0) {
    rejected.push({ index: 0, reason: "没有任何任务条目。" });
  }
  return { ok: rejected.length === 0 && items.length > 0, items, rejected, title };
}

type ItemOutcome =
  | { ok: true; item: TaskPlanItem }
  | { ok: false; reason: string };

function normalizeItem(entry: unknown): ItemOutcome {
  if (!isRecord(entry)) return { ok: false, reason: "不是一个对象。" };

  const kindText = textOf(entry.kind)?.toLowerCase();
  if (!kindText || !KIND_SET.has(kindText)) {
    return { ok: false, reason: "kind 缺失或无法识别（只能是 task / goal / habit）。" };
  }
  const kind = kindText as TaskKind;

  const description = textOf(entry.description);
  if (!description) return { ok: false, reason: "缺少 description。" };

  const dates = { due: null as string | null, scheduled: null as string | null, start: null as string | null };
  for (const field of ["due", "scheduled", "start"] as const) {
    const raw = entry[field];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string") return { ok: false, reason: `${field} 不是日期字符串。` };
    const value = raw.trim();
    if (!value) continue;
    if (!isDay(value)) return { ok: false, reason: `${field}「${value}」不是 YYYY-MM-DD。` };
    dates[field] = value;
  }
  const filled = (["due", "scheduled", "start"] as const).filter((field) => dates[field] !== null);
  if (filled.length > 1) {
    return { ok: false, reason: "due / scheduled / start 最多只能填一个。" };
  }

  const priority = normalizePriority(entry.priority);
  if (priority === false) {
    return {
      ok: false,
      reason: `优先级「${String(entry.priority)}」不认识（只能是 highest / high / medium / low / lowest）。`,
    };
  }

  const recurrenceRaw = entry.recurrence;
  let recurrence: string | null = null;
  if (recurrenceRaw !== undefined && recurrenceRaw !== null) {
    if (typeof recurrenceRaw !== "string") return { ok: false, reason: "recurrence 不是字符串。" };
    recurrence = recurrenceRaw.trim() || null;
  }

  const targetRaw = entry.target;
  let target: number | null = null;
  if (targetRaw !== undefined && targetRaw !== null && targetRaw !== "") {
    if (typeof targetRaw !== "number" || !Number.isFinite(targetRaw) || targetRaw <= 0) {
      return { ok: false, reason: "target 必须是正数。" };
    }
    target = targetRaw;
  }

  const tags = normalizeTags(entry.tags);
  if (tags === false) return { ok: false, reason: "tags 必须是不含空值的字符串数组。" };

  const noteRaw = entry.note;
  let note = "";
  if (noteRaw !== undefined && noteRaw !== null) {
    if (typeof noteRaw !== "string") return { ok: false, reason: "note 不是字符串。" };
    note = noteRaw.trim();
  }

  const deckRaw = entry.linkedDeckId;
  let linkedDeckId: string | null = null;
  if (deckRaw !== undefined && deckRaw !== null && deckRaw !== "") {
    if (typeof deckRaw !== "string") return { ok: false, reason: "linkedDeckId 不是字符串。" };
    linkedDeckId = deckRaw.trim() || null;
  }

  return {
    ok: true,
    item: {
      kind,
      description,
      due: dates.due,
      scheduled: dates.scheduled,
      start: dates.start,
      priority,
      recurrence,
      target,
      tags,
      note,
      linkedDeckId,
    },
  };
}

/** null = absent, false = present but unreadable. */
function normalizePriority(value: unknown): TaskPriority | null | false {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return false;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  return PRIORITY_SET.has(text) ? (text as TaskPriority) : false;
}

/**
 * Tag names, in the one spelling the note writer can round-trip.
 *
 * Obsidian writes tags without the leading `#` and does not allow whitespace
 * inside one. Rather than rejecting an otherwise good item over a decorative
 * `#`, strip the prefix and drop entries that still cannot be a tag; the kept
 * set is deduplicated so the same tag is not written twice on one line.
 */
function normalizeTags(value: unknown): string[] | false {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return false;
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return false;
    const cleaned = entry.trim().replace(/^#+/, "").trim();
    if (!cleaned || /[\s#]/.test(cleaned) || tags.includes(cleaned)) continue;
    tags.push(cleaned);
  }
  return tags;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
