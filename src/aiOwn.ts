/**
 * The model calls this plugin can make with a key it owns.
 *
 * ## Why this file exists next to `aiBridge.ts`
 *
 * `aiBridge` asks the AI Host (sfc-ai) to do the work: the host owns the socket,
 * the provider table and the credential. That is the right default, and it is
 * still the fallback. What it cannot do is work on a phone whose user has never
 * opened the host's settings pane -- and "install a second plugin and paste a key
 * into it" is exactly the step people skip. So this plugin may now hold its own
 * configuration, and the choice is made per request: own key first, host second.
 *
 * ## What is deliberately shared and not re-implemented
 *
 * The request builders, the credential attachment and the transport all come
 * from the SDK: `createBackend()` speaks the same wire shapes the host does, and
 * `createAiTransport()` is the one file the no-network check lets open a socket.
 * Nothing here names a host, builds a header, or reads a key -- adding a second
 * copy of any of those is how a project ends up with two credential policies.
 *
 * ## Why the settings keys are spelled out below
 *
 * `tools/check-settings.mjs` scans this plugin's own source for every key its
 * settings interface declares, and reports any it cannot find as "offered and
 * never consumed". The SDK reads these fields through `AI_SETTING_KEYS`, which is
 * a computed traversal -- deliberately, so the list exists once -- so the keys
 * have to be named here as the consumption list. `AI_KEYS` is that list, and it
 * is used to build the record, not written for the checker's benefit.
 */

import { Platform } from "obsidian";
import {
  checkAiConfig,
  createBackend,
  type AiBackend,
  type AiConfig,
  type AiFetch,
} from "../sdk/src/ai";
import { providerById } from "../sdk/src/aiProviders";
import { createAiTransport } from "../sdk/src/ai/aiTransport";
import type { FlashcardSettings } from "./settings";

/**
 * The fields this module consumes, in the SDK's own names.
 *
 * Typed as `string` keys rather than read from `AI_SETTING_KEYS` at runtime: a
 * field that arrives from a hand-edited `data.json` under a name the SDK dropped
 * would otherwise be silently ignored, which is the failure this list is
 * supposed to make visible.
 */
const AI_KEYS = [
  "aiProvider",
  "aiStoredFor",
  "aiBaseUrl",
  "aiProtocol",
  "aiModel",
  "aiApiKey",
  "aiAuthHeader",
  "aiAuthPrefix",
  "aiTimeoutMs",
  "aiMaxImages",
] as const;

/** The AI-owned slice of the settings, in the record shape `checkAiConfig` reads. */
export function aiSettingsRecord(settings: FlashcardSettings): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const key of AI_KEYS) record[key] = (settings as unknown as Record<string, unknown>)[key];
  return record;
}

/** A resolved configuration, or the sentences explaining what is missing. */
export type OwnAi =
  | { ok: true; backend: AiBackend; config: AiConfig; label: string }
  | { ok: false; problems: string[] };

/**
 * The transport, built once.
 *
 * One instance per plugin, not per request: it owns the abort budgets and, on
 * mobile, the XHR carrier, and rebuilding it would discard both. `mobile` comes
 * from the platform because Obsidian on a phone has no `node:http` at all.
 */
let transport: ReturnType<typeof createAiTransport> | null = null;

function transportFetch(): AiFetch {
  if (!transport) transport = createAiTransport({ mobile: Platform.isMobile });
  const active = transport;
  return async (url, init, config) => {
    // The transport owns the socket, not the credential: the SDK's request
    // builders deliberately send only content headers and leave the key to this
    // wrapper. Without this line every request went out unauthenticated and the
    // provider answered 401 even for a valid key.
    const headers: Record<string, string> = { ...init.headers };
    const header = config.authHeader.trim();
    if (header && config.apiKey) {
      headers[header] = config.authPrefix + config.apiKey;
    }
    const response = await active.send(
      { url, method: init.method, headers, body: init.body },
      { timeoutMs: config.timeoutMs },
    );
    return { status: response.status, text: response.text };
  };
}

/**
 * The backend this plugin's own settings describe.
 *
 * `checkAiConfig` is the SDK's own "can a request be attempted" verdict, and its
 * messages are the ones the settings pane already shows, so a half-filled form
 * produces the same sentence in both places instead of two dialects of "no key".
 */
export function ownAiBackend(settings: FlashcardSettings): OwnAi {
  const verdict = checkAiConfig(aiSettingsRecord(settings));
  if (!verdict.ok) return { ok: false, problems: verdict.problems };
  const preset = providerById(verdict.config.provider);
  return {
    ok: true,
    backend: createBackend(verdict.config, transportFetch()),
    config: verdict.config,
    label: (preset?.label ?? verdict.config.provider) + " · " + verdict.config.model,
  };
}
