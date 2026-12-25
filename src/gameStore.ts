/**
 * What the game layer persists: first unlock times, and one record per day of
 * the expedition that actually happened.
 *
 * Everything else -- stability, availability, rank, which achievements hold --
 * is recomputed from the review log. A corrupt file therefore costs a re-
 * announcement, never a wrong number.
 */
import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";

export interface ExpeditionRecord {
  day: string;
  deck: string;
  target: number;
  challengeRetention: number;
  reviews: number;
  accuracy: number;
  deltaS: number;
  nodesImproved: number;
  met: boolean;
}

export interface GameProfile {
  version: 1;
  unlocked: Record<string, string>;
  expeditions: Record<string, ExpeditionRecord>;
}

export function emptyProfile(): GameProfile {
  return { version: 1, unlocked: {}, expeditions: {} };
}

const FILE = "game.json";

export class GameStore {
  private value: GameProfile = emptyProfile();
  private readonly fs: FsShim;
  private readonly dir: string;
  corruptBackup: string | null = null;

  constructor(fs: FsShim, dir: string) {
    this.fs = fs;
    this.dir = dir;
  }

  get path(): string {
    const separator = this.dir.endsWith("/") || this.dir.endsWith("\\") ? "" : "/";
    return this.dir + separator + FILE;
  }

  get profile(): GameProfile {
    return this.value;
  }

  load(): void {
    const outcome = readSnapshot<Partial<GameProfile>>(this.fs, this.path);
    if (outcome.kind === "corrupt") this.corruptBackup = outcome.backup || null;
    if (outcome.kind !== "ok" || !outcome.data) return;
    const raw = outcome.data;
    const unlocked: Record<string, string> = {};
    if (raw.unlocked && typeof raw.unlocked === "object") {
      for (const [id, at] of Object.entries(raw.unlocked)) {
        if (typeof id === "string" && typeof at === "string") unlocked[id] = at;
      }
    }
    const expeditions: Record<string, ExpeditionRecord> = {};
    if (raw.expeditions && typeof raw.expeditions === "object") {
      for (const [day, record] of Object.entries(raw.expeditions)) {
        if (!record || typeof record !== "object") continue;
        const row = record as ExpeditionRecord;
        if (typeof row.deck !== "string") continue;
        expeditions[day] = {
          day: typeof row.day === "string" ? row.day : day,
          deck: row.deck,
          target: Number(row.target) || 0,
          challengeRetention: Number(row.challengeRetention) || 0.85,
          reviews: Number(row.reviews) || 0,
          accuracy: Number(row.accuracy) || 0,
          deltaS: Number(row.deltaS) || 0,
          nodesImproved: Number(row.nodesImproved) || 0,
          met: row.met === true,
        };
      }
    }
    this.value = { version: 1, unlocked, expeditions };
  }

  unlock(id: string, at: string): boolean {
    if (this.value.unlocked[id]) return false;
    this.value.unlocked[id] = at;
    this.save();
    return true;
  }

  recordExpedition(record: ExpeditionRecord): void {
    this.value.expeditions[record.day] = record;
    this.save();
  }

  expeditionFor(day: string): ExpeditionRecord | null {
    return this.value.expeditions[day] ?? null;
  }

  reset(): void {
    this.value = emptyProfile();
    this.save();
  }

  save(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}
