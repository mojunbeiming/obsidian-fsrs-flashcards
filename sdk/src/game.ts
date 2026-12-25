/**
 * The quality-oriented layer: what the learner's memory actually did, and which
 * milestones that earns.
 *
 * There is no experience counter here on purpose. XP tied to the number of
 * cards answered rewards flipping cards quickly; the numbers below are either
 * read from FSRS (stability, availability, consolidation) or are an honest
 * aggregate of accuracy. Achievements are milestones of memory, not of volume.
 */
import { streakFrom } from "./heat";
import { consolidationOf, rankForConsolidation, type DomainNode, type NodeReview } from "./domain";
import { deckMatchesPrefix } from "./domains";

export interface GameReview extends NodeReview {
  deck: string;
  day: string;
  reviewedAt: string;
  rating: number;
  durationMs?: number;
  sprint?: boolean;
}

export interface GameCard {
  id: string;
  deck: string;
  reps: number;
  state: string;
  correctStreak?: number;
  wrongCount?: number;
}

export interface ModuleSpec {
  key: string;
  name: string;
  weight: number;
  deckPrefixes: string[];
  /**
   * Node ids in the domain this module was built from.
   *
   * A derived domain uses the deck path as the node id, so prefix matching alone
   * works; an edited domain gets ids such as "node-1", and comparing those ids
   * against deck prefixes silently reports zero solid nodes. Passing the ids is
   * what keeps the two layers agreed on what a node is.
   */
  nodeIds?: string[];
}

export const MASTERED_STREAK = 2;

export function isMastered(card: GameCard): boolean {
  if (card.state === "review" && card.reps > 0) return true;
  return card.reps >= MASTERED_STREAK && (card.correctStreak ?? 0) >= MASTERED_STREAK;
}

export interface DeckMastery {
  deck: string;
  total: number;
  mastered: number;
  ratio: number;
}

export function masteryByDeck(cards: readonly GameCard[]): DeckMastery[] {
  const buckets = new Map<string, { total: number; mastered: number }>();
  for (const card of cards) {
    const bucket = buckets.get(card.deck) ?? { total: 0, mastered: 0 };
    bucket.total += 1;
    if (isMastered(card)) bucket.mastered += 1;
    buckets.set(card.deck, bucket);
  }
  return [...buckets.entries()]
    .map(([deck, b]) => ({ deck, total: b.total, mastered: b.mastered, ratio: b.total ? b.mastered / b.total : 0 }))
    .sort((a, b) => a.deck.localeCompare(b.deck));
}

/** Exam estimate: each module's accuracy weighted by its marks, shrunk to 50%. */
export function estimateScore(
  reviews: readonly GameReview[],
  modules: readonly ModuleSpec[],
  options: { prior?: number; priorWeight?: number } = {},
): number {
  const prior = options.prior ?? 0.5;
  const priorWeight = options.priorWeight ?? 10;
  if (modules.length === 0) return Math.round(prior * 100);
  const prefixes: Array<{ prefix: string; key: string }> = [];
  for (const module of modules) {
    for (const prefix of module.deckPrefixes) prefixes.push({ prefix, key: module.key });
  }
  // Longest prefix first, and the same whole-level rule the domain layer uses:
  // "移动::企业家" is a sibling of "移动::企业", not a child of it.
  prefixes.sort((a, b) => b.prefix.length - a.prefix.length);
  const moduleOf = (deck: string): string | undefined => {
    for (const row of prefixes) if (deckMatchesPrefix(deck, row.prefix)) return row.key;
    return undefined;
  };
  const stats = new Map<string, { correct: number; total: number }>();
  for (const entry of reviews) {
    if (entry.undone || entry.practice) continue;
    const key = moduleOf(entry.deck);
    if (!key) continue;
    const row = stats.get(key) ?? { correct: 0, total: 0 };
    row.total += 1;
    if (entry.rating >= 3) row.correct += 1;
    stats.set(key, row);
  }
  let score = 0;
  for (const module of modules) {
    const row = stats.get(module.key) ?? { correct: 0, total: 0 };
    score += module.weight * ((row.correct + prior * priorWeight) / (row.total + priorWeight));
  }
  const totalWeight = modules.reduce((sum, module) => sum + module.weight, 0) || 100;
  return Math.round((score / totalWeight) * 100);
}

export interface DaySummary {
  day: string;
  reviews: number;
  correct: number;
  accuracy: number;
  seconds: number;
}

export function summarizeDay(reviews: readonly GameReview[], day: string): DaySummary {
  let count = 0;
  let correct = 0;
  let ms = 0;
  for (const entry of reviews) {
    if (entry.day !== day || entry.undone || entry.practice) continue;
    count += 1;
    ms += entry.durationMs ?? 0;
    if (entry.rating >= 3) correct += 1;
  }
  return { day, reviews: count, correct, accuracy: count ? correct / count : 0, seconds: Math.round(ms / 1000) };
}

export interface AccuracyWindow {
  count: number;
  correct: number;
  accuracy: number;
}

