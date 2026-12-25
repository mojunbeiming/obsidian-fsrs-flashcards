/**
 * Persisted study plans.
 *
 * A plan is advisory: it records targets and milestones, and the progress page
 * compares the review log against them. It does not rewrite the scheduler in
 * this version, so a bad plan can never change what is due; removing it is
 * harmless.
 */

import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";
import { normalizePlan, validatePlan, type StudyPlan } from "../sdk/src/plan";

export interface PlanFile {
  version: 1;
  activePlanId: string;
  plans: StudyPlan[];
}

const FILE = "plan.json";

export class PlanStore {
  private value: PlanFile = { version: 1, activePlanId: "", plans: [] };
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

  get file(): PlanFile {
    return this.value;
  }

  load(): void {
    const outcome = readSnapshot<Partial<PlanFile>>(this.fs, this.path);
    if (outcome.kind === "corrupt") this.corruptBackup = outcome.backup || null;
    if (outcome.kind !== "ok" || !outcome.data) {
      this.value = { version: 1, activePlanId: "", plans: [] };
      return;
    }
    const raw = outcome.data;
    const plans: StudyPlan[] = [];
    if (Array.isArray(raw.plans)) {
      for (const entry of raw.plans) {
        const plan = normalizePlan(entry);
        if (plan && validatePlan(plan).length === 0) plans.push(plan);
      }
    }
    const activePlanId =
      typeof raw.activePlanId === "string" && plans.some((plan) => plan.id === raw.activePlanId)
        ? raw.activePlanId
        : plans[0]?.id ?? "";
    this.value = { version: 1, activePlanId, plans };
  }

  list(): StudyPlan[] {
    return [...this.value.plans];
  }

  active(): StudyPlan | null {
    return this.value.plans.find((plan) => plan.id === this.value.activePlanId) ?? null;
  }

  /** Validate and insert/replace one plan; returns problems when refused. */
  save(input: unknown): string[] {
    const plan = normalizePlan(input);
    if (!plan) return ["计划结构不合法。"];
    const problems = validatePlan(plan);
    if (problems.length) return problems;
    const index = this.value.plans.findIndex((entry) => entry.id === plan.id);
    if (index >= 0) this.value.plans[index] = plan;
    else this.value.plans.push(plan);
    this.value.activePlanId = plan.id;
    this.write();
    return [];
  }

  remove(id: string): void {
    this.value.plans = this.value.plans.filter((plan) => plan.id !== id);
    if (this.value.activePlanId === id) this.value.activePlanId = this.value.plans[0]?.id ?? "";
    this.write();
  }

  private write(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}
