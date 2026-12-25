/**
 * Installs the domain API other local agents reach through `obsidian eval`.
 *
 * This is deliberately a *tiny* surface: context, the guide, stage cards, save
 * a plan, progress. The agent does not need a private bridge or a socket; the
 * Obsidian CLI already runs JavaScript in this app, and this object is the only
 * thing it is asked to call for flashcard work.
 */

import { Notice } from "obsidian";
import type SfcFlashcards from "./main";
import { createAgentApi, type FlashcardAgentApi, type SavePlanResult, type StageCardsResult, type StageTasksInput, type StageTasksResult } from "./agentApi";
import { normalizeTaskPlan } from "./taskPlan";
import { readAgentContext } from "./agentContextObsidian";
import { buildContext, ingestCardResult } from "./flashcardAgent";

declare global {
  interface Window {
    sfcFlashcards?: FlashcardAgentApi;
  }
}

/** Build the API value for the current plugin state. */
export function buildFlashcardAgentApi(plugin: SfcFlashcards): FlashcardAgentApi {
  return createAgentApi({
    context: () => {
      const settings = plugin.store.settings;
      const context = readAgentContext(plugin.app, {
        scope: "note",
        mentions: [],
        cli: settings.obsidianCli,
      });
      return {
        ...context,
        domain: buildContext(plugin, { kind: "cards", instruction: "", sourcePaths: [] }),
      };
    },
    stageCards: (input): StageCardsResult => {
      const settings = plugin.store.settings;
      const report = ingestCardResult(
        plugin,
        { cards: input.cards },
        {
          deck: input.deck || settings.aiDeck,
          tags: input.tags ?? [],
          sourcePaths: input.sourcePaths ?? [],
          instruction: input.instruction || "Agent 制卡",
        },
      );
      if (report.staged > 0) {
        new Notice("已暂存 " + report.staged + " 张 AI 草稿。打开草稿收件箱确认后再写入。", 6000);
      }
      return {
        ok: report.staged > 0,
        accepted: report.staged,
        rejected: report.rejectedDetails,
        warnings: [],
        ...(report.batchId ? { batchId: report.batchId } : {}),
      };
    },
    savePlan: (plan): SavePlanResult => {
      const problems = plugin.plans.save(plan);
      if (!problems.length) new Notice("学习计划已保存。", 4000);
      return { ok: problems.length === 0, errors: problems };
    },
    stageTasks: (input: StageTasksInput): StageTasksResult => {
      const plan = normalizeTaskPlan(input, { maxItems: plugin.store.settings.taskPlanMaxItems });
      if (!plan.items.length) {
        return { ok: false, accepted: 0, rejected: plan.rejected.length ? plan.rejected : [{ index: 0, reason: "没有可暂存的任务。" }] };
      }
      const batch = plugin.taskDrafts.stage({ title: plan.title, instruction: input.instruction ?? "", items: plan.items });
      if (!batch) return { ok: false, accepted: 0, rejected: plan.rejected };
      new Notice("已暂存 " + plan.items.length + " 个任务草稿。打开任务草稿箱确认后再写入。", 6000);
      return { ok: plan.rejected.length === 0, accepted: plan.items.length, rejected: plan.rejected, batchId: batch.id };
    },
    progress: () => plugin.game.snapshot(),
  });
}

type ApiHost = { sfcFlashcards?: FlashcardAgentApi };

function apiHosts(plugin: SfcFlashcards): ApiHost[] {
  const hosts: ApiHost[] = [];
  if (typeof window !== "undefined") hosts.push(window as unknown as ApiHost);
  hosts.push(globalThis as unknown as ApiHost);
  // The Obsidian CLI's eval context has `app` even if it does not expose the
  // renderer's `window`. A plain property on app is the same registry pattern
  // the SDK uses; it is not app.plugins.
  hosts.push(plugin.app as unknown as ApiHost);
  return hosts;
}

/** Publish the API and return it. */
export function installPluginApi(plugin: SfcFlashcards): FlashcardAgentApi {
  const api = buildFlashcardAgentApi(plugin);
  for (const host of apiHosts(plugin)) host.sfcFlashcards = api;
  return api;
}

/** Remove only our own API, never a newer instance another reload installed. */
export function uninstallPluginApi(plugin: SfcFlashcards): void {
  for (const host of apiHosts(plugin)) {
    if (host.sfcFlashcards) delete host.sfcFlashcards;
  }
}
