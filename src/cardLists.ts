/**
 * Card lists: named sets of cards reviewed together.
 *
 * Pure: values in, values out, no Obsidian, no DOM, no clock.
 */
import type { Card, CardList } from "../sdk/src/types";
import { isDue, isEligible } from "../sdk/src/queue";
import { randomId } from "../sdk/src/ids";

export function newCardList(name: string, now: string): CardList {
  return {
    id: `cl-${randomId()}`,
    name: normalizeListName(name),
    cardIds: [],
    order: "manual",
    scope: "all",
    practice: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function normalizeListName(name: string): string {
  const clean = (name ?? "").trim().replace(/\s+/g, " ");
  return clean || "未命名卡列表";
}

export function addCards(list: CardList, ids: string[], now: string): CardList {
  const seen = new Set(list.cardIds);
  const next = [...list.cardIds];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return { ...list, cardIds: next, updatedAt: now };
}

export function removeCards(list: CardList, ids: string[], now: string): CardList {
  const drop = new Set(ids);
  return { ...list, cardIds: list.cardIds.filter((id) => !drop.has(id)), updatedAt: now };
}

export function moveCard(list: CardList, from: number, to: number, now: string): CardList {
  const ids = [...list.cardIds];
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) {
    return { ...list, updatedAt: now };
  }
  const [moved] = ids.splice(from, 1);
  if (moved === undefined) return { ...list, updatedAt: now };
  ids.splice(to, 0, moved);
  return { ...list, cardIds: ids, updatedAt: now };
}

/** Move one card to a final index; out-of-range targets clamp, missing ids are a no-op. */
export function moveCardTo(list: CardList, cardId: string, toIndex: number, now: string): CardList {
  const ids = [...list.cardIds];
  const from = ids.indexOf(cardId);
  if (from < 0) return { ...list, updatedAt: now };
  const [moved] = ids.splice(from, 1);
  if (moved === undefined) return { ...list, updatedAt: now };
  const to = Math.max(0, Math.min(ids.length, Math.trunc(toIndex)));
  ids.splice(to, 0, moved);
  return { ...list, cardIds: ids, updatedAt: now };
}

/** Manual drag implies manual order; without this a due/random list would ignore it. */
export function reorderManual(list: CardList, now: string): CardList {
  if (list.order === "manual") return { ...list, updatedAt: now };
  return { ...list, order: "manual", updatedAt: now };
}

/** Copy a list's cards and settings under a new name and id. */
export function duplicateCardList(list: CardList, name: string, now: string): CardList {
  const copy = newCardList(name, now);
  return {
    ...copy,
    cardIds: [...list.cardIds],
    order: "manual",
    scope: list.scope,
    practice: list.practice,
    pinned: false,
    updatedAt: now,
  };
}

/** Drop ids whose cards no longer exist; never touches the cards themselves. */
export function pruneList(list: CardList, knownIds: Set<string>): { list: CardList; removed: string[] } {
  const removed = list.cardIds.filter((id) => !knownIds.has(id));
  if (!removed.length) return { list, removed };
  return { list: { ...list, cardIds: list.cardIds.filter((id) => knownIds.has(id)) }, removed };
}

/**
 * The order a list plays in.
 *
 * - manual: the stored order;
 * - due: only due cards, earliest due first;
 * - random: a deterministic shuffle from the list id plus `salt`.
 * All modes first drop cards that cannot be studied (suspended, orphaned,
 * buried today). Explicit lists do not honour the daily new/review limits.
 */
export function cardListQueue(
  list: CardList,
  cards: Card[],
  options: { day: string; now: number; salt?: number },
): string[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const available = list.cardIds.filter((id) => {
    const card = byId.get(id);
    return Boolean(card && isEligible(card, options.day));
  });
  const due = available.filter((id) => {
    const card = byId.get(id);
    return card ? isDue(card, options.now) : false;
  });
  const dueSet = new Set(due);
  const rest = available.filter((id) => !dueSet.has(id));

  if (list.scope === "due") {
    return due.sort((a, b) => String(byId.get(a)?.due ?? "").localeCompare(String(byId.get(b)?.due ?? "")));
  }
  if (list.order === "due") return [...due, ...rest];
  if (list.order === "random") return seededShuffle(available, `${list.id}:${options.salt ?? 0}`);
  return available;
}

/** A tiny deterministic string hash, so a random order is stable within a play. */
export function seededShuffle(ids: string[], seed: string): string[] {
  let hash = 2166136261;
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
  const out = [...ids];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [out[index], out[swap]] = [out[swap], out[index]];
  }
  return out;
}