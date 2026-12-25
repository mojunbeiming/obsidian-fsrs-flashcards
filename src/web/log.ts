/**
 * The LAN server's ring log.
 *
 * A phone page that goes blank is the hardest bug this feature can produce:
 * there is no console in the user's hand, and the desktop's developer tools are
 * not where the failure happened. So the server keeps the last few hundred
 * lines in memory -- never on disk, because a log inside the vault would sync
 * and grow -- and the client posts its own errors into the same ring.
 *
 * Pure on purpose: the ring, the filtering and the text export are all testable
 * without a socket or a vault.
 */

import type { WebLogEntry, WebLogInput, WebLogQuery } from "./protocol";

export const LOG_CAPACITY = 500;
export const MAX_MESSAGE = 500;
export const MAX_META = 2000;

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogList {
  entries: WebLogEntry[];
  nextSince: number;
  total: number;
}

function clean(text: string, limit: number): string {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit) + "…" : flat;
}

function levelOf(value: unknown, fallback: "debug" | "info" | "warn" | "error"): "debug" | "info" | "warn" | "error" {
  return value === "debug" || value === "info" || value === "warn" || value === "error" ? value : fallback;
}

export class RingLog {
  private entries: WebLogEntry[] = [];
  private nextId = 1;

  constructor(private readonly capacity = LOG_CAPACITY) {}

  get size(): number {
    return this.entries.length;
  }

  push(input: WebLogInput, at = Date.now()): WebLogEntry {
    const level = levelOf(input.level, "info");
    const entry: WebLogEntry = {
      id: this.nextId,
      at,
      level,
      source: clean(input.source || "server", 40),
      message: clean(input.message || "", MAX_MESSAGE),
    };
    const meta = input.meta ? clean(input.meta, MAX_META) : "";
    if (meta) entry.meta = meta;
    this.nextId += 1;
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
    return entry;
  }

  debug(source: string, message: string, meta?: string): void {
    this.push({ level: "debug", source, message, meta });
  }

  info(source: string, message: string, meta?: string): void {
    this.push({ level: "info", source, message, meta });
  }

  warn(source: string, message: string, meta?: string): void {
    this.push({ level: "warn", source, message, meta });
  }

  error(source: string, message: string, meta?: string): void {
    this.push({ level: "error", source, message, meta });
  }

  list(query: WebLogQuery): LogList {
    const floor = LEVELS[query.level] ?? 0;
    const source = query.source.trim();
    const picked: WebLogEntry[] = [];
    for (let index = this.entries.length - 1; index >= 0 && picked.length < query.limit; index -= 1) {
      const entry = this.entries[index];
      if (entry.id <= query.since) continue;
      if (floor && LEVELS[entry.level] < floor) continue;
      if (source && entry.source !== source) continue;
      picked.push(entry);
    }
    picked.reverse();
    const nextSince = picked.length ? picked[picked.length - 1].id : query.since;
    return { entries: picked, nextSince, total: this.entries.length };
  }

  /** Sources currently present, for the filter chips. */
  sources(): string[] {
    const seen = new Set<string>();
    for (const entry of this.entries) seen.add(entry.source);
    return [...seen].sort();
  }

  exportText(now = Date.now()): string {
    const head = [
      "# sfc-flashcards 局域网日志",
      "# 导出时间 " + new Date(now).toISOString(),
      "# " + this.entries.length + " 条",
      "",
    ];
    const body = this.entries.map((entry) => {
      const stamp = new Date(entry.at).toISOString();
      const meta = entry.meta ? " | " + entry.meta : "";
      return stamp + " " + entry.level.toUpperCase().padEnd(5) + " [" + entry.source + "] " + entry.message + meta;
    });
    return head.concat(body).join("\n");
  }

  /** Drop everything. The ring is a debugging aid, not the review history. */
  clear(): void {
    this.entries = [];
  }
}

/** Build the query a browser route carries, with the clamping in one place. */
export function asLogQuery(params: {
  since?: string | null;
  level?: string | null;
  source?: string | null;
  limit?: string | null;
}): WebLogQuery {
  const since = Number(params.since ?? "0");
  const limit = Number(params.limit ?? "200");
  const level = (params.level ?? "").trim();
  return {
    since: Number.isFinite(since) && since > 0 ? Math.floor(since) : 0,
    // An unknown level means "everything", which is what an empty level means.
    level: LEVELS[level] ? level : "",
    source: (params.source ?? "").trim().slice(0, 40),
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 200,
  };
}
