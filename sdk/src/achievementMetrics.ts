/**
 * User-defined achievements: one metric, one comparison, one target.
 *
 * The catalog lives here so the editor and the evaluator cannot drift apart:
 * both read METRIC_DEFS, and a metric is only valid if it appears there.
 */
import {
  TIER_POINTS,
  type AchievementCategory,
  type AchievementProgress,
  type AchievementTier,
  type GameFacts,
} from "./game";

export type AchievementMetric =
  | "consolidation"
  | "nodesSolid"
  | "nodesAutonomous"
  | "modulesSolid"
  | "streak"
  | "preciseStreak"
  | "bestDayGain"
  | "accuracy50"
  | "todayReviews"
  | "reviews"
  | "cardsTotal"
  | "everWrong"
  | "estimate"
  | "rankIndex"
  | "dueToday";

export type AchievementComparator = "gte" | "lte";

export interface MetricDef {
  key: AchievementMetric;
  label: string;
  unit: string;
  percent: boolean;
  decimals: number;
  /** Which way is better, for the comparison default and the tooltip. */
  direction: "up" | "down";
  value: (facts: GameFacts) => number;
}

export const METRIC_DEFS: Record<AchievementMetric, MetricDef> = {
  consolidation: { key: "consolidation", label: "累计巩固稳定度", unit: "天", percent: false, decimals: 1, direction: "up", value: (f) => f.consolidation },
  nodesSolid: { key: "nodesSolid", label: "稳固节点", unit: "个", percent: false, decimals: 0, direction: "up", value: (f) => f.nodesSolid },
  nodesAutonomous: { key: "nodesAutonomous", label: "自治节点", unit: "个", percent: false, decimals: 0, direction: "up", value: (f) => f.nodesAutonomous },
  modulesSolid: { key: "modulesSolid", label: "整片清晰的区域", unit: "个", percent: false, decimals: 0, direction: "up", value: (f) => f.modulesSolid },
  streak: { key: "streak", label: "连续复习", unit: "天", percent: false, decimals: 0, direction: "up", value: (f) => f.streak },
  preciseStreak: { key: "preciseStreak", label: "连续精准（≥85%）", unit: "天", percent: false, decimals: 0, direction: "up", value: (f) => f.preciseStreak },
  bestDayGain: { key: "bestDayGain", label: "单日巩固峰值", unit: "天", percent: false, decimals: 1, direction: "up", value: (f) => f.bestDayGain },
  accuracy50: { key: "accuracy50", label: "近 50 题正确率", unit: "%", percent: true, decimals: 0, direction: "up", value: (f) => Math.round(f.accuracy50 * 100) },
  todayReviews: { key: "todayReviews", label: "今日答题", unit: "题", percent: false, decimals: 0, direction: "up", value: (f) => f.todayReviews },
  reviews: { key: "reviews", label: "累计答题", unit: "题", percent: false, decimals: 0, direction: "up", value: (f) => f.reviews },
  cardsTotal: { key: "cardsTotal", label: "卡片总数", unit: "张", percent: false, decimals: 0, direction: "up", value: (f) => f.cardsTotal },
  everWrong: { key: "everWrong", label: "累计错过的题", unit: "张", percent: false, decimals: 0, direction: "up", value: (f) => f.everWrong },
  estimate: { key: "estimate", label: "考场预估", unit: "分", percent: false, decimals: 0, direction: "up", value: (f) => f.estimate },
  rankIndex: { key: "rankIndex", label: "段位序号", unit: "段", percent: false, decimals: 0, direction: "up", value: (f) => f.rankIndex },
  dueToday: { key: "dueToday", label: "今日到期（越少越好）", unit: "张", percent: false, decimals: 0, direction: "down", value: (f) => f.dueToday },
};

export const METRIC_KEYS = Object.keys(METRIC_DEFS) as AchievementMetric[];

export const TIER_LABELS: Record<AchievementTier, string> = {
  bronze: "青铜",
  silver: "白银",
  gold: "黄金",
  platinum: "铂金",
};

export const CATEGORY_LABELS: Record<AchievementCategory, string> = {
  memory: "记忆",
  precision: "精准",
  mastery: "掌握",
  rank: "段位",
};

export interface CustomAchievement {
  id: string;
  name: string;
  description: string;
  icon: string;
  tier: AchievementTier;
  category: AchievementCategory;
  metric: AchievementMetric;
  comparator: AchievementComparator;
  target: number;
  enabled: boolean;
  createdAt: string;
}

