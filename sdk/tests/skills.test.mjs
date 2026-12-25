import test from "node:test";
import assert from "node:assert/strict";
import { buildSkillTree, moduleOfDeck, parseTargetSeconds, targetSecondsOfCard } from "../.build/skills.js";

function card(id, deck, tags = [], extra = {}) {
  return { id, file: "n.md", kind: "basic", deck, tags, state: "new", due: "2026-11-16", learningStep: null, stability: 0, difficulty: 0, reps: 0, lapses: 0, intervalDays: 0, lastReview: null, suspended: false, ...extra };
}

test("the deck's short name folds into one module", () => {
  assert.equal(moduleOfDeck("国考::图形推理"), "图形推理");
  assert.equal(moduleOfDeck("国考::图推"), "图形推理");
  assert.equal(moduleOfDeck("速算"), "速算");
});

test("the target is read from a stored field or the preview", () => {
  assert.equal(parseTargetSeconds("⏱25s｜图形49"), 25);
  assert.equal(parseTargetSeconds("no marker"), null);
  assert.equal(targetSecondsOfCard(card("a", "国考::速算")), null);
  assert.equal(targetSecondsOfCard(card("b", "国考::速算", [], { targetSeconds: 20 })), 20);
  assert.equal(targetSecondsOfCard(card("c", "国考::速算", [], { preview: "⏱15s｜x" })), 15);
});

test("a card belongs to the narrowest list, never the summary group", () => {
  const cards = [card("c1", "国考::速算", ["速算", "识别"]), card("c2", "国考::速算", ["速算", "识别"]), card("c3", "国考::速算", ["速算", "尾数法"])];
  const lists = [
    { id: "all", name: "速算 · 能力卡（全部）(3)", cardIds: ["c1", "c2", "c3"] },
    { id: "skill", name: "速算·识别(2)", cardIds: ["c1", "c2"] },
    { id: "mixed", name: "速算·交错混练(3)", cardIds: ["c1", "c2", "c3"] },
  ];
  const tree = buildSkillTree(cards, lists);
  assert.equal(tree.byCard.get("c1"), "skill");
  assert.equal(tree.byCard.get("c3"), "tag:速算::尾数法");
  const skill = tree.nodes.find((node) => node.id === "skill");
  assert.deepEqual(skill.cardIds, ["c1", "c2"]);
  assert.equal(tree.nodes.some((node) => node.id === "all"), false);
});

test("targets are summed per node and modules keep their order", () => {
  const cards = [card("a", "国考::图形推理", ["图形推理", "数量"], { targetSeconds: 20 }), card("b", "国考::图形推理", ["图形推理", "数量"], { targetSeconds: 30 })];
  const lists = [{ id: "n", name: "图推·面与数量(2)", cardIds: ["a", "b"] }];
  const tree = buildSkillTree(cards, lists);
  const node = tree.nodes.find((item) => item.id === "n");
  assert.equal(node.targetSeconds, 50);
  assert.equal(node.module, "图形推理");
  assert.deepEqual(tree.modules.map((m) => m.name), ["图形推理"]);
});

test("every card ends up in exactly one node", () => {
  const cards = [card("a", "国考::速算"), card("b", "国考::速算"), card("c", "国考::速算")];
  const tree = buildSkillTree(cards, [{ id: "n", name: "速算·识别(1)", cardIds: ["a"] }]);
  assert.equal(tree.byCard.size, 3);
  assert.equal(new Set(tree.byCard.values()).size, 2);
});
