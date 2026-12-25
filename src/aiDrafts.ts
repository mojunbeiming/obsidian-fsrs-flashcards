/**
 * Staged card batches produced by the DSH agent.
 *
 * The agent never writes this plugin's card store. It writes a result JSON into
 * `agent/out/`; this store holds the *drafts* the user still has to confirm.
 * Keeping them in a separate file means a bad batch cannot reach the scheduler,
 * and the inbox can survive a restart without replaying a model request.
 */

import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";
import type { StudioDraft } from "./studio";

export interface DraftBatch {
  id: string;
  createdAt: string;
  deck: string;
  tags: string[];
  sourcePaths: string[];
  instruction: string;
  cards: StudioDraft[];
  status: "pending" | "applied" | "discarded";
}

export interface DraftFile {
  version: 1;
  batches: DraftBatch[];
}

export const MAX_DRAFT_BATCHES = 10;
export const MAX_DRAFT_CARDS = 100;

const FILE = "ai-drafts.json";

export class DraftStore {
  private value: DraftFile = { version: 1, batches: [] };
  private readonly fs: FsShim;
  private readonly dir: string;

  constructor(fs: FsShim, dir: string) {
    this.fs = fs;
    this.dir = dir;
  }

  get path(): string {
    const separator = this.dir.endsWith("/") || this.dir.endsWith("\\") ? "" : "/";
    return this.dir + separator + FILE;
  }

  load(): void {
    const outcome = readSnapshot<Partial<DraftFile>>(this.fs, this.path);
    if (outcome.kind !== "ok" || !outcome.data) {
      this.value = { version: 1, batches: [] };
      return;
    }
    const raw = outcome.data;
    const batches: DraftBatch[] = [];
    if (Array.isArray(raw.batches)) {
      for (const entry of raw.batches) {
        const batch = normalizeBatch(entry);
        if (batch) batches.push(batch);
      }
    }
    this.value = { version: 1, batches: batches.slice(0, MAX_DRAFT_BATCHES) };
  }

  list(): DraftBatch[] {
    return [...this.value.batches];
  }

  stage(input: Omit<DraftBatch, "id" | "createdAt" | "status">): DraftBatch {
    const batch: DraftBatch = {
      id: "draft-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7),
      createdAt: new Date().toISOString(),
      status: "pending",
      deck: input.deck,
      tags: [...input.tags],
      sourcePaths: [...input.sourcePaths],
      instruction: input.instruction,
      cards: input.cards.slice(0, MAX_DRAFT_CARDS),
    };
    this.value.batches = [batch, ...this.value.batches].slice(0, MAX_DRAFT_BATCHES);
    this.save();
    return batch;
  }

  setStatus(id: string, status: DraftBatch["status"]): void {
    const batch = this.value.batches.find((entry) => entry.id === id);
    if (!batch) return;
    batch.status = status;
    this.save();
  }

  remove(id: string): void {
    this.value.batches = this.value.batches.filter((entry) => entry.id !== id);
    this.save();
  }

  private save(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}

function normalizeBatch(value: unknown): DraftBatch | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  if (record.status !== "pending" && record.status !== "applied" && record.status !== "discarded") return null;
  if (!Array.isArray(record.cards)) return null;
  return {
    id: record.id,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    deck: typeof record.deck === "string" ? record.deck : "",
    tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [],
    sourcePaths: Array.isArray(record.sourcePaths)
      ? record.sourcePaths.filter((path): path is string => typeof path === "string")
      : [],
    instruction: typeof record.instruction === "string" ? record.instruction : "",
    cards: record.cards.filter((card): card is StudioDraft => !!card && typeof card === "object") as StudioDraft[],
    status: record.status,
  };
}
