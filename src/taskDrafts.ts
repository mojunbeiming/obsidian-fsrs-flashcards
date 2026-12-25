/**
 * Staged task batches produced by the agent.
 *
 * The agent does not write the todo plugin's notes. It produces a plan, this
 * store holds the items the user has not approved yet, and approval is a
 * separate step the caller performs. Keeping the text in a private file means
 * a bad batch can never reach a note and the inbox survives a restart without
 * replaying a model request -- the same shape as the card draft store.
 *
 * ## Everything is defensive on load
 *
 * This file is written by the plugin, but it is still JSON on disk: a crash can
 * truncate it, an older version can contain fields this one does not know, and
 * a user can edit it. A corrupt file is moved aside by `readSnapshot` rather
 * than overwritten, and a batch that fails the current rules is dropped while
 * its neighbours are kept.
 */

import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";
import { MAX_TASK_PLAN_ITEMS, normalizeTaskPlan, type TaskPlanItem } from "./taskPlan";

/**
 * pending: staged, waiting for the user.
 * approved: the user accepted the batch; the caller writes the items.
 * discarded: reserved for a batch kept for history instead of deleted.
 */
export type TaskDraftStatus = "pending" | "approved" | "discarded";

export interface TaskDraftBatch {
  id: string;
  createdAt: string;
  title: string;
  /** The user's words that produced this batch, kept for the inbox preview. */
  instruction: string;
  items: TaskPlanItem[];
  status: TaskDraftStatus;
}

export interface TaskDraftFile {
  version: 1;
  batches: TaskDraftBatch[];
}

/** How many batches the inbox keeps; the oldest is dropped on overflow. */
export const MAX_TASK_DRAFT_BATCHES = 10;

/** How many items one batch may carry, matching the plan normalizer. */
export const MAX_TASK_DRAFT_ITEMS = MAX_TASK_PLAN_ITEMS;

const FILE = "ai-task-drafts.json";
const STATUSES = new Set<string>(["pending", "approved", "discarded"]);

export class TaskDraftStore {
  private value: TaskDraftFile = { version: 1, batches: [] };
  private readonly fs: FsShim;
  private readonly dir: string;
  /** Set by `load` when the file existed but could not be parsed. */
  corruptBackup: string | null = null;

  constructor(fs: FsShim, dir: string) {
    this.fs = fs;
    this.dir = dir;
  }

  get path(): string {
    const separator = this.dir.endsWith("/") || this.dir.endsWith("\\") ? "" : "/";
    return this.dir + separator + FILE;
  }

  load(): void {
    this.corruptBackup = null;
    const outcome = readSnapshot<Partial<TaskDraftFile>>(this.fs, this.path);
    if (outcome.kind === "corrupt") this.corruptBackup = outcome.backup || null;
    if (outcome.kind !== "ok" || !outcome.data) {
      this.value = { version: 1, batches: [] };
      return;
    }
    const batches: TaskDraftBatch[] = [];
    if (Array.isArray(outcome.data.batches)) {
      for (const entry of outcome.data.batches) {
        const batch = normalizeBatch(entry);
        if (batch) batches.push(batch);
      }
    }
    this.value = { version: 1, batches: batches.slice(0, MAX_TASK_DRAFT_BATCHES) };
  }

  /** Newest first. */
  list(): TaskDraftBatch[] {
    return [...this.value.batches];
  }

  pending(): TaskDraftBatch[] {
    return this.value.batches.filter((batch) => batch.status === "pending");
  }

  get(id: string): TaskDraftBatch | null {
    return this.value.batches.find((batch) => batch.id === id) ?? null;
  }

  /**
   * Add a batch. Returns null when there is nothing to stage -- an empty batch
   * in the inbox would be a button that does nothing.
   *
   * Items are copied and capped, not validated: the caller is expected to have
   * passed them through `normalizeTaskPlan` already. The cap is enforced here
   * too because this store is the last gate before a note is written.
   */
  stage(input: {
    title?: string;
    instruction?: string;
    items: readonly TaskPlanItem[];
  }): TaskDraftBatch | null {
    const items = Array.isArray(input.items)
      ? input.items.slice(0, MAX_TASK_DRAFT_ITEMS).map(copyItem)
      : [];
    if (items.length === 0) return null;
    const batch: TaskDraftBatch = {
      id: "taskdraft-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7),
      createdAt: new Date().toISOString(),
      title: (input.title ?? "").trim(),
      instruction: (input.instruction ?? "").trim(),
      items,
      status: "pending",
    };
    this.value.batches = [batch, ...this.value.batches].slice(0, MAX_TASK_DRAFT_BATCHES);
    this.save();
    return batch;
  }

  /** Mark one batch approved. Returns null when the id is unknown. */
  approve(id: string): TaskDraftBatch | null {
    const batch = this.value.batches.find((entry) => entry.id === id);
    if (!batch) return null;
    if (batch.status !== "approved") {
      batch.status = "approved";
      this.save();
    }
    return batch;
  }

  /** Drop one batch. Returns false when the id was already gone. */
  remove(id: string): boolean {
    const before = this.value.batches.length;
    this.value.batches = this.value.batches.filter((entry) => entry.id !== id);
    if (this.value.batches.length === before) return false;
    this.save();
    return true;
  }

  private save(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}

function copyItem(item: TaskPlanItem): TaskPlanItem {
  return { ...item, tags: Array.isArray(item.tags) ? [...item.tags] : [] };
}

function normalizeBatch(value: unknown): TaskDraftBatch | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  if (typeof value.status !== "string" || !STATUSES.has(value.status)) return null;
  if (!Array.isArray(value.items)) return null;
  // Re-run the plan rules rather than trusting the file: an item written by an
  // older version may name a kind or a date this version cannot represent, and
  // keeping it would make the inbox lie about what approval will write.
  const plan = normalizeTaskPlan(value.items, { maxItems: MAX_TASK_DRAFT_ITEMS });
  if (plan.items.length === 0) return null;
  return {
    id,
    createdAt: typeof value.createdAt === "string" && value.createdAt ? value.createdAt : new Date().toISOString(),
    title: typeof value.title === "string" ? value.title : "",
    instruction: typeof value.instruction === "string" ? value.instruction : "",
    items: plan.items,
    status: value.status as TaskDraftStatus,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