export function accuracyOf(reviews: readonly GameReview[], limit: number): AccuracyWindow {
  const entries = reviews.filter((entry) => !entry.undone && !entry.practice);
  const window = entries.slice(Math.max(0, entries.length - limit));
  const correct = window.filter((entry) => entry.rating >= 3).length;
  return { count: window.length, correct, accuracy: window.length ? correct / window.length : 0 };
}

export function activeDays(reviews: readonly GameReview[]): string[] {
  const days = new Set<string>();
  for (const entry of reviews) {
    if (entry.undone || entry.practice) continue;
    days.add(entry.day);
  }
  return [...days].sort();
}

export function streakDays(reviews: readonly GameReview[], today: string): { current: number; longest: number; totalDays: number } {
  const summary = streakFrom(activeDays(reviews), today);
  return { current: summary.current, longest: summary.longest, totalDays: summary.totalDays };
}

export interface GameFacts {
  today: string;
  reviews: number;
  todayReviews: number;
  todayAccuracy: number;
  accuracy50: number;
  accuracy50Count: number;
  streak: number;
  /** Consecutive days that each met 85% over at least 5 answers. */
  preciseStreak: number;
  /** Today met the 90% / 10-answer bar. */
  preciseDay: boolean;
  /** The largest single-day consolidation gain in the log. */
  bestDayGain: number;
  consolidation: number;
  rankIndex: number;
  rankTitle: string;
  nodesSolid: number;
  nodesAutonomous: number;
  moduleSolid: boolean;
  modulesSolid: number;
  modulesTotal: number;
  cardsTotal: number;
  dueToday: number;
  wrongCards: number;
  everWrong: number;
  estimate: number;
  dailyGoal: number;
}

export type AchievementTier = "bronze" | "silver" | "gold" | "platinum";

/** Collection score, not a per-review reward: tiers only weigh achievements. */
export const TIER_POINTS: Record<AchievementTier, number> = {
  bronze: 10,
  silver: 25,
  gold: 50,
  platinum: 100,
};

export interface AchievementProgress {
  current: number;
  target: number;
}

export type AchievementCategory = "memory" | "precision" | "mastery" | "rank";

export interface Achievement {
  id: string;
  name: string;
  description: string;
  category: AchievementCategory;
  /** Lucide icon name; the UI resolves it with Obsidian's setIcon. */
  icon: string;
  tier: AchievementTier;
  /** How close the user is, for the collection card's progress bar. */
  progress: (facts: GameFacts) => AchievementProgress;
  test: (facts: GameFacts) => boolean;
}

export const ACHIEVEMENTS: readonly Achievement[] = [
  {
    id: "first-solid",
    name: "第一块稳固",
    description: "有一个节点的稳定度达到 7 天以上且可得性 ≥80%",
    category: "memory",
    icon: "sprout",
    tier: "bronze",
    progress: (f) => ({ current: Math.min(1, f.nodesSolid + f.nodesAutonomous), target: 1 }),
    test: (f) => f.nodesSolid >= 1 || f.nodesAutonomous >= 1,
  },
  {
    id: "autonomous",
    name: "自治",
    description: "有一个节点稳定度 ≥30 天且已无到期卡",
    category: "memory",
    icon: "orbit",
    tier: "gold",
    progress: (f) => ({ current: Math.min(1, f.nodesAutonomous), target: 1 }),
    test: (f) => f.nodesAutonomous >= 1,
  },
  {
    id: "module-solid",
    name: "整片清晰",
    description: "某个区域下所有节点都进入稳固或自治",
    category: "mastery",
    icon: "layout-grid",
    tier: "gold",
    progress: (f) => ({ current: f.modulesSolid, target: Math.max(1, f.modulesTotal) }),
    test: (f) => f.moduleSolid,
  },
  {
    id: "precise-day",
    name: "精准一日",
    description: "单日 ≥10 题且正确率 ≥90%",
    category: "precision",
    icon: "target",
    tier: "bronze",
    progress: (f) => ({ current: Math.min(10, f.todayReviews), target: 10 }),
    test: (f) => f.preciseDay,
  },
  {
    id: "precise-streak",
    name: "三日精准",
    description: "连续 3 天（每天至少 5 题）保持 ≥85% 的正确率",
    category: "precision",
    icon: "flame",
    tier: "silver",
    progress: (f) => ({ current: Math.min(3, f.preciseStreak), target: 3 }),
    test: (f) => f.preciseStreak >= 3,
  },
  {
    id: "wrong-zero",
    name: "错题清零",
    description: "曾累计 10 张错题，且当前错题本为空",
    category: "mastery",
    icon: "eraser",
    tier: "gold",
    progress: (f) => ({ current: Math.min(10, f.everWrong), target: 10 }),
    test: (f) => f.everWrong >= 10 && f.wrongCards === 0,
  },
  {
    id: "day-gain",
    name: "单日十稳",
    description: "单日巩固的稳定度合计 ≥10 天",
    category: "memory",
    icon: "trending-up",
    tier: "silver",
    progress: (f) => ({ current: Math.min(10, f.bestDayGain), target: 10 }),
    test: (f) => f.bestDayGain >= 10,
  },
  {
    id: "rank-gold",
    name: "黄金段位",
    description: "累计巩固量达到 70 天稳定度",
    category: "rank",
    icon: "crown",
    tier: "platinum",
    progress: (f) => ({ current: Math.min(3, f.rankIndex), target: 3 }),
    test: (f) => f.rankIndex >= 3,
  },
];

