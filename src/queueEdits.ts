/**
 * Today's queue edits: how the automatic queue and the user's same-day changes
 * are merged. Pure and split out because "why is this card not in my queue"
 * must have one answer, not one per renderer.
 */
import type { Card, QueueEdits } from "../sdk/src/types";

export function emptyEdits(day: string): QueueEdits {
  return { day, added: [], removed: [] };
}

export function normalizeEdits(edits: QueueEdits | null | undefined, day: string): QueueEdits {
  if (!edits || edits.day !== day) return emptyEdits(day);
  return {
    day,
    added: unique(edits.added ?? []),
    removed: unique(edits.removed ?? []),
    ...(Array.isArray(edits.order) ? { order: unique(edits.order) } : {}),
  };
}

export function addToToday(edits: QueueEdits, id: string): QueueEdits {
  if (!id) return edits;
  return {
    ...edits,
    added: unique([...edits.added, id]),
    removed: edits.removed.filter((entry) => entry !== id),
  };
}

export function removeFromToday(edits: QueueEdits, id: string): QueueEdits {
  if (!id) return edits;
  return {
    ...edits,
    removed: unique([...edits.removed, id]),
    added: edits.added.filter((entry) => entry !== id),
    ...(edits.order ? { order: edits.order.filter((entry) => entry !== id) } : {}),
  };
}

export function setTodayOrder(edits: QueueEdits, ids: string[]): QueueEdits {
  return { ...edits, order: unique(ids) };
}

export function resetToday(edits: QueueEdits): QueueEdits {
  return emptyEdits(edits.day);
}

/** Merge an automatic queue with the day's edits; see the rules in the plan. */
export function applyQueueEdits(base: string[], edits: QueueEdits, cards: Card[], day: string): string[] {
  const usable = new Set(
    cards
      .filter((card) => !card.suspended && !card.orphaned && card.buriedDay !== day)
      .map((card) => card.id),
  );
  const removed = new Set(edits.removed);
  const baseKept = base.filter((id) => usable.has(id) && !removed.has(id));
  const added = edits.added.filter((id) => usable.has(id) && !removed.has(id));
  const ordered = edits.order?.filter((id) => usable.has(id) && !removed.has(id)) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  if (ordered.length) {
    for (const id of ordered) push(id);
    for (const id of baseKept) push(id);
    for (const id of added) push(id);
    return out;
  }
  for (const id of baseKept) push(id);
  for (const id of added) push(id);
  return out;
}

function unique(ids: string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
}