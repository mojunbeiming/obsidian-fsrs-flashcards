import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_TASK_PLAN_ITEMS,
  normalizeTaskPlan,
} from "../.build/taskPlan.js";

function item(overrides = {}) {
  return { kind: "task", description: "复习单词", ...overrides };
}

function reasons(result) {
  return result.rejected.map((entry) => entry.reason).join(" | ");
}

test("an envelope with one complete item normalizes every field", () => {
  const result = normalizeTaskPlan({
    title: "  一周计划  ",
    items: [
      {
        kind: "Task",
        description: "  背 50 个单词  ",
        due: " 2026-11-10 ",
        priority: "HIGH",
        recurrence: " every day ",
        target: 50,
        tags: ["#英语", " 复习 ", "", "#英语", "坏 标签"],
        note: "  早上做  ",
        linkedDeckId: " deck-1 ",
        unknownField: "ignored",
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.title, "一周计划");
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.items, [
    {
      kind: "task",
      description: "背 50 个单词",
      due: "2026-11-10",
      scheduled: null,
      start: null,
      priority: "high",
      recurrence: "every day",
      target: 50,
      tags: ["英语", "复习"],
      note: "早上做",
      linkedDeckId: "deck-1",
    },
  ]);
});

test("an array is accepted and has no title", () => {
  const result = normalizeTaskPlan([item(), item({ kind: "habit", recurrence: "every week" })]);
  assert.equal(result.ok, true);
  assert.equal(result.title, "");
  assert.equal(result.items.length, 2);
  assert.equal(result.items[1].kind, "habit");
});

test("a JSON string is accepted like the object it encodes", () => {
  const text = JSON.stringify({ title: "计划", items: [item({ due: "2026-11-10" })] });
  const result = normalizeTaskPlan(text);
  assert.equal(result.ok, true);
  assert.equal(result.title, "计划");
  assert.equal(result.items[0].due, "2026-11-10");
});

test("a single bare item becomes a one-item plan", () => {
  const result = normalizeTaskPlan(item({ priority: "low" }));
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].priority, "low");
});

test("invalid JSON is a whole-input rejection, not a crash", () => {
  const result = normalizeTaskPlan("{not json");
  assert.equal(result.ok, false);
  assert.deepEqual(result.items, []);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].index, 0);
  assert.match(result.rejected[0].reason, /JSON/);
});

test("an empty list is rejected with index 0", () => {
  const result = normalizeTaskPlan([]);
  assert.equal(result.ok, false);
  assert.equal(result.rejected[0].index, 0);
});

test("items must be an array when supplied", () => {
  const result = normalizeTaskPlan({ items: "nope" });
  assert.equal(result.ok, false);
  assert.match(reasons(result), /items/);
});

test("a bad entry is rejected while its neighbours are kept", () => {
  const result = normalizeTaskPlan([42, item({ description: "第二个" }), item({ kind: "checkpoint" })]);
  assert.equal(result.ok, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].description, "第二个");
  assert.equal(result.rejected.length, 2);
  assert.equal(result.rejected[0].index, 1);
  assert.match(result.rejected[0].reason, /对象/);
  assert.equal(result.rejected[1].index, 3);
  assert.match(result.rejected[1].reason, /kind/);
});

test("kind and description are required and constrained", () => {
  for (const bad of [{ description: "x" }, { kind: "task" }, { kind: "task", description: "   " }]) {
    const result = normalizeTaskPlan([bad]);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.items.length, 0);
  }
});

test("all three kinds and all five priorities are accepted", () => {
  const items = [];
  for (const kind of ["task", "goal", "habit"]) {
    for (const priority of ["highest", "high", "medium", "low", "lowest"]) {
      items.push(item({ kind, priority }));
    }
  }
  const result = normalizeTaskPlan(items);
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 15);
});

test("dates must be real YYYY-MM-DD civil days", () => {
  for (const bad of ["2026-02-30", "2026-2-3", "明天", "2026/11/10"]) {
    const result = normalizeTaskPlan([item({ due: bad })]);
    assert.equal(result.ok, false, bad);
    assert.match(reasons(result), /YYYY-MM-DD/);
  }
  const result = normalizeTaskPlan([item({ due: "2026-02-28" })]);
  assert.equal(result.ok, true);
});

