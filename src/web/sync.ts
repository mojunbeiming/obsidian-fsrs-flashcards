/**
 * The sync contract: what an offline phone sends back, and what the desktop
 * does with it.
 *
 * The rules live here (pure, testable) and the writing lives in service.ts.
 * Three of these rules are the reason the file exists at all:
 *
 * 1. **Order is time.** Two answers to the same card, replayed out of order,
 *    produce a different interval than the session the person actually had.
 *    Events are sorted by their own timestamp before anything is written.
 * 2. **A sync is not an authority.** If the desktop already answered a card
 *    later than the phone's event, the event is *stale*: keeping it would
 *    overwrite a newer memory state with an older one.
 * 3. **A retry is not a second answer.** Ids are remembered in a ledger and
 *    the review log itself is checked for the same card/instant/rating, so a
 *    dropped response can be retried without doubling the history.
 */

export type SyncSkipReason = "duplicate" | "stale" | "missing" | "suspended" | "bad";

export interface SyncSkipped {
  eventId: string;
  reason: SyncSkipReason;
}

export interface SyncReviewEvent {
  eventId: string;
  cardId: string;
  rating: 1 | 2 | 3 | 4;
  durationMs: number;
  judgedBy: "auto" | "self";
  response?: string;
  override: boolean;
  /** The instant the person answered, as the phone recorded it. */
  reviewedAt: number;
}

export interface SyncTaskEvent {
  eventId: string;
  taskId: string;
  targetDone: boolean;
  /** The instant the person ticked it. */
  at: number;
}

export interface WebSyncResult {
  applied: number;
  skipped: SyncSkipped[];
  serverTime: number;
}

export const MAX_SYNC_EVENTS = 200;
/** An offline session older than this is refused rather than back-dated. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** A phone with a slightly fast clock is tolerated; a future timestamp is not. */
export const MAX_FUTURE_MS = 5 * 60_000;

export function asSyncTime(value: unknown, now: number): number | null {
  let instant: number;
  if (typeof value === "number") {
    instant = value;
  } else if (typeof value === "string") {
    instant = Date.parse(value);
  } else {
    return null;
  }
  if (!Number.isFinite(instant)) return null;
  if (instant > now + MAX_FUTURE_MS) return null;
  if (instant < now - MAX_AGE_MS) return null;
  return Math.round(instant);
}

export function asSyncRating(value: unknown): 1 | 2 | 3 | 4 | null {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : null;
}

export function asSyncBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Sort a batch by time, keeping the request order for equal instants. */
export function sortByTime<T extends { time: number }>(events: readonly T[]): T[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.time - b.event.time) || (a.index - b.index))
    .map((entry) => entry.event);
}

const EVENT_ID = /^[A-Za-z0-9:_-]{1,120}$/;

export interface ParsedReviews {
  events: SyncReviewEvent[];
  invalid: SyncSkipped[];
}

/** Validate a raw review batch, dropping bad rows instead of failing the batch. */
export function parseReviewEvents(raw: unknown, now: number): ParsedReviews {
  const list = Array.isArray(raw) ? raw : [];
  const events: SyncReviewEvent[] = [];
  const invalid: SyncSkipped[] = [];
  for (const item of list) {
    const record = (item && typeof item === "object") ? item as Record<string, unknown> : {};
    const eventId = typeof record.eventId === "string" && EVENT_ID.test(record.eventId) ? record.eventId : "";
    const cardId = typeof record.cardId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(record.cardId) ? record.cardId : "";
    const rating = asSyncRating(record.rating);
    const reviewedAt = asSyncTime(record.reviewedAt, now);
    const duration = typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
      ? Math.max(0, Math.min(600_000, Math.round(record.durationMs)))
      : null;
    const judgedBy = record.judgedBy === "self" ? "self" : "auto";
    const override = record.override === true;
    if (!eventId || !cardId || rating === null || reviewedAt === null || duration === null) {
      invalid.push({ eventId: eventId || "?", reason: "bad" });
      continue;
    }
    events.push({
      eventId,
      cardId,
      rating,
      durationMs: duration,
      judgedBy,
      ...(typeof record.response === "string" ? { response: record.response.slice(0, 2000) } : {}),
      override,
      reviewedAt,
    });
  }
  return { events, invalid };
}

export interface ParsedTasks {
  events: SyncTaskEvent[];
  invalid: SyncSkipped[];
}

export function parseTaskEvents(raw: unknown, now: number): ParsedTasks {
  const list = Array.isArray(raw) ? raw : [];
  const events: SyncTaskEvent[] = [];
  const invalid: SyncSkipped[] = [];
  for (const item of list) {
    const record = (item && typeof item === "object") ? item as Record<string, unknown> : {};
    const eventId = typeof record.eventId === "string" && EVENT_ID.test(record.eventId) ? record.eventId : "";
    const taskId = typeof record.taskId === "string" && record.taskId.length > 0 && record.taskId.length <= 400
      ? record.taskId
      : "";
    const targetDone = asSyncBool(record.targetDone);
    const at = asSyncTime(record.at, now);
    if (!eventId || !taskId || targetDone === null || at === null) {
      invalid.push({ eventId: eventId || "?", reason: "bad" });
      continue;
    }
    events.push({ eventId, taskId, targetDone, at });
  }
  return { events, invalid };
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

export interface LedgerRecord {
  at: number;
  kind: "review" | "task";
  result: "applied" | SyncSkipReason;
  ref?: string;
}

export interface LedgerFile {
  version: 1;
  events: Record<string, LedgerRecord>;
}

export const EMPTY_LEDGER: LedgerFile = { version: 1, events: {} };
export const LEDGER_MAX_ENTRIES = 5000;

/** A defensive read: a hand-edited or truncated file must not lose the queue. */
export function parseLedger(raw: unknown): LedgerFile {
  if (!raw || typeof raw !== "object") return { version: 1, events: {} };
  const record = raw as { version?: unknown; events?: unknown };
  const source = (record.events && typeof record.events === "object") ? record.events as Record<string, unknown> : {};
  const events: Record<string, LedgerRecord> = {};
  for (const [id, value] of Object.entries(source)) {
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(id)) continue;
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const at = typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : null;
    const kind = entry.kind === "task" ? "task" : "review";
    const result = typeof entry.result === "string" ? entry.result : "applied";
    if (at === null) continue;
    events[id] = {
      at,
      kind,
      result: result as LedgerRecord["result"],
      ...(typeof entry.ref === "string" ? { ref: entry.ref } : {}),
    };
  }
  return { version: 1, events };
}

export function ledgerHas(file: LedgerFile, eventId: string): boolean {
  return Object.prototype.hasOwnProperty.call(file.events, eventId);
}

/** Record an outcome and keep the ledger bounded by age and size. */
export function ledgerSet(
  file: LedgerFile,
  eventId: string,
  record: LedgerRecord,
  now: number,
): LedgerFile {
  const events: Record<string, LedgerRecord> = { ...file.events, [eventId]: record };
  const entries = Object.entries(events);
  const fresh = entries.filter(([, entry]) => now - entry.at <= MAX_AGE_MS);
  if (fresh.length > LEDGER_MAX_ENTRIES) {
    fresh.sort((a, b) => a[1].at - b[1].at);
    fresh.splice(0, fresh.length - LEDGER_MAX_ENTRIES);
  }
  return { version: 1, events: Object.fromEntries(fresh) };
}
