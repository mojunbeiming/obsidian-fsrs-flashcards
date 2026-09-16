/**
 * The domain side of the run log.
 *
 * The host owns the store, but the domain owns its own steps: context, prompt,
 * parse, validate, write. This helper starts a host run, mirrors every
 * `createRunTrace` step into it, and finishes it with the snapshot's status.
 * Without a host it returns a plain in-memory trace, so the pane works exactly
 * as before.
 */

import { App } from "obsidian";
import { API_VERSION, PLUGIN_IDS, getApi, type VersionedApi } from "../sdk/src/api";
import { createRunTrace, type AiRunTrace } from "../sdk/src/aiTrace";
import type { AiRunKind, AiRunStepInput } from "../sdk/src/ai/aiRunLog";

/** The host's trace API, as much of it as this helper uses. */
interface HostRunApi extends VersionedApi {
  traceVersion?: number;
  beginRun?(input: {
    pluginId: string;
    kind: AiRunKind;
    title: string;
    skillId?: string;
    conversationId?: string;
    providerId?: string;
    model?: string;
    parentRunId?: string;
  }): string;
  trace?(runId: string, step: AiRunStepInput): void;
  finishRun?(runId: string, payload: {
    status: "ok" | "failed" | "cancelled";
    summary?: string;
    error?: { message: string; technical?: string; retryable?: boolean } | null;
  }): void;
}

export interface DomainRun {
  /** The in-pane trace the existing panels already render. */
  trace: AiRunTrace;
  /** The host run id, or null when the host is absent. */
  runId: string | null;
  finish(status: "ok" | "failed" | "cancelled", summary?: string): void;
  fail(message: string, technical?: string): void;
}

export function createDomainRun(
  app: App,
  input: { kind: AiRunKind; title: string; skillId?: string; conversationId?: string; providerId?: string; model?: string },
): DomainRun {
  const api = getApi<HostRunApi>(app, PLUGIN_IDS.ai, API_VERSION);
  const canTrace = api?.traceVersion !== undefined && typeof api.beginRun === "function";
  const runId = canTrace ? api.beginRun!({ pluginId: PLUGIN_IDS.flashcards, ...input }) : null;
  const trace = createRunTrace({
    onStep: (step) => {
      if (!runId || typeof api?.trace !== "function") return;
      api.trace(runId, {
        kind: step.kind,
        title: step.title,
        ...(step.detail !== undefined ? { detail: step.detail } : {}),
        ...(step.meta ? { meta: step.meta } : {}),
      });
    },
    onFinish: (snapshot) => {
      if (!runId || typeof api?.finishRun !== "function") return;
      const lastError = [...snapshot.steps].reverse().find((step) => step.kind === "error");
      const failed = snapshot.status === "failed";
      const status = snapshot.status === "running" ? "ok" : snapshot.status;
      api.finishRun(runId, {
        status,
        ...(snapshot.summary ? { summary: snapshot.summary } : {}),
        ...(failed ? { error: { message: lastError?.title ?? "运行失败", ...(lastError?.detail ? { technical: lastError.detail } : {}) } } : {}),
      });
    },
  });
  return {
    trace,
    runId,
    finish: (status, summary) => trace.finish(status, summary),
    fail: (message, technical) => {
      if (technical) trace.push("error", message, { detail: technical });
      else trace.push("error", message);
      trace.finish("failed", message);
    },
  };
}