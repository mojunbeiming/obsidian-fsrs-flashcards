/**
 * The bridge from this plugin's AI panes to the AI Host.
 *
 * The domain keeps its prompts, parsers, preview and apply; the host owns the
 * socket, the provider settings and the credential. Everything here is a thin
 * conversion: the host's sibling API takes `AiChatMessage`, this plugin's panes
 * speak the older `AiRequest`/`AiReply` pair, and the mapping is deliberately
 * type-only on the SDK side so no provider table (and no remote hostname) ends
 * up in this plugin's bundle.
 */

import { App, Notice } from "obsidian";
import { API_VERSION, PLUGIN_IDS, getApi, type VersionedApi } from "../sdk/src/api";
import type { AiReply } from "../sdk/src/ai";
import type { AiChatMessage, AiImageData } from "../sdk/src/ai/aiChat";
import type { AiSkillDefinition } from "../sdk/src/ai/aiSkill";

/** The one host method this bridge needs. */
export interface HostChatApi extends VersionedApi {
  chat(request: {
    messages: AiChatMessage[];
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    /** When set, the host appends its request/stream/usage steps to this run. */
    runId?: string;
  }): Promise<{ ok: true; text: string; reasoning?: string } | { ok: false; error: string }>;
  openChat?(): void;
  hasProvider?(): boolean;
}

/** The host methods this plugin registers a skill with. */
export interface HostSkillApi extends HostChatApi {
  registerSkill?(skill: AiSkillDefinition): { ok: boolean; reason?: string; message?: string };
  unregisterSkill?(id: string): void;
}

/**
 * The older request shape this plugin's panes build.
 *
 * `images` is AiImageData (no content-part discriminant, mediaType a plain
 * string) because that is what the domain code carries; the bridge adds the
 * discriminant when it converts to the host's message model.
 */
export interface BridgeRequestMessage {
  role: "system" | "user" | "assistant";
  text: string;
  images?: AiImageData[];
}

export interface BridgeRequest {
  messages: BridgeRequestMessage[];
  maxTokens?: number;
  /** The host run this model turn belongs to. */
  runId?: string;
}

export interface HostGate {
  ok: boolean;
  label: string;
  message: string;
}

/** Whether the host is installed, enabled and publishing the chat API. */
export function hostGate(app: App): HostGate {
  const api = getApi<HostChatApi>(app, PLUGIN_IDS.ai, API_VERSION);
  if (api && typeof api.chat === "function") {
    return { ok: true, label: "AI Host", message: "由 AI Host 提供模型与密钥。" };
  }
  return {
    ok: false,
    label: "AI Host 未就绪",
    message:
      "需要安装并启用「AI Host」（ID：sfc-ai），并在它的设置里配置服务商与 API Key。本插件不再单独保存密钥。",
  };
}

/** Open the host's chat pane, or explain what is missing. */
export function openHostEntry(app: App): void {
  const api = getApi<HostChatApi>(app, PLUGIN_IDS.ai, API_VERSION);
  if (api?.openChat) api.openChat();
  else new Notice(hostGate(app).message, 10000);
}

/**
 * The `AiBackend` shape this plugin's panes already call.
 *
 * A missing host throws a sentence naming the install step, not a stack trace:
 * every call site surfaces `error.message` in its own error box.
 */
/** The backend shape the domain panes call; `complete` speaks BridgeRequest. */
export interface BridgeBackend {
  kind: "openai";
  describe(): string;
  complete(request: BridgeRequest): Promise<AiReply>;
}

export function aiBackendFor(app: App): BridgeBackend {
  return {
    kind: "openai",
    describe: () => hostGate(app).label,
    async complete(request: BridgeRequest): Promise<AiReply> {
      const api = getApi<HostChatApi>(app, PLUGIN_IDS.ai, API_VERSION);
      if (!api || typeof api.chat !== "function") throw new Error(hostGate(app).message);
      const result = await api.chat({
        messages: toChatMessages(request),
        ...(request.maxTokens ? { maxTokens: request.maxTokens } : {}),
        ...(request.runId ? { runId: request.runId } : {}),
      });
      if (!result.ok) throw new Error(result.error);
      return {
        text: result.text,
        model: hostGate(app).label,
        ...(result.reasoning ? { reasoning: result.reasoning } : {}),
      };
    },
  };
}

/** Images become content parts; text-only turns stay strings. */
export function toChatMessages(request: BridgeRequest): AiChatMessage[] {
  return request.messages.map((message) => {
    if (!message.images?.length) return { role: message.role, content: message.text };
    const parts = [
      ...(message.text.trim() ? [{ type: "text" as const, text: message.text }] : []),
      ...message.images.map((image) => ({
        type: "image" as const,
        mediaType: image.mediaType,
        base64: image.base64,
        ...(image.name ? { name: image.name } : {}),
      })),
    ];
    return { role: message.role, content: parts };
  });
}