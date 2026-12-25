/**
 * User-defined achievements, persisted next to the review log.
 *
 * Definitions are user data: a missing file means none, a corrupt file is
 * backed up rather than overwritten, and saving validates before writing.
 */
import {
  normalizeCustom,
  validateCustom,
  type CustomAchievement,
} from "../sdk/src/achievementMetrics";
import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";

export interface AchievementFile {
  version: 1;
  items: CustomAchievement[];
}

const FILE = "achievements.json";
export const MAX_CUSTOM_ACHIEVEMENTS = 50;

export class AchievementStore {
  private value: AchievementFile = { version: 1, items: [] };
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

  list(): CustomAchievement[] {
    return this.value.items;
  }

  find(id: string): CustomAchievement | null {
    return this.value.items.find((item) => item.id === id) ?? null;
  }

  load(): void {
    const outcome = readSnapshot<Partial<AchievementFile>>(this.fs, this.path);
    if (outcome.kind === "corrupt") this.corruptBackup = outcome.backup || null;
    this.value = { version: 1, items: [] };
    if (outcome.kind !== "ok" || !outcome.data || !Array.isArray(outcome.data.items)) return;
    for (const raw of outcome.data.items.slice(0, MAX_CUSTOM_ACHIEVEMENTS)) {
      if (!raw || typeof raw !== "object") continue;
      const item = normalizeCustom(raw as CustomAchievement);
      if (validateCustom(item).length) continue;
      if (this.value.items.some((entry) => entry.id === item.id)) continue;
      this.value.items.push(item);
    }
  }

  /** Insert or replace one definition; returns validation problems when refused. */
  save(input: CustomAchievement): string[] {
    const item = normalizeCustom(input);
    const problems = validateCustom(item);
    if (problems.length) return problems;
    const index = this.value.items.findIndex((entry) => entry.id === item.id);
    if (index >= 0) this.value.items[index] = item;
    else if (this.value.items.length >= MAX_CUSTOM_ACHIEVEMENTS) return ["最多只能有 " + MAX_CUSTOM_ACHIEVEMENTS + " 个自定义成就"];
    else this.value.items.push(item);
    this.saveFile();
    return [];
  }

  remove(id: string): boolean {
    const before = this.value.items.length;
    this.value.items = this.value.items.filter((item) => item.id !== id);
    if (this.value.items.length === before) return false;
    this.saveFile();
    return true;
  }

  private saveFile(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}
