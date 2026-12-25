/**
 * The live game state: node readings from FSRS, the day's expedition, and the
 * consolidation gained in the current session.
 *
 * It talks to Obsidian (Notice) and to the store (log and cards). Everything it
 * reports comes from pure functions, so the numbers on screen can be reproduced
 * by a test.
 */
import { Notice } from "obsidian";
import type SfcFlashcards from "./main";
import type { Card } from "../sdk/src/types";
import {
  consolidationOf,
  nodeStateForDecks,
  rankForConsolidation,
  type DomainNode,
  type NodeCard,
  type RankInfo,
} from "../sdk/src/domain";
import { accuracyOf, achievementPoints, computeFacts, totalAchievementPoints, ACHIEVEMENTS, TIER_POINTS, type AchievementProgress, type AchievementTier, type GameCard, type GameFacts, type GameReview } from "../sdk/src/game";
import { flowAdjustment, flowTier } from "../sdk/src/bkt";
import { GameStore, type ExpeditionRecord } from "./gameStore";
import { DomainStore } from "./domainStore";
import { AchievementStore } from "./achievementStore";
import {
  conditionText,
  customMet,
  customPointsFor,
  customProgress,
  totalPointsFor,
  type CustomAchievement,
} from "../sdk/src/achievementMetrics";
import { nodeForDeck, weightOf, type DomainSpec } from "../sdk/src/domains";

const SESSION_GAP_MS = 10 * 60 * 1000;

export interface AchievementRow {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: string;
  tier: AchievementTier;
  points: number;
  progress: AchievementProgress;
  /** Met right now, even before the store records the unlock. */
  met: boolean;
  unlockAt: string | null;
  /** False for the eight built-ins, true for user definitions. */
  custom?: boolean;
  /** Custom achievements can be disabled; built-ins are always enabled. */
  enabled?: boolean;
  /** The human-readable rule, shown on the card and in the tooltip. */
  condition?: string;
}

export interface ExpeditionPlan {
  node: { id: string; name: string; decks: string[]; region: string } | null;
  deck: string;
  target: number;
  challengeRetention: number;
  reason: string;
  tier: string;
}

export interface GameSnapshot {
  domain: DomainSpec | null;
  domains: DomainSpec[];
  activeDomainId: string;
  achievementPoints: number;
  achievementPointsTotal: number;
  achievementCustomCount: number;
  facts: GameFacts;
  rank: RankInfo;
  nodes: DomainNode[];
  plan: ExpeditionPlan;
  todayReviews: number;
  dailyGoal: number;
  estimate: number;
  unlockedCount: number;
  totalAchievements: number;
  dueToday: number;
}

export interface SessionReport {
  deck: string;
  name: string;
  reviews: number;
  correct: number;
  accuracy: number;
  deltaS: number;
  nodesImproved: number;
  challengeRetention: number;
  met: boolean;
  minutes: number;
}

export interface LastDelta {
  deltaS: number;
  deck: string;
  rating: number;
  availability: number;
}

interface SessionState {
  deck: string;
  name: string;
  startedAt: number;
  lastAt: number;
  startIndex: number;
  challengeRetention: number;
  target: number;
  deltaS: number;
  baseline: Map<string, { stability: number; status: string }>;
}

export class GameRuntime {
  private readonly plugin: SfcFlashcards;
  private readonly gameStore: GameStore;
  readonly domains: DomainStore;
  readonly achievements: AchievementStore;
  private session: SessionState | null = null;
  lastDelta: LastDelta | null = null;

  constructor(plugin: SfcFlashcards) {
    this.plugin = plugin;
    this.gameStore = new GameStore(plugin.dataFs, plugin.dataDir);
    this.gameStore.load();
    this.domains = new DomainStore(plugin.dataFs, plugin.dataDir, () => this.deckNames());
    this.domains.load();
    if (this.domains.corruptBackup) {
      new Notice("域配置读取失败，已备份到 " + this.domains.corruptBackup + "，并按现有牌组重新生成。", 8000);
    }
    this.achievements = new AchievementStore(plugin.dataFs, plugin.dataDir);
    this.achievements.load();
    if (this.achievements.corruptBackup) {
      new Notice("自定义成就读取失败，已备份到 " + this.achievements.corruptBackup + "，其余数据不受影响。", 8000);
    }
    this.reconcileUnlocks();
  }

  /** The deck of the active expedition, or null when none is running. */
  sessionDeck(): string | null {
    return this.session?.deck ?? null;
  }

