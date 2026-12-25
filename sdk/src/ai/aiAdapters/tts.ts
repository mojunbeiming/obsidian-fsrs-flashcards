/**
 * DeepSeek's text-to-speech endpoint: one request body, one audio body back.
 *
 * The provider table owns the host and the path; this file only resolves them
 * against a base address, exactly like the chat adapter does with
 * `/chat/completions`. That keeps the no-network guard's answer ("the only
 * remote names live in aiProviders.ts") true for speech as well.
 *
 * Pure: no socket, no clock.
 */
import type { AiAdapterAuth } from "./openai";
import { openAiHeaders } from "./openai";
import type { AiHttpRequest } from "../aiTransport";

export type TtsVoiceId = "stella" | "tide";
export type TtsFormat = "wav" | "pcm";

/** Same `/v1` rule as chat: a base ending in it is used as-is. */
export function ttsUrl(baseUrl: string, path: string): string {
  const base = (baseUrl ?? "").trim().replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  if (!base) return "";
  return /\/v1$/.test(base) ? `${base}${suffix}` : `${base}/v1${suffix}`;
}

export interface TtsRequestInput {
  text: string;
  voiceId?: TtsVoiceId;
  format?: TtsFormat;
  /** Strip Markdown before speaking; the API defaults to true. */
  filterMarkdown?: boolean;
}

/** Build one TTS request; the caller decides how to fetch its binary body. */
export function buildTtsRequest(
  baseUrl: string,
  path: string,
  auth: AiAdapterAuth,
  input: TtsRequestInput,
): AiHttpRequest {
  const body: Record<string, unknown> = {
    text: input.text,
    voice_id: input.voiceId ?? "stella",
    format: input.format ?? "wav",
  };
  if (input.filterMarkdown !== undefined) body.filter_markdown = input.filterMarkdown;
  return {
    url: ttsUrl(baseUrl, path),
    method: "POST",
    headers: { ...openAiHeaders(auth), accept: "audio/wav, audio/pcm, application/octet-stream" },
    body: JSON.stringify(body),
    binary: true,
  };
}
