/**
 * Filtering and status labels for card pickers and list details.
 *
 * Pure functions: the modals only render what these return, so the filter logic
 * can be tested without Obsidian.
 */
import type { Card } from "../sdk/src/types";

export type CardStatusKey = "new" | "learning" | "review" | "relearning" | "suspended" | "orphaned";

export interface CardStatusInfo {
  key: CardStatusKey;
  label: string;
  tone: "new" | "learning" | "review" | "suspended" | "orphaned";
  due: string;
}

const TONE: Record<CardStatusKey, CardStatusInfo["tone"]> = {
  new: "new",
  learning: "learning",
  relearning: "learning",
  review: "review",
  suspended: "suspended",
  orphaned: "orphaned",
};

export const STATUS_LABEL: Record<CardStatusKey, string> = {
  new: "新卡",
  learning: "学习中",
  review: "复习",
  relearning: "重学",
  suspended: "暂停",
  orphaned: "失效",
};

export const STATUS_KEYS: CardStatusKey[] = ["new", "learning", "review", "relearning", "suspended", "orphaned"];

function dayOf(value: string | null | undefined, day: string): string {
  if (!value) return day;
  const head = value.slice(0, 10);
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(head)) return head;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return day;
  const date = new Date(parsed);
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}

/** Days from today to the card's due day; negative means overdue. */
export function daysUntil(card: Card, day: string): number {
  const due = dayOf(card.due, day);
  const from = Date.parse(day + "T00:00:00Z");
  const to = Date.parse(due + "T00:00:00Z");
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86400000);
}

export function dueLabel(card: Card, day: string): string {
  if (card.state === "new" || !card.due) return "未开始";
  const diff = daysUntil(card, day);
  if (diff < 0) return "逾期 " + -diff + " 天";
  if (diff === 0) return "今天到期";
  if (diff === 1) return "明天到期";
  return diff + " 天后";
}

export function cardStatus(card: Card, day: string): CardStatusInfo {
  const key: CardStatusKey = card.orphaned
    ? "orphaned"
    : card.suspended
      ? "suspended"
      : card.state;
  return {
    key,
    label: STATUS_LABEL[key],
    tone: TONE[key],
    due: key === "suspended" || key === "orphaned" ? "—" : dueLabel(card, day),
  };
}

export interface CardFilter {
  deck?: string;
  tag?: string;
  status?: CardStatusKey | "all";
  query?: string;
  exclude?: ReadonlySet<string>;
}

function matchesQuery(card: Card, query: string): boolean {
  const haystack = [
    card.preview ?? "",
    card.content?.promptInline ?? "",
    card.content?.answer ?? "",
    card.deck,
    card.id,
    ...(card.tags ?? []),
  ].join(" ").toLowerCase();
  return haystack.includes(query);
}

export function filterCards(cards: readonly Card[], filter: CardFilter, day: string): Card[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  return cards.filter((card) => {
    if (filter.exclude?.has(card.id)) return false;
    if (filter.deck && card.deck !== filter.deck) return false;
    if (filter.tag && !(card.tags ?? []).includes(filter.tag)) return false;
    if (filter.status && filter.status !== "all" && cardStatus(card, day).key !== filter.status) return false;
    if (query && !matchesQuery(card, query)) return false;
    return true;
  });
}

export function statusCounts(cards: readonly Card[], day: string): Record<CardStatusKey, number> {
  const counts: Record<CardStatusKey, number> = {
    new: 0, learning: 0, review: 0, relearning: 0, suspended: 0, orphaned: 0,
  };
  for (const card of cards) counts[cardStatus(card, day).key] += 1;
  return counts;
}

export function deckOptions(cards: readonly Card[]): string[] {
  return [...new Set(cards.map((card) => card.deck).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function tagOptions(cards: readonly Card[]): string[] {
  const tags = new Set<string>();
  for (const card of cards) for (const tag of card.tags ?? []) tags.add(tag);
  return [...tags].sort((a, b) => a.localeCompare(b));
}

export type CardSort = "list" | "due" | "deck" | "title";

export function sortCards(cards: readonly Card[], sort: CardSort, day: string): Card[] {
  const copy = [...cards];
  if (sort === "due") {
    copy.sort((a, b) => (a.state === "new" ? 1 : 0) - (b.state === "new" ? 1 : 0) || daysUntil(a, day) - daysUntil(b, day));
  } else if (sort === "deck") {
    copy.sort((a, b) => a.deck.localeCompare(b.deck) || (a.preview ?? "").localeCompare(b.preview ?? ""));
  } else if (sort === "title") {
    copy.sort((a, b) => (a.preview ?? "").localeCompare(b.preview ?? ""));
  }
  return copy;
}
