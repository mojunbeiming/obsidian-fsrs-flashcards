import test from "node:test";
import assert from "node:assert/strict";

import {
  createAgentApi,
  readPlanInput,
  readStageInput,
} from "../.build/agentApi.js";

function deps(overrides = {}) {
  return {
    context: () => ({
      version: 1,
      vault: "Vault",
      scope: "note",
      activeNote: "A.md",
      selection: "",
      folder: "",
      mentions: [],
      cli: "obsidian",
    }),
    stageCards: (input) => ({
      ok: input.cards.length > 0,
      accepted: input.cards.length,
      rejected: [],
      warnings: [],
      batchId: "batch-1",
    }),
    savePlan: () => ({ ok: true, errors: [] }),
    progress: () => ({ due: 3 }),
    ...overrides,
  };
}

test("createAgentApi exposes version, context, guide and progress", () => {
  const api = createAgentApi(deps());
  assert.equal(api.version, 3);
  assert.equal(api.getContext().version, 3);
  assert.equal(api.getContext().activeNote, "A.md");
  assert.match(api.getGuide().cards, /stageCards/);
  assert.deepEqual(api.getProgress(), { due: 3 });
});

test("stageCards accepts an object, a JSON string and a bare array", () => {
  const api = createAgentApi(deps());
  const object = api.stageCards({ cards: [{ kind: "recall", prompt: "q", answer: "a" }] });
  assert.equal(object.ok, true);
  assert.equal(object.accepted, 1);
  assert.equal(object.batchId, "batch-1");
  assert.equal(api.stageCards(JSON.stringify({ cards: [{ kind: "recall" }] })).accepted, 1);
  assert.equal(api.stageCards([{ kind: "recall" }]).accepted, 1);
});

test("stageCards reports invalid input instead of throwing", () => {
  const api = createAgentApi(deps());
  const invalid = api.stageCards({ nope: true });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.rejected.length, 1);
  assert.match(invalid.rejected[0].reason, /cards/);
  const throwing = createAgentApi(deps({ stageCards: () => { throw new Error("bad"); } }));
  assert.equal(throwing.stageCards({ cards: [{}] }).ok, false);
  assert.match(throwing.stageCards({ cards: [{}] }).rejected[0].reason, /bad/);
});

test("savePlan accepts {plan} or the plan itself and reports errors", () => {
  let received = null;
  const api = createAgentApi(deps({ savePlan: (plan) => { received = plan; return { ok: true, errors: [] }; } }));
  assert.equal(api.savePlan({ plan: { title: "T" } }).ok, true);
  assert.deepEqual(received, { title: "T" });
  assert.equal(api.savePlan({ title: "T" }).ok, true);
  assert.equal(api.savePlan(null).ok, false);
  assert.equal(readPlanInput({ plan: { a: 1 } }).a, 1);
  assert.equal(readStageInput({ cards: [] }).cards.length, 0);
});