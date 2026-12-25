import test from "node:test";
import assert from "node:assert/strict";
import { memoryFs } from "./_memfs.mjs";
import { PlanStore } from "../.build/planStore.js";

const basePlan = (over = {}) => ({
  version: 1,
  id: "p1",
  title: "冲刺",
  createdAt: "2026-02-01T00:00:00.000Z",
  updatedAt: "2026-02-02T00:00:00.000Z",
  createdBy: "agent",
  goal: { examDay: "2026-03-04", targetScore: 80, dailyMinutes: 60, notes: "" },
  horizon: { startDay: "2026-03-01", endDay: "2026-03-05" },
  targets: [{ deck: "A", newPerDay: 5, reviewsPerDay: 10, minutesPerDay: 30 }],
  milestones: [{ day: "2026-03-03", label: "阶段一", kind: "goal" }],
  applyToQueue: false,
  ...over,
});

test("a missing file has no active plan", () => {
  const store = new PlanStore(memoryFs(), "/plugin");
  store.load();
  assert.equal(store.active(), null);
  assert.deepEqual(store.list(), []);
});

test("a valid plan is saved, active and reloads", () => {
  const fs = memoryFs();
  const store = new PlanStore(fs, "/plugin");
  store.load();
  assert.deepEqual(store.save(basePlan()), []);
  assert.equal(store.active()?.id, "p1");
  const again = new PlanStore(fs, "/plugin");
  again.load();
  assert.equal(again.active()?.title, "冲刺");
});

test("an invalid plan is refused and does not replace the active one", () => {
  const store = new PlanStore(memoryFs(), "/plugin");
  store.load();
  store.save(basePlan());
  const problems = store.save(basePlan({ horizon: { startDay: "2026-03-05", endDay: "2026-03-01" } }));
  assert.ok(problems.length > 0);
  assert.equal(store.active()?.id, "p1");
});

test("remove falls back to the next plan", () => {
  const store = new PlanStore(memoryFs(), "/plugin");
  store.load();
  store.save(basePlan({ id: "p1" }));
  store.save(basePlan({ id: "p2", title: "第二" }));
  assert.equal(store.active()?.id, "p2");
  store.remove("p2");
  assert.equal(store.active()?.id, "p1");
});

test("a corrupt plan file is backed up", () => {
  const fs = memoryFs();
  fs.writeFile("/plugin/plan.json", "nope");
  const store = new PlanStore(fs, "/plugin");
  store.load();
  assert.equal(store.active(), null);
  assert.ok([...fs.files.keys()].some((path) => path.includes("plan.json.corrupt-")));
});