/** Points earned from unlocked achievements; collection score only. */
export function achievementPoints(facts: GameFacts): number {
  return ACHIEVEMENTS.filter((item) => item.test(facts)).reduce((sum, item) => sum + TIER_POINTS[item.tier], 0);
}

export function totalAchievementPoints(): number {
  return ACHIEVEMENTS.reduce((sum, item) => sum + TIER_POINTS[item.tier], 0);
}

export function unlockedAchievements(facts: GameFacts): string[] {
  return ACHIEVEMENTS.filter((item) => item.test(facts)).map((item) => item.id);
}

/** The facts, computed once from the log, the cards and the node states. */
export function computeFacts(input: {
  reviews: readonly GameReview[];
  cards: readonly GameCard[];
  nodes: readonly DomainNode[];
  modules: readonly ModuleSpec[];
  today: string;
  dailyGoal: number;
  wrongCards?: number;
}): GameFacts {
  const live = input.reviews.filter((entry) => !entry.undone && !entry.practice);
  const byDay = new Map<string, { correct: number; total: number }>();
  for (const entry of live) {
    const row = byDay.get(entry.day) ?? { correct: 0, total: 0 };
    row.total += 1;
    if (entry.rating >= 3) row.correct += 1;
    byDay.set(entry.day, row);
  }
  const days = [...byDay.keys()].sort();
  const preciseDays = new Set<string>();
  for (const day of days) {
    const row = byDay.get(day);
    if (row && row.total >= 5 && row.correct / row.total >= 0.85) preciseDays.add(day);
  }
  // "3 consecutive days" means consecutive: the default tolerance of one missed
  // day belongs to the general review streak, not to this precise one.
  const preciseStreak = streakFrom([...preciseDays], input.today, 0).current;
  const todayRow = byDay.get(input.today) ?? { correct: 0, total: 0 };

  // The best single-day gain: replay in order and bucket the positive deltas.
  const previous = new Map<string, number>();
  const gainByDay = new Map<string, number>();
  for (const entry of input.reviews) {
    if (entry.undone || entry.practice) continue;
    const before = previous.get(entry.cardId) ?? 0;
    const gain = entry.stability - before;
    if (gain > 0) gainByDay.set(entry.day, (gainByDay.get(entry.day) ?? 0) + gain);
    previous.set(entry.cardId, entry.stability);
  }
  const bestDayGain = [...gainByDay.values()].reduce((best, value) => Math.max(best, value), 0);

  const consolidation = consolidationOf(input.reviews);
  const rank = rankForConsolidation(consolidation);
  const nodesSolid = input.nodes.filter((node) => node.status === "solid").length;
  const nodesAutonomous = input.nodes.filter((node) => node.status === "autonomous").length;
  const moduleSolidRows = input.modules.filter((module) => {
    const mine = input.nodes.filter((node) =>
      module.nodeIds && module.nodeIds.length
        ? module.nodeIds.includes(node.deck)
        : module.deckPrefixes.some((prefix) => deckMatchesPrefix(node.deck, prefix)),
    );
    return mine.length > 0 && mine.every((node) => node.status === "solid" || node.status === "autonomous");
  });
  const moduleSolid = moduleSolidRows.length > 0;
  const modulesSolid = moduleSolidRows.length;
  const accuracy50 = accuracyOf(input.reviews, 50);
  const everWrong = input.cards.filter((card) => (card.wrongCount ?? 0) > 0).length;
  return {
    today: input.today,
    reviews: live.length,
    todayReviews: todayRow.total,
    todayAccuracy: todayRow.total ? todayRow.correct / todayRow.total : 0,
    accuracy50: accuracy50.accuracy,
    accuracy50Count: accuracy50.count,
    streak: streakFrom(activeDays(input.reviews), input.today).current,
    preciseStreak,
    preciseDay: todayRow.total >= 10 && todayRow.correct / todayRow.total >= 0.9,
    bestDayGain,
    consolidation,
    rankIndex: rank.index,
    rankTitle: rank.title,
    nodesSolid,
    nodesAutonomous,
    moduleSolid,
    modulesSolid,
    modulesTotal: input.modules.length,
    cardsTotal: input.cards.length,
    dueToday: input.nodes.reduce((sum, node) => sum + node.dueCount, 0),
    wrongCards: input.wrongCards ?? 0,
    everWrong,
    estimate: estimateScore(input.reviews, input.modules),
    dailyGoal: input.dailyGoal,
  };
}