  customAchievements(): CustomAchievement[] {
    return this.achievements.list();
  }

  /** Met right now, built-in and enabled custom, in display order. */
  private metModels(facts: GameFacts): { id: string; name: string; description: string; custom: boolean; condition: string }[] {
    const builtIn = ACHIEVEMENTS.filter((item) => item.test(facts)).map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      custom: false,
      condition: item.description,
    }));
    const custom = this.achievements
      .list()
      .filter((item) => item.enabled && customMet(item, facts))
      .map((item) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        custom: true,
        condition: conditionText(item),
      }));
    return [...builtIn, ...custom];
  }

  /** Record any achievement that is already met but has no timestamp yet. */
  reconcileUnlocks(): void {
    const facts = this.facts();
    const now = new Date().toISOString();
    for (const model of this.metModels(facts)) {
      if (!this.gameStore.profile.unlocked[model.id]) this.gameStore.unlock(model.id, now);
    }
  }

  /** Every deck that currently has cards. */
  deckNames(): string[] {
    const decks = new Set<string>();
    for (const card of this.plugin.store.allCards) if (card.deck) decks.add(card.deck);
    return [...decks].sort();
  }

  domain(): DomainSpec | null {
    return this.domains.active();
  }

  /** The node that owns a deck, by the longest matching prefix. */
  nodeFor(deck: string): DomainSpec["nodes"][number] | null {
    const domain = this.domains.active();
    return domain ? nodeForDeck(domain, deck) : null;
  }

  get profile(): GameStore {
    return this.gameStore;
  }

  get enabled(): boolean {
    return this.plugin.store.settings.gameMode;
  }

  reviews(): GameReview[] {
    return this.plugin.store.reviews.map((entry) => ({
      cardId: entry.cardId,
      deck: entry.deck,
      day: entry.day,
      reviewedAt: entry.reviewedAt,
      rating: entry.rating,
      stability: entry.stability,
      durationMs: entry.durationMs,
      sprint: entry.sprint,
      practice: entry.practice,
      undone: entry.undone,
    }));
  }

  private nodeCards(): NodeCard[] {
    return this.plugin.store.allCards.map((card: Card) => ({
      id: card.id,
      deck: card.deck,
      stability: card.stability,
      intervalDays: card.intervalDays,
      due: card.due,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state,
      lastReview: card.lastReview,
    }));
  }

  cards(): GameCard[] {
    return this.plugin.store.allCards.map((card: Card) => ({
      id: card.id,
      deck: card.deck,
      reps: card.reps,
      state: card.state,
      correctStreak: card.correctStreak,
      wrongCount: card.wrongCount,
    }));
  }

  nodes(): DomainNode[] {
    const domain = this.domains.active();
    if (!domain) return [];
    const now = Date.now();
    const day = dayOfNow();
    const cards = this.nodeCards();
    return domain.nodes.map((node) => {
      const reading = nodeStateForDecks(cards, node.deckPrefixes, node.id, now, day);
      reading.name = node.name;
      return reading;
    });
  }

  private wrongCount(): number {
    const now = Date.now();
    const lookback = this.plugin.store.settings.wrongLookbackDays * 24 * 60 * 60 * 1000;
    let count = 0;
    for (const card of this.plugin.store.allCards) {
      if (!card.wrongCount || card.dismissed) continue;
      if (card.correctStreak && card.correctStreak >= this.plugin.store.settings.wrongClearStreak) continue;
      const last = card.lastReview ? Date.parse(card.lastReview) : NaN;
      if (Number.isFinite(last) && now - last > lookback) continue;
      count += 1;
    }
    return count;
  }

  facts(): GameFacts {
    const domain = this.domains.active();
    const modules = domain
      ? domain.regions.map((region) => ({
          key: region.id,
          name: region.name,
          // Equal weight when the user leaves the marks blank.
          weight: weightOf(domain, region.id) || 1,
          deckPrefixes: domain.nodes
            .filter((node) => node.region === region.id)
            .flatMap((node) => node.deckPrefixes),
          nodeIds: domain.nodes.filter((node) => node.region === region.id).map((node) => node.id),
        }))
      : [];
    return computeFacts({
      reviews: this.reviews(),
      cards: this.cards(),
      nodes: this.nodes(),
      modules,
      today: dayOfNow(),
      dailyGoal: this.plugin.store.settings.dailyGoalCards,
      wrongCards: this.wrongCount(),
    });
  }

  rank(): RankInfo {
    return rankForConsolidation(consolidationOf(this.reviews()));
  }

  /** The node with the most pressure: due cards, fog, and low availability. */
  plan(): ExpeditionPlan {
    const nodes = this.nodes();
    const candidates = nodes.filter((node) => node.total > 0 && node.status !== "autonomous");
    let best = candidates[0] ?? null;
    let bestScore = -Infinity;
    for (const node of candidates) {
      const score = node.dueCount * 2 + node.fog * 10 + (1 - node.availability) * 5 + (node.status === "fog" ? 3 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    const window = accuracyOf(this.reviews(), 20);
    const tier = flowTier(window.accuracy, window.count);
    const adjust = flowAdjustment(tier, window.accuracy);
    const domain = this.domains.active();
    const meta = best && domain ? domain.nodes.find((node) => node.id === best.deck) ?? null : null;
    const due = best ? best.dueCount : 0;
    const target = Math.max(8, Math.min(20, due + 6));
    return {
      node: meta ? { id: meta.id, name: meta.name, decks: meta.deckPrefixes, region: meta.region } : null,
      deck: meta && meta.deckPrefixes.length ? meta.deckPrefixes[0] : "",
      target,
      challengeRetention: adjust.challengeRetention,
      reason: adjust.reason,
      tier,
    };
  }

  snapshot(): GameSnapshot {
    const facts = this.facts();
    const nodes = this.nodes();
    const plan = this.plan();
    const domain = this.domains.active();
    const enabledCustom = this.achievements.list().filter((item) => item.enabled);
    const rows = this.rows();
    return {
      domain,
      domains: this.domains.list(),
      activeDomainId: domain?.id ?? "",
      achievementPoints: achievementPoints(facts) + customPointsFor(facts, enabledCustom),
      achievementPointsTotal: totalAchievementPoints() + totalPointsFor(enabledCustom),
      achievementCustomCount: enabledCustom.length,
      facts,
      rank: this.rank(),
      nodes,
      plan,
      todayReviews: facts.todayReviews,
      dailyGoal: this.plugin.store.settings.dailyGoalCards,
      estimate: facts.estimate,
      unlockedCount: rows.filter((row) => !!row.unlockAt).length,
      totalAchievements: rows.length,
      dueToday: nodes.reduce((sum, node) => sum + node.dueCount, 0),
    };
  }

  rows(): AchievementRow[] {
    const unlocked = this.gameStore.profile.unlocked;
    const facts = this.facts();
    const builtIn: AchievementRow[] = ACHIEVEMENTS.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      category: item.category,
      icon: item.icon,
      tier: item.tier,
      points: TIER_POINTS[item.tier],
      progress: item.progress(facts),
      met: item.test(facts),
      unlockAt: unlocked[item.id] ?? null,
      custom: false,
      enabled: true,
      condition: item.description,
    }));
    const custom: AchievementRow[] = this.achievements.list().map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      category: item.category,
      icon: item.icon,
      tier: item.tier,
      points: TIER_POINTS[item.tier],
      progress: customProgress(item, facts),
      met: customMet(item, facts),
      unlockAt: unlocked[item.id] ?? null,
      custom: true,
      enabled: item.enabled,
      condition: conditionText(item),
    }));
    return [...builtIn, ...custom].sort((a, b) => (!!a.unlockAt === !!b.unlockAt ? 0 : a.unlockAt ? -1 : 1));
  }

  /** The new-card limit for this session, scaled by the flow tier. */
  newPerDay(): number {
    const base = this.plugin.store.settings.newPerDay;
    if (!this.enabled) return base;
    const window = accuracyOf(this.reviews(), 20);
    const adjust = flowAdjustment(flowTier(window.accuracy, window.count), window.accuracy);
    return Math.max(1, Math.round(base * adjust.newLimitScale));
  }

  /** Start (or restart) the day's expedition on one node. */
  startExpedition(decks: string[]): void {
    const deck = decks[0];
    const node = this.nodeFor(deck);
    if (!node) return;
    const plan = this.plan();
    const nodes = this.nodes();
    const baseline = new Map<string, { stability: number; status: string }>();
    for (const row of nodes) baseline.set(row.deck, { stability: row.stability, status: row.status });
    this.session = {
      deck,
      name: node.name,
      startedAt: Date.now(),
      lastAt: Date.now(),
      startIndex: this.plugin.store.reviews.length,
      challengeRetention: plan.challengeRetention,
      target: Math.min(plan.target, Math.max(8, this.countCards(deck))),
      deltaS: 0,
      baseline,
    };
    this.lastDelta = null;
  }

  private countCards(deck: string): number {
    let count = 0;
    for (const card of this.plugin.store.allCards) if (card.deck === deck) count += 1;
    return count;
  }

  /** Start only when the running session belongs to a different node. */
  ensureExpedition(deck: string): void {
    if (this.session && this.session.deck === deck) return;
    this.startExpedition([deck]);
  }

  private beginIfStale(now: number): void {
    if (!this.session) return;
    if (now - this.session.lastAt <= SESSION_GAP_MS) return;
    this.finishSession();
  }

  /**
   * Called after the store recorded one answer. Returns the consolidation the
   * answer produced, which is the only reward this layer reports.
   */
  afterAnswer(): LastDelta | null {
    const now = Date.now();
    this.beginIfStale(now);
    const entries = this.plugin.store.reviews;
    const last = entries[entries.length - 1];
    if (!last) return null;
    let previous = 0;
    for (let index = entries.length - 2; index >= 0; index -= 1) {
      if (entries[index].cardId === last.cardId && !entries[index].undone) {
        previous = entries[index].stability;
        break;
      }
    }
    const deltaS = last.undone || last.practice ? 0 : last.stability - previous;
    this.lastDelta = {
      deltaS,
      deck: last.deck,
      rating: last.rating,
      availability: this.nodes().find((node) => node.deck === (this.nodeFor(last.deck)?.id ?? last.deck))?.availability ?? 0,
    };
    if (this.session && !last.undone && !last.practice) {
      this.session.deltaS += Math.max(0, deltaS);
      this.session.lastAt = now;
    }

    const facts = this.facts();
    for (const model of this.metModels(facts)) {
      if (!this.gameStore.profile.unlocked[model.id]) {
        this.gameStore.unlock(model.id, new Date(now).toISOString());
        new Notice("成就解锁 · " + model.name + "\n" + (model.custom ? model.condition : model.description), 6000);
      }
    }
    return this.lastDelta;
  }

  /** HUD numbers for the running session. */
  live(): { node: DomainNode | null; deltaS: number; reviews: number; accuracy: number; challengeRetention: number; deck: string } {
    const entries = this.session ? this.plugin.store.reviews.slice(this.session.startIndex) : [];
    const live = entries.filter((entry) => !entry.undone && !entry.practice);
    const correct = live.filter((entry) => entry.rating >= 3).length;
    const deck = this.session ? this.session.deck : this.plan().deck;
    const nodeId = this.nodeFor(deck)?.id ?? deck;
    return {
      node: this.nodes().find((node) => node.deck === nodeId) ?? null,
      deltaS: this.session ? this.session.deltaS : 0,
      reviews: live.length,
      accuracy: live.length ? correct / live.length : 0,
      challengeRetention: this.session ? this.session.challengeRetention : this.plan().challengeRetention,
      deck,
    };
  }

  /**
   * Close the running session and describe it honestly: what the accuracy was,
   * how much stability it added, and whether the challenge was met. No score,
   * no stars, no penalty for missing the bar.
   */
  finishSession(): SessionReport | null {
    const session = this.session;
    if (!session) return null;
    this.session = null;
    const entries = this.plugin.store.reviews.slice(session.startIndex);
    const live = entries.filter((entry) => !entry.undone && !entry.practice);
    if (!live.length) return null;
    const correct = live.filter((entry) => entry.rating >= 3).length;
    const accuracy = correct / live.length;
    const before = session.baseline;
    let nodesImproved = 0;
    for (const node of this.nodes()) {
      const prior = before.get(node.deck);
      if (prior && node.stability > prior.stability + 0.01) nodesImproved += 1;
    }
    const report: SessionReport = {
      deck: session.deck,
      name: session.name,
      reviews: live.length,
      correct,
      accuracy,
      deltaS: session.deltaS,
      nodesImproved,
      challengeRetention: session.challengeRetention,
      met: accuracy >= session.challengeRetention,
      minutes: Math.max(1, Math.round((Date.now() - session.startedAt) / 60000)),
    };
    const record: ExpeditionRecord = {
      day: dayOfNow(),
      deck: session.deck,
      target: session.target,
      challengeRetention: session.challengeRetention,
      reviews: report.reviews,
      accuracy: report.accuracy,
      deltaS: report.deltaS,
      nodesImproved,
      met: report.met,
    };
    this.gameStore.recordExpedition(record);
    return report;
  }

  reset(): void {
    this.gameStore.reset();
    this.session = null;
    this.lastDelta = null;
  }
}

function dayOfNow(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}