test("a non-string date is rejected rather than coerced", () => {
  const result = normalizeTaskPlan([item({ due: 20261110 })]);
  assert.equal(result.ok, false);
  assert.match(reasons(result), /due/);
});

test("due, scheduled and start are mutually exclusive", () => {
  for (const fields of [
    { due: "2026-11-10", scheduled: "2026-11-11" },
    { due: "2026-11-10", start: "2026-11-09" },
    { scheduled: "2026-11-10", start: "2026-11-09" },
    { due: "2026-11-10", scheduled: "2026-11-11", start: "2026-11-09" },
  ]) {
    const result = normalizeTaskPlan([item(fields)]);
    assert.equal(result.ok, false, JSON.stringify(fields));
    assert.match(reasons(result), /最多只能填一个/);
  }
});

test("each of the three dates is accepted on its own", () => {
  for (const field of ["due", "scheduled", "start"]) {
    const result = normalizeTaskPlan([item({ [field]: "2026-11-10" })]);
    assert.equal(result.ok, true);
    assert.equal(result.items[0][field], "2026-11-10");
  }
});

test("an unknown priority rejects the item instead of dropping the field", () => {
  for (const bad of ["urgent", "none", 1]) {
    const result = normalizeTaskPlan([item({ priority: bad })]);
    assert.equal(result.ok, false, String(bad));
    assert.match(reasons(result), /优先级/);
  }
});

test("target must be a positive number", () => {
  for (const bad of [0, -1, "3", Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = normalizeTaskPlan([item({ target: bad })]);
    assert.equal(result.ok, false, String(bad));
    assert.match(reasons(result), /target/);
  }
  const result = normalizeTaskPlan([item({ target: 3 })]);
  assert.equal(result.ok, true);
  assert.equal(result.items[0].target, 3);
});

test("tags must be strings and are normalized to the note spelling", () => {
  const good = normalizeTaskPlan([item({ tags: ["#英语", "复习", "#英语", ""] })]);
  assert.equal(good.ok, true);
  assert.deepEqual(good.items[0].tags, ["英语", "复习"]);

  for (const bad of ["英语", ["英语", 3], [null]]) {
    const result = normalizeTaskPlan([item({ tags: bad })]);
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.match(reasons(result), /tags/);
  }
});

test("note, recurrence and linkedDeckId must be strings when present", () => {
  for (const bad of [{ note: 3 }, { recurrence: 3 }, { linkedDeckId: 3 }]) {
    const result = normalizeTaskPlan([item(bad)]);
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
  const empty = normalizeTaskPlan([item({ note: "  ", recurrence: "", linkedDeckId: "" })]);
  assert.equal(empty.ok, true);
  assert.deepEqual(
    [empty.items[0].note, empty.items[0].recurrence, empty.items[0].linkedDeckId],
    ["", null, null],
  );
});

test("the number of items is bounded", () => {
  const many = Array.from({ length: MAX_TASK_PLAN_ITEMS + 2 }, (_, index) =>
    item({ description: "任务 " + index }),
  );
  const result = normalizeTaskPlan(many);
  assert.equal(result.items.length, MAX_TASK_PLAN_ITEMS);
  assert.equal(result.rejected.length, 2);
  assert.equal(result.rejected[0].index, MAX_TASK_PLAN_ITEMS + 1);
  assert.match(result.rejected[0].reason, /上限/);
  assert.equal(result.ok, false);
});

test("callers can lower the per-plan limit", () => {
  const result = normalizeTaskPlan([item(), item(), item()], { maxItems: 2 });
  assert.equal(result.items.length, 2);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0].index, 3);
});

test("a non-string title is ignored rather than copied", () => {
  const result = normalizeTaskPlan({ title: 42, items: [item()] });
  assert.equal(result.ok, true);
  assert.equal(result.title, "");
});

test("unknown top-level types are rejected", () => {
  for (const bad of [null, 42, true]) {
    const result = normalizeTaskPlan(bad);
    assert.equal(result.ok, false, String(bad));
    assert.equal(result.rejected[0].index, 0);
  }
});
