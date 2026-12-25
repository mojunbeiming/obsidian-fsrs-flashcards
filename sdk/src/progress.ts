/**
 * 学习进度（Progress）：把复习日志加工成「每天发生了什么」的各种视图。
 *
 * 这一层的每个函数都只读日志，不写任何东西，也不依赖 Obsidian：
 *
 * * 日志是 append-only 的，撤销用 undone 标记而不是删除记录。所以所有统计
 *   都先过滤 undone/practice，再做回放；
 * * 巩固量（deltaS / consolidated）只累计正向的 stability 增量。一次遗忘
 *   会让 stability 下降，但那是调度器需要的信息，不是「今天白学了」的证据；
 * * 同一张卡可能一天内被复习多次，也可能跨窗口。凡是需要「之前是多少」
 *   的计算，都从整份日志按 reviewedAt 回放，而不是只看窗口内 —— 否则窗口
 *   第一天的第一次复习会被误判成从 0 开始增长。
 *
 * 时间窗口统一是 today-days+1 .. today（包含两端），days 被夹在 1..3650，
 * 防止调用方传入 0、负数、NaN 或十万天。
 */
import { isDay } from "./clock";
import { RANKS, rankForConsolidation } from "./domain";
import { nodeForDeck, type DomainSpec } from "./domains";
import { retrievability } from "./fsrs";
import { dueDayKey, shiftDay } from "./chart";
import { MAX_ANSWER_SECONDS } from "./stats";
import type { Card, ReviewEntry } from "./types";

export interface ProgressDay {
  day: string;
  reviews: number;
  correct: number;
  accuracy: number;
  newCards: number;
  lapses: number;
  minutes: number;
  deltaS: number;
  rating: { again: number; hard: number; good: number; easy: number };
}

export interface CumulativePoint {
  day: string;
  /** 截至当天结束的累计巩固量（只加正向增量）。 */
  consolidated: number;
  rank: string;
  rankIndex: number;
}

export interface CalibrationBin {
  /** 该桶内样本的平均预测记忆率；空桶取桶中点。 */
  predicted: number;
  /** 该桶内 rating >= 3 的比例；空桶为 0。 */
  observed: number;
  samples: number;
  label: string;
}

export interface NodeHistoryPoint {
  day: string;
  /** 当天结束时该节点所有已复习卡片稳定度的中位数；没有样本为 0。 */
  stability: number;
  sample: number;
}

export interface WorkloadDay {
  day: string;
  total: number;
  byRegion: Record<string, number>;
}

export interface TimeGrid {
  /** 0 = 周日 .. 6 = 周六，与 clock.weekdayIndex 一致。 */
  dayOfWeek: number;
  /** 0..5，每个桶 4 小时（0-4、4-8、…、20-24）。 */
  bucket: number;
  count: number;
}

export interface MilestoneEvent {
  day: string;
  label: string;
  kind: "rank";
}

const MAX_WINDOW_DAYS = 3650;
const UNGROUPED_REGION = "未分组";

const CALIBRATION_LABELS = ["0-60%", "60-70%", "70-80%", "80-90%", "90-100%"];
const CALIBRATION_EDGES = [0, 0.6, 0.7, 0.8, 0.9, 1];

/** 把天数夹进 1..3650；NaN/Infinity 按 1 处理，避免生成空循环或无限循环。 */
function clampDays(days: number): number {
  if (!Number.isFinite(days)) return 1;
  return Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.floor(days)));
}

/**
 * 复习日志的稳定排序键。
 *
 * 优先用 reviewedAt（同一毫秒内保持输入顺序），时间戳坏了就退回 day。
 * 回放必须按时间顺序，否则同一张卡的「上一次 stability」会取错。
 */
function reviewMoment(review: ReviewEntry): number {
  const instant = Date.parse(review.reviewedAt);
  if (Number.isFinite(instant)) return instant;
  const day = Date.parse(review.day + "T00:00:00.000Z");
  return Number.isFinite(day) ? day : 0;
}

