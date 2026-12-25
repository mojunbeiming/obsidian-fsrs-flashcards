/**
 * The phone's half of the run log.
 *
 * The desktop ring buffer answers /api/logs; this feeds it from the client so a
 * "页面打不开" report has something to read. Entries are batched (a render storm
 * is not twenty requests) and a failed flush is dropped, never retried: the log
 * must not become its own source of noise.
 */

import { api } from "../api";

export type LogLevel = "debug" | "info" | "warn" | "error";

interface PendingEntry {
  level: LogLevel;
  source: string;
  message: string;
  meta?: string;
}

const MAX_PENDING = 20;
const FLUSH_MS = 2000;

let pending: PendingEntry[] = [];
let timer: number | null = null;
let sending = false;

function schedule(): void {
  if (timer !== null) return;
  timer = window.setTimeout(() => {
    timer = null;
    void flushLogs();
  }, FLUSH_MS);
}

/** Record one event; safe to call before the server has answered. */
export function logEvent(level: LogLevel, source: string, message: string, meta?: unknown): void {
  let text: string | undefined;
  if (meta !== undefined) {
    try {
      text = JSON.stringify(meta).slice(0, 2000);
    } catch {
      text = undefined;
    }
  }
  pending.push({ level, source: source.slice(0, 40), message: message.slice(0, 500), meta: text });
  if (pending.length >= MAX_PENDING) void flushLogs();
  else schedule();
}

export async function flushLogs(): Promise<void> {
  if (sending || !pending.length) return;
  const batch = pending;
  pending = [];
  sending = true;
  try {
    await api.clientLog(batch);
  } catch {
    /* Offline or unpaired: the log is not worth a retry loop. */
  } finally {
    sending = false;
    if (pending.length) schedule();
  }
}

/** Install global hooks once, at boot. */
export function installLogHooks(): void {
  window.addEventListener("error", (event) => {
    logEvent("error", "client", event.message || "脚本错误", {
      source: event.filename,
      line: event.lineno,
      column: event.colno,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    logEvent("error", "client", "未处理的异步错误", {
      error: reason instanceof Error ? reason.message : String(reason),
    });
  });
  window.addEventListener("pagehide", () => {
    void flushLogs();
  });
}