export interface CustomDraft {
  name: string;
  description: string;
  icon: string;
  tier: AchievementTier;
  category: AchievementCategory;
  metric: AchievementMetric;
  comparator: AchievementComparator;
  target: number;
  enabled: boolean;
}

/** The definition for a metric, or null when the value is not a real key. */
function metricDefinition(metric: AchievementMetric): MetricDef | null {
  return Object.prototype.hasOwnProperty.call(METRIC_DEFS, metric) ? METRIC_DEFS[metric] : null;
}

export function metricValue(facts: GameFacts, metric: AchievementMetric): number {
  const def = metricDefinition(metric);
  return def ? def.value(facts) : 0;
}

export function formatMetric(metric: AchievementMetric, value: number): string {
  const def = metricDefinition(metric);
  return def ? value.toFixed(def.decimals) + def.unit : String(value);
}

/** One line a user can check against reality, reused by cards and tooltips. */
export function conditionText(item: CustomAchievement): string {
  const def = metricDefinition(item.metric);
  const comparator = item.comparator === "gte" ? "≥" : "≤";
  if (!def) return "未知指标 " + comparator + " " + item.target;
  return def.label + " " + comparator + " " + formatMetric(item.metric, item.target);
}

export function customProgress(item: CustomAchievement, facts: GameFacts): AchievementProgress {
  const current = metricValue(facts, item.metric);
  return { current, target: item.target };
}

export function customMet(item: CustomAchievement, facts: GameFacts): boolean {
  const def = metricDefinition(item.metric);
  if (!def) return false;
  const value = def.value(facts);
  return item.comparator === "gte" ? value >= item.target : value <= item.target;
}

export function customPoints(item: CustomAchievement): number {
  if (!item.enabled || !Object.prototype.hasOwnProperty.call(TIER_POINTS, item.tier)) return 0;
  return TIER_POINTS[item.tier];
}

/** Points from custom achievements only; the caller adds the built-in total. */
export function customPointsFor(facts: GameFacts, custom: readonly CustomAchievement[]): number {
  let points = 0;
  for (const item of custom) if (item.enabled && customMet(item, facts)) points += customPoints(item);
  return points;
}

export function totalPointsFor(custom: readonly CustomAchievement[]): number {
  return custom.reduce((sum, item) => sum + customPoints(item), 0);
}

export function newCustomDraft(): CustomDraft {
  return {
    name: "新成就",
    description: "",
    icon: "award",
    tier: "bronze",
    category: "memory",
    metric: "consolidation",
    comparator: "gte",
    target: 10,
    enabled: true,
  };
}

export function customIdFrom(name: string, existing: readonly CustomAchievement[]): string {
  const base = "custom:" + (name.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "achievement");
  if (!existing.some((item) => item.id === base)) return base;
  let index = 2;
  while (existing.some((item) => item.id === base + "-" + index)) index += 1;
  return base + "-" + index;
}

export function normalizeCustom(item: CustomAchievement): CustomAchievement {
  return {
    id: item.id.trim(),
    name: item.name.trim(),
    description: (item.description ?? "").trim(),
    icon: item.icon || "award",
    tier: item.tier,
    category: item.category,
    metric: item.metric,
    comparator: item.comparator === "lte" ? "lte" : "gte",
    target: Number(item.target),
    enabled: item.enabled !== false,
    createdAt: item.createdAt || "",
  };
}

export function validateCustom(item: CustomAchievement): string[] {
  const problems: string[] = [];
  if (!item.name.trim()) problems.push("名称不能为空");
  if (!Number.isFinite(item.target)) problems.push("目标值必须是数字");
  else if (item.target <= 0) problems.push("目标值必须大于 0");
  if (!Object.prototype.hasOwnProperty.call(METRIC_DEFS, item.metric)) problems.push("未知的指标");
  if (!["bronze", "silver", "gold", "platinum"].includes(item.tier)) problems.push("未知的段位");
  if (!["memory", "precision", "mastery", "rank"].includes(item.category)) problems.push("未知的分类");
  if (item.description.length > 120) problems.push("说明请控制在 120 字以内");
  return problems;
}

export const ICON_CHOICES = [
  "award", "sprout", "orbit", "layout-grid", "target", "flame", "eraser",
  "trending-up", "crown", "star", "shield", "gem", "trophy", "medal", "sparkles", "zap",
];
