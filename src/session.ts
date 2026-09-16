/**
 * One review session, whatever started it: the due queue, a card list, a
 * wrong-answer drill or a single card. Pure; the view owns the DOM and the
 * store owns the schedule.
 */
import type { Card } from "../sdk/src/types";

export type SessionKind = "due" | "list" | "sprint" | "single";

export interface Session {
  kind: SessionKind;
  label: string;
  listId?: string;
  practice: boolean;
  /** Fixed play order; empty for the due queue, which stays dynamic. */
  order: string[];
  done: Set<string>;
  lastId: string | null;
  startedAt: number;
}

export function startSession(input: {
  kind: SessionKind;
  label: string;
  order?: string[];
  listId?: string;
  practice?: boolean;
  now?: number;
}): Session {
  return {
    kind: input.kind,
    label: input.label,
    ...(input.listId ? { listId: input.listId } : {}),
    practice: input.practice === true,
    order: input.order ?? [],
    done: new Set(),
    lastId: null,
    startedAt: input.now ?? Date.now(),
  };
}

/** The next card in a fixed session, or null when the session is finished. */
export function nextSessionCard(session: Session, cards: Card[], day: string): string | null {
  if (session.kind === "due") return null;
  const byId = new Map(cards.map((card) => [card.id, card]));
  for (const id of session.order) {
    if (session.done.has(id)) continue;
    const card = byId.get(id);
    if (!card) continue;
    if (card.suspended || card.orphaned) continue;
    if (card.buriedDay === day) continue;
    return id;
  }
  return null;
}

export function sessionRemaining(session: Session): number {
  const total = session.order.length || session.done.size;
  return Math.max(0, total - session.done.size);
}

export function completeSessionCard(session: Session, id: string): void {
  session.done.add(id);
  session.lastId = id;
}

export function rewindSession(session: Session, id: string): void {
  session.done.delete(id);
  if (session.lastId === id) session.lastId = null;
}

export function reshuffleSession(session: Session, cards: Card[], salt: number): void {
  if (!session.order.length) return;
  let hash = 2166136261;
  const seed = `${session.listId ?? session.label}:${salt}`;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const random = () => {
    hash += 0x6d2b79f5;
    let value = Math.imul(hash ^ (hash >>> 15), 1 | hash);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const order = session.order.filter((id) => cards.some((card) => card.id === id));
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [order[index], order[swap]] = [order[swap], order[index]];
  }
  session.order = order;
}