/** 排除撤销与练习记录，并按时间排序。练习模式不写 FSRS，必须排除。 */
function ordered(reviews: readonly ReviewEntry[]): ReviewEntry[] {
  return (reviews ?? [])
    .filter((review) => review && !review.undone && !review.practice)
    .slice()
    .sort((a, b) => reviewMoment(a) - reviewMoment(b));
}

/** 窗口内从旧到新的日期列表；today 非法时返回空数组，绝不抛异常。 */
function windowDays(today: string, days: number): string[] {
  if (!isDay(today)) return [];
  const count = clampDays(days);
  const out: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    out.push(shiftDay(today, -offset));
  }
  return out;
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function roundMinutes(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

/**
 * 每日进度：reviews / correct / newCards / lapses / minutes / deltaS / rating。
 *
 * 规则：
 * * undone 与 practice 记录完全跳过；
 * * newCards 以 stateBefore === "new" 判断，不能用 stateAfter；
 * * lapses 是 rating === 1 的次数；
 * * minutes 用 durationMs/1000，单题封顶 180 秒、负值按 0；
 * * deltaS 从整份日志按 cardId 回放，只把窗口内那条记录的正向增量记进来。
 *   窗口之外的记录仍然更新「上一次 stability」，所以窗口首日的增量是相对
 *   历史值，而不是相对 0；
 * * rating 只统计 1..4，损坏的 rating 不进桶（但仍计入 reviews）。
 */
export function progressDays(
  reviews: readonly ReviewEntry[],
  today: string,
  days: number,
): ProgressDay[] {
  const dayList = windowDays(today, days);
  if (!dayList.length) return [];

  const rows: ProgressDay[] = dayList.map((day) => ({
    day,
    reviews: 0,
    correct: 0,
    accuracy: 0,
    newCards: 0,
    lapses: 0,
    minutes: 0,
    deltaS: 0,
    rating: { again: 0, hard: 0, good: 0, easy: 0 },
  }));
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const seconds = new Map<string, number>();
  const previous = new Map<string, number>();

  for (const entry of ordered(reviews)) {
    const row = byDay.get(entry.day);
    if (row) {
      row.reviews += 1;
      if (entry.rating >= 3) row.correct += 1;
      if (entry.stateBefore === "new") row.newCards += 1;
      if (entry.rating === 1) row.lapses += 1;
      if (entry.rating === 1) row.rating.again += 1;
      else if (entry.rating === 2) row.rating.hard += 1;
      else if (entry.rating === 3) row.rating.good += 1;
      else if (entry.rating === 4) row.rating.easy += 1;

      const ms = Number(entry.durationMs);
      if (Number.isFinite(ms)) {
        const capped = Math.min(MAX_ANSWER_SECONDS, Math.max(0, ms / 1000));
        seconds.set(entry.day, (seconds.get(entry.day) ?? 0) + capped);
      }
    }

    const stability = Number(entry.stability);
    if (Number.isFinite(stability)) {
      const before = previous.get(entry.cardId) ?? 0;
      if (row && stability - before > 0) row.deltaS += stability - before;
      previous.set(entry.cardId, stability);
    }
  }

  for (const row of rows) {
    row.accuracy = row.reviews ? row.correct / row.reviews : 0;
    row.minutes = roundMinutes(seconds.get(row.day) ?? 0);
  }
  return rows;
}

/**
 * 累计巩固量与段位。
 *
 * 先回放窗口之前的历史得到 baseline（只加正向增量），再逐日累加窗口内的
 * 增量。段位用 domain.rankForConsolidation 判定，与游戏化面板共用同一套
 * 阈值，避免「进度页说青铜、成就页说白银」。
 */
export function cumulativeConsolidation(
  reviews: readonly ReviewEntry[],
  today: string,
  days: number,
): CumulativePoint[] {
  const dayList = windowDays(today, days);
  if (!dayList.length) return [];
  const start = dayList[0];

  const gains = new Map<string, number>();
  const previous = new Map<string, number>();
  let baseline = 0;

  for (const entry of ordered(reviews)) {
    const stability = Number(entry.stability);
    const before = previous.get(entry.cardId) ?? 0;
    let gain = 0;
    if (Number.isFinite(stability)) {
      gain = stability - before;
      previous.set(entry.cardId, stability);
    }
    if (!(gain > 0) || !isDay(entry.day)) continue;
    if (entry.day < start) baseline += gain;
    else if (entry.day <= today) gains.set(entry.day, (gains.get(entry.day) ?? 0) + gain);
  }

  let total = baseline;
  return dayList.map((day) => {
    total += gains.get(day) ?? 0;
    const rank = rankForConsolidation(total);
    return { day, consolidated: total, rank: rank.title, rankIndex: rank.index };
  });
}

/** 预测记忆率落在哪个桶；predicted 被夹进 [0,1]，1 落在最后一桶。 */
function calibrationIndex(predicted: number): number {
  const value = Math.max(0, Math.min(1, predicted));
  for (let index = 0; index < CALIBRATION_EDGES.length - 1; index += 1) {
    if (value >= CALIBRATION_EDGES[index] && value < CALIBRATION_EDGES[index + 1]) return index;
  }
  return CALIBRATION_EDGES.length - 2;
}

/**
 * 记忆率校准：把「当时预测会记住」和「实际答对」放进同一个桶比较。
 *
 * 只统计真正的复习：stateBefore !== "new"、elapsedDays > 0、stability > 0，
 * 并且必须有「上一次 stability」作为 prior。没有 prior 的第一次复习无法
 * 预测，跳过而不是编一个 0.9。
 *
 * prior 按 cardId 从整份日志回放；new 卡的第一条记录虽然不参与校准，但它
 * 写下的 stability 会成为下一次复习的 prior。空桶也会返回，predicted 取桶
 * 中点，方便图表画出完整的五段。
 */
export function retentionCalibration(reviews: readonly ReviewEntry[]): CalibrationBin[] {
  const accumulators = CALIBRATION_EDGES.slice(0, -1).map((low, index) => ({
    low,
    high: CALIBRATION_EDGES[index + 1],
    predictedSum: 0,
    correct: 0,
    samples: 0,
  }));
  const previous = new Map<string, number>();

  for (const entry of ordered(reviews)) {
    const prior = previous.get(entry.cardId);
    const stability = Number(entry.stability);
    const elapsed = Number(entry.elapsedDays);
    const eligible =
      prior !== undefined &&
      prior > 0 &&
      entry.stateBefore !== "new" &&
      Number.isFinite(elapsed) &&
      elapsed > 0 &&
      Number.isFinite(stability) &&
      stability > 0;

    if (eligible) {
      const predicted = retrievability(elapsed, prior);
      if (Number.isFinite(predicted)) {
        const bin = accumulators[calibrationIndex(predicted)];
        bin.predictedSum += predicted;
        bin.samples += 1;
        if (entry.rating >= 3) bin.correct += 1;
      }
    }

    // 无论这条记录是否参与校准，只要它写入了有效 stability，就更新 prior。
    if (Number.isFinite(stability)) previous.set(entry.cardId, stability);
  }

  return accumulators.map((bin, index) => ({
    predicted: bin.samples ? bin.predictedSum / bin.samples : (bin.low + bin.high) / 2,
    observed: bin.samples ? bin.correct / bin.samples : 0,
    samples: bin.samples,
    label: CALIBRATION_LABELS[index],
  }));
}

/**
 * 每个节点「每天结束时的中位稳定度 + 样本数」。
 *
 * * 卡片归属用 nodeForDeck 的最长前缀匹配；一张卡只会属于一个节点，
 *   所以父节点不会把子节点的卡重复算进自己的样本；
 * * 从整份日志按时间回放，窗口开始前已经复习过的卡在第一天就有快照；
 * * 某天没有新复习时沿用上一状态（carry forward）；
 * * 从没被复习过的卡不进入 sample；没有任何数据的节点返回 0/0。
 */
export function nodeHistory(
  domain: DomainSpec,
  reviews: readonly ReviewEntry[],
  cards: readonly Card[],
  today: string,
  days: number,
): Record<string, NodeHistoryPoint[]> {
  const out: Record<string, NodeHistoryPoint[]> = {};
  if (!domain || !Array.isArray(domain.nodes)) return out;
  const nodes = domain.nodes.filter((node) => node && typeof node.id === "string");
  for (const node of nodes) out[node.id] = [];
  const dayList = windowDays(today, days);
  if (!dayList.length) return out;

  const cardNode = new Map<string, string>();
  const nodeCards = new Map<string, string[]>();
  for (const node of nodes) nodeCards.set(node.id, []);

  const addCard = (cardId: string, deck: string): void => {
    if (!cardId || cardNode.has(cardId)) return;
    const node = nodeForDeck(domain, deck);
    if (!node) return;
    cardNode.set(cardId, node.id);
    nodeCards.get(node.id)?.push(cardId);
  };

  for (const card of cards ?? []) {
    if (!card || typeof card.id !== "string" || typeof card.deck !== "string") continue;
    addCard(card.id, card.deck);
  }

  // 卡片清单可能不完整（例如调用方只传了当前牌组）。日志里的 deck 是同一
  // 份数据写下的兜底：只有前面没认出归属的卡才会走这一条。
  const deckByCard = new Map<string, string>();
  const sorted = ordered(reviews);
  for (const entry of sorted) {
    if (!entry.cardId || deckByCard.has(entry.cardId)) continue;
    if (typeof entry.deck === "string" && entry.deck) deckByCard.set(entry.cardId, entry.deck);
  }
  for (const [cardId, deck] of deckByCard) addCard(cardId, deck);

  const latest = new Map<string, number>();
  const reviewed = new Set<string>();
  let pointer = 0;

  for (const day of dayList) {
    while (pointer < sorted.length) {
      const entry = sorted[pointer];
      if (!isDay(entry.day)) {
        pointer += 1;
        continue;
      }
      if (entry.day > day) break;
      pointer += 1;
      if (!cardNode.has(entry.cardId)) continue;
      const stability = Number(entry.stability);
      if (Number.isFinite(stability)) latest.set(entry.cardId, stability);
      reviewed.add(entry.cardId);
    }

    for (const node of nodes) {
      const ids = nodeCards.get(node.id) ?? [];
      const values: number[] = [];
      for (const id of ids) {
        if (reviewed.has(id)) values.push(latest.get(id) ?? 0);
      }
      out[node.id].push({ day, stability: median(values), sample: values.length });
    }
  }

  return out;
}

/**
 * 未来几天的复习负载，按区域拆分。
 *
 * * dueDayKey 把 ISO 时刻换算成本地民用日；直接截前 10 个字符会在午夜
 *   前后把卡片放进错误的日期；
 * * 逾期的卡全部计入 day0（今天），因为它们是今天就该处理的存量；
 * * 未知牌组归入「未分组」，这样总负载永远等于 total，不会凭空少一张卡；
 * * 暂停与孤立卡片不产生负载。
 */
export function workloadForecast(
  cards: readonly Card[],
  domain: DomainSpec,
  today: string,
  days: number,
): WorkloadDay[] {
  if (!isDay(today)) return [];
  const count = clampDays(days);
  const dayList: string[] = [];
  for (let offset = 0; offset < count; offset += 1) dayList.push(shiftDay(today, offset));

  const rows: WorkloadDay[] = dayList.map((day) => ({ day, total: 0, byRegion: {} }));
  const indexByDay = new Map(dayList.map((day, index) => [day, index]));
  const spec = domain && Array.isArray(domain.nodes) ? domain : null;

  for (const card of cards ?? []) {
    if (!card || card.suspended || card.orphaned) continue;
    if (typeof card.due !== "string") continue;
    const dueDay = dueDayKey(card.due);
    if (!dueDay) continue;

    let key: string;
    if (dueDay <= today) key = dayList[0];
    else if (indexByDay.has(dueDay)) key = dueDay;
    else continue;

    const deck = typeof card.deck === "string" ? card.deck : "";
    const node = spec ? nodeForDeck(spec, deck) : null;
    const region = node && typeof node.region === "string" && node.region.trim()
      ? node.region
      : UNGROUPED_REGION;

    const row = rows[indexByDay.get(key) ?? 0];
    row.total += 1;
    row.byRegion[region] = (row.byRegion[region] ?? 0) + 1;
  }

  return rows;
}

/**
 * 7×6 的时段热力网格（周几 × 4 小时桶）。
 *
 * 即使没有记录也返回完整 42 个格子（全 0），调用方不用自己补空位；
 * dayOfWeek 用本地时区的 getDay()，与 clock.weekdayIndex 的 0=周日一致。
 */
export function timeOfDayGrid(
  reviews: readonly ReviewEntry[],
  today: string,
  days: number,
): TimeGrid[] {
  const grid: TimeGrid[] = [];
  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    for (let bucket = 0; bucket < 6; bucket += 1) {
      grid.push({ dayOfWeek, bucket, count: 0 });
    }
  }
  if (!isDay(today)) return grid;

  const start = rangeStart(today, days);
  for (const entry of reviews ?? []) {
    if (!entry || entry.undone || entry.practice) continue;
    if (!isDay(entry.day) || entry.day < start || entry.day > today) continue;
    const moment = Date.parse(entry.reviewedAt);
    if (!Number.isFinite(moment)) continue;
    const date = new Date(moment);
    const dayOfWeek = date.getDay();
    const hour = date.getHours();
    if (!Number.isFinite(hour) || hour < 0 || hour > 23) continue;
    const bucket = Math.min(5, Math.floor(hour / 4));
    const index = dayOfWeek * 6 + bucket;
    const cell = grid[index];
    if (cell) cell.count += 1;
  }
  return grid;
}

