/**
 * The cognitive domain: what one knowledge node looks like right now.
 *
 * Every number here is read from FSRS -- median stability, mean availability
 * (the probability you would recall a card today), and how many cards are due.
 * Nothing is invented for effect: the fog on the map thins because the memories
 * actually stabilised, which is the whole point of showing it.
 */
import { dayOfInstant } from "./clock";
import { dueInstant, retrievability } from "./fsrs";

export interface NodeCard {
  id: string;
  deck: string;
  stability: number;
  intervalDays: number;
  due: string;
  reps: number;
  lapses: number;
  state: string;
  lastReview: string | null;
}

export interface NodeReview {
  cardId: string;
  stability: number;
  undone?: boolean;
  practice?: boolean;
}

export type NodeStatus = "fog" | "exploring" | "solid" | "autonomous";

export interface DomainNode {
  /** Stable node id (the domain node's own id). */
  deck: string;
  /** Display name, when the caller has one. */
  name?: string;
  total: number;
  /** Cards that have been studied at least once (the ones the numbers describe). */
  sample: number;
  /** Median stability in days. 0 when nothing has been studied. */
  stability: number;
  /** Mean probability of recall today, 0..1. */
  availability: number;
  dueCount: number;
  status: NodeStatus;
  /** 0..1 overlay opacity: 1 is fully fogged, 0 is clear. */
  fog: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function statusOf(stability: number, availability: number, dueCount: number, sample: number): NodeStatus {
  if (sample === 0 || stability < 1) return "fog";
  if (stability >= 30 && dueCount === 0) return "autonomous";
  if (stability >= 7 && availability >= 0.8) return "solid";
  return "exploring";
}

export function fogOf(stability: number): number {
  return Math.max(0.06, Math.min(0.9, 1 - stability / 21));
}

export function nodeState(
  cards: readonly NodeCard[],
  deck: string,
  now: number,
  day: string,
): DomainNode {
  return nodeStateForDecks(cards, [deck], deck, now, day);
}

/** The same reading for a node that owns several deck prefixes. */
export function nodeStateForDecks(
  cards: readonly NodeCard[],
  decks: readonly string[],
  label: string,
  now: number,
  day: string,
): DomainNode {
  const prefixes = decks.map((deck) => deck.trim()).filter(Boolean);
  const mine = cards.filter((card) =>
    prefixes.some((prefix) => card.deck === prefix || card.deck.startsWith(prefix + "::")));
  const studied = mine.filter((card) => card.reps > 0 && card.stability > 0);
  let dueCount = 0;
  for (const card of mine) {
    // A card is due when its due day is at or before the day the caller is
    // looking at. FSRS stores a civil day for intervals of a day or more and an
    // ISO instant for shorter ones; slicing the instant takes its UTC date,
    // which is the wrong day around midnight. Convert the instant to local time
    // first, and compare civil days.
    if (!card.due) continue;
    const instant = dueInstant(card.due);
    const dueDay = instant === null ? card.due.slice(0, 10) : dayOfInstant(instant);
    if (dueDay <= day) dueCount += 1;
  }
  const stability = median(studied.map((card) => card.stability));
  let availability = 0;
  if (studied.length) {
    let sum = 0;
    for (const card of studied) {
      const last = card.lastReview ? Date.parse(card.lastReview) : now;
      const elapsed = Math.max(0, (now - (Number.isFinite(last) ? last : now)) / DAY_MS);
      sum += retrievability(elapsed, card.stability);
    }
    availability = sum / studied.length;
  }
  const status = statusOf(stability, availability, dueCount, studied.length);
  return {
    deck: label,
    total: mine.length,
    sample: studied.length,
    stability,
    availability,
    dueCount,
    status,
    fog: fogOf(stability),
  };
}

export interface RankInfo {
  index: number;
  title: string;
  /** Consolidation needed to reach this rank. */
  at: number;
  /** Consolidation needed for the next rank; null at the top. */
  next: number | null;
  /** Progress inside the current rank, 0..1. */
  progress: number;
}

export const RANKS: readonly { at: number; title: string }[] = [
  { at: 0, title: "见习" },
  { at: 10, title: "青铜" },
  { at: 30, title: "白银" },
  { at: 70, title: "黄金" },
  { at: 140, title: "铂金" },
  { at: 240, title: "钻石" },
  { at: 400, title: "王者" },
];

/** Rank from the amount of stability the user has actually consolidated. */
export function rankForConsolidation(total: number): RankInfo {
  const value = Math.max(0, total);
  let index = 0;
  for (let i = 0; i < RANKS.length; i += 1) if (value >= RANKS[i].at) index = i;
  const at = RANKS[index].at;
  const next = RANKS[index + 1]?.at ?? null;
  const progress = next === null ? 1 : (value - at) / (next - at);
  return { index, title: RANKS[index].title, at, next, progress: Math.max(0, Math.min(1, progress)) };
}

/**
 * Total consolidated stability: the sum of every *positive* stability gain in
 * the log.
 *
 * Negative changes (a lapse) are deliberately excluded rather than netted out.
 * Consolidation is a record of what was built; showing it go down would punish
 * the honest "I forgot" answer that the scheduler needs.
 */
export function consolidationOf(reviews: readonly NodeReview[]): number {
  const previous = new Map<string, number>();
  let total = 0;
  for (const entry of reviews) {
    if (entry.undone || entry.practice) continue;
    const before = previous.get(entry.cardId) ?? 0;
    const gain = entry.stability - before;
    if (gain > 0) total += gain;
    previous.set(entry.cardId, entry.stability);
  }
  return total;
}