/**
 * 段位跨越事件。
 *
 * 只看窗口内每天的累计巩固量；如果一天跨过多个段位，会按低到高补出每一个
 * 事件（同一天），但每个段位最多出现一次。窗口开始前已经达到的段位不会
 * 重复记录，所以事件列表的第一条一定是窗口内新越过的段位。
 */
export function milestones(
  reviews: readonly ReviewEntry[],
  today: string,
  days: number,
): MilestoneEvent[] {
  const dayList = windowDays(today, days);
  if (!dayList.length) return [];
  const start = dayList[0];

  const gains = new Map<string, number>();
  const previous = new Map<string, number>();
  let baseline = 0;

  for (const entry of ordered(reviews)) {
    const stability = Number(entry.stability);
    const before = previous.get(entry.cardId) ?? 0;
    let gain = 0;
    if (Number.isFinite(stability)) {
      gain = stability - before;
      previous.set(entry.cardId, stability);
    }
    if (!(gain > 0) || !isDay(entry.day)) continue;
    if (entry.day < start) baseline += gain;
    else if (entry.day <= today) gains.set(entry.day, (gains.get(entry.day) ?? 0) + gain);
  }

  let total = baseline;
  let lastIndex = rankForConsolidation(total).index;
  const events: MilestoneEvent[] = [];
  for (const day of dayList) {
    total += gains.get(day) ?? 0;
    const rank = rankForConsolidation(total);
    while (lastIndex < rank.index) {
      lastIndex += 1;
      events.push({ day, label: RANKS[lastIndex]?.title ?? rank.title, kind: "rank" });
    }
  }
  return events;
}

/**
 * 窗口起点：today 往前 days-1 天。
 *
 * days 被夹在 1..3650；today 非法时原样返回，让调用方自己决定怎么处理，
 * 这里绝不抛 RangeError（shiftDay 对非法日期会抛）。
 */
export function rangeStart(today: string, days: number): string {
  const count = clampDays(days);
  if (!isDay(today)) return today;
  return shiftDay(today, -(count - 1));
}
