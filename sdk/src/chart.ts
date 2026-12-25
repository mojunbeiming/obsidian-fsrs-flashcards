/**
 * Geometry for the domain charts.
 *
 * Pure functions only: no DOM, no Obsidian, no theme. The renderer decides how
 * a value looks; this module decides where it goes. That keeps every chart
 * reproducible from the data alone and testable without a browser.
 */
import type { DomainNode } from "./domain";
import type { GameReview } from "./game";
import { dayOfInstant, isDay } from "./clock";
import { dueInstant } from "./fsrs";

export const TERRAIN_MAX_DAYS = 40;
export const TERRAIN_TICKS = [1, 7, 30] as const;

export interface TerrainLive {
  key: string;
  /** Normalized 0..1 position inside the plot area. */
  x: number;
  y: number;
  total: number;
  stability: number;
  availability: number;
  status: string;
}

export interface TerrainSplit {
  live: TerrainLive[];
  /** Nodes with no review history: S=0 and R=0 by definition. */
  unexplored: number;
}

/** Log position of a stability value; 0 is the origin (no study yet). */
export function logScale(value: number, maxValue: number = TERRAIN_MAX_DAYS): number {
  const max = Math.max(1, maxValue);
  const ratio = Math.log1p(Math.max(0, value)) / Math.log1p(max);
  return Math.max(0, Math.min(1, ratio));
}

/**
 * Nodes with any study history are placed by (S, R). Nodes without history all
 * share S=0 and R=0, so spreading them would invent a difference that does not
 * exist; they are counted instead and drawn as one cluster by the renderer.
 */
export function terrainSplit(nodes: readonly DomainNode[]): TerrainSplit {
  const live: TerrainLive[] = [];
  let unexplored = 0;
  for (const node of nodes) {
    if (node.sample === 0 || node.stability <= 0) {
      unexplored += 1;
      continue;
    }
    live.push({
      key: node.deck,
      x: logScale(node.stability),
      y: Math.max(0, Math.min(1, node.availability)),
      total: node.total,
      stability: node.stability,
      availability: node.availability,
      status: node.status,
    });
  }
  return { live, unexplored };
}

/** Deterministic grid positions for the unexplored cluster, relative to its origin. */
export function clusterDots(count: number, columns = 6, spacing = 13): { x: number; y: number }[] {
  const dots: { x: number; y: number }[] = [];
  for (let index = 0; index < Math.max(0, count); index += 1) {
    dots.push({ x: (index % columns) * spacing, y: Math.floor(index / columns) * spacing });
  }
  return dots;
}

export interface DayPoint {
  day: string;
  reviews: number;
  correct: number;
  accuracy: number;
  deltaS: number;
}

/** Civil day arithmetic; no timezone library, no local-time surprises. */
export function shiftDay(day: string, deltaDays: number): string {
  const stamp = Date.parse(day + "T00:00:00.000Z");
  const next = new Date(stamp + deltaDays * 24 * 60 * 60 * 1000);
  return next.toISOString().slice(0, 10);
}

/**
 * Per-day totals for the last 'days' days ending at 'today'. Consolidation is
 * the sum of positive stability gains, which is the same rule the rank uses.
 */
export function daySeries(
  reviews: readonly GameReview[],
  today: string,
  days = 14,
): DayPoint[] {
  const window: DayPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    window.push({ day: shiftDay(today, -offset), reviews: 0, correct: 0, accuracy: 0, deltaS: 0 });
  }
  const byDay = new Map(window.map((point) => [point.day, point]));
  const previous = new Map<string, number>();
  for (const review of reviews) {
    if (review.undone || review.practice) continue;
    const point = byDay.get(review.day);
    const before = previous.get(review.cardId) ?? 0;
    const gain = review.stability - before;
    if (point) {
      point.reviews += 1;
      if (review.rating >= 3) point.correct += 1;
      if (gain > 0) point.deltaS += gain;
    }
    previous.set(review.cardId, review.stability);
  }
  for (const point of window) {
    point.accuracy = point.reviews ? point.correct / point.reviews : 0;
  }
  return window;
}

export interface StatusBuckets {
  fog: number;
  exploring: number;
  solid: number;
  autonomous: number;
}

export function statusBuckets(nodes: readonly DomainNode[]): StatusBuckets {
  const buckets: StatusBuckets = { fog: 0, exploring: 0, solid: 0, autonomous: 0 };
  for (const node of nodes) {
    // An unknown status must not produce NaN or a prototype lookup; it is
    // unknown knowledge, so it belongs in the fog bucket.
    switch (node.status) {
      case "exploring": buckets.exploring += 1; break;
      case "solid": buckets.solid += 1; break;
      case "autonomous": buckets.autonomous += 1; break;
      default: buckets.fog += 1;
    }
  }
  return buckets;
}

/** Dash geometry for a progress ring: the visible arc and the remainder. */
export function ringDash(ratio: number, circumference: number): { dash: number; gap: number } {
  const clamped = Math.max(0, Math.min(1, ratio));
  const dash = circumference * clamped;
  return { dash, gap: Math.max(0, circumference - dash) };
}

/** Normalized widths for a stacked bar; empty input yields no segments. */
export function stackedWidths(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, value) => sum + Math.max(0, value), 0);
  if (total <= 0) return counts.map(() => 0);
  return counts.map((value) => Math.max(0, value) / total);
}

/** Day labels for a bar chart: MM-DD, or the day-of-month when space is tight. */
export function dayLabel(day: string, compact: boolean): string {
  return compact ? day.slice(8) : day.slice(5);
}

export interface RadarInput {
  label: string;
  value: number;
}

export interface RadarAxis {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  labelX: number;
  labelY: number;
  label: string;
}

export interface RadarGeometry {
  axes: RadarAxis[];
  rings: string[];
  polygon: string;
  points: { x: number; y: number; value: number }[];
}

/** Polygon geometry for a radar chart; values are 0..1 and start at the top. */
export function radarGeometry(values: readonly RadarInput[], cx: number, cy: number, radius: number): RadarGeometry {
  const count = values.length;
  const angleAt = (index: number): number => (-Math.PI / 2) + (index * 2 * Math.PI) / Math.max(1, count);
  const at = (index: number, ratio: number): { x: number; y: number } => ({
    x: cx + Math.cos(angleAt(index)) * radius * ratio,
    y: cy + Math.sin(angleAt(index)) * radius * ratio,
  });
  const polygonAt = (ratio: number): string =>
    values.map((_, index) => { const point = at(index, ratio); return point.x.toFixed(1) + "," + point.y.toFixed(1); }).join(" ");
  const axes = values.map((entry, index) => {
    const end = at(index, 1);
    const labelPoint = at(index, 1.17);
    return {
      x1: cx, y1: cy, x2: end.x, y2: end.y,
      labelX: labelPoint.x, labelY: labelPoint.y,
      label: entry.label,
    };
  });
  const points = values.map((entry, index) => {
    const point = at(index, Math.max(0, Math.min(1, entry.value)));
    return { x: point.x, y: point.y, value: entry.value };
  });
  return {
    axes,
    rings: [0.25, 0.5, 0.75, 1].map(polygonAt),
    polygon: points.map((point) => point.x.toFixed(1) + "," + point.y.toFixed(1)).join(" "),
    points,
  };
}

export interface HistogramBucket {
  label: string;
  count: number;
  /** Index into the bucket list; the renderer uses it for delay. */
  index: number;
}

/** Cards grouped by current stability: the shape of what has been learned. */
export function stabilityHistogram(cards: readonly { stability: number }[]): HistogramBucket[] {
  const edges = [0, 1, 3, 7, 15, 30, Infinity];
  const labels = ["<1 天", "1-3", "3-7", "7-15", "15-30", "30+"];
  const counts = new Array(edges.length - 1).fill(0);
  for (const card of cards) {
    const value = Math.max(0, card.stability);
    for (let index = 0; index < counts.length; index += 1) {
      if (value >= edges[index] && value < edges[index + 1]) {
        counts[index] += 1;
        break;
      }
    }
  }
  return labels.map((label, index) => ({ label, count: counts[index], index }));
}

export interface DuePoint {
  day: string;
  count: number;
}

/** Cards falling due on each of the next days; overdue cards count on day 0. */
export function forecastDue(
  cards: readonly { due: string; suspended?: boolean }[],
  today: string,
  days = 7,
): DuePoint[] {
  const out: DuePoint[] = [];
  const dayKeys = Array.from({ length: days }, (_, index) => shiftDay(today, index));
  const counts = new Map(dayKeys.map((day) => [day, 0]));
  for (const card of cards) {
    if (card.suspended) continue;
    const key = dueDayKey(card.due);
    if (!key) continue;
    if (key <= today) counts.set(dayKeys[0], (counts.get(dayKeys[0]) ?? 0) + 1);
    else if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const day of dayKeys) out.push({ day, count: counts.get(day) ?? 0 });
  return out;
}

/** YYYY-MM-DD for a day card or an ISO instant, in local time. */
export function dueDayKey(due: string): string | null {
  if (!due) return null;
  // A civil day means what it says. An ISO instant is an instant: its civil day
  // is the local one, not the first ten characters of the UTC string. Reading
  // the slice directly put a card due at 04:30 tomorrow into today.
  if (isDay(due)) return due;
  const instant = dueInstant(due);
  return instant === null ? null : dayOfInstant(instant);
}

export interface HeatCell {
  day: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

/** Eight weeks of daily review counts, aligned to Sunday, ending this week. */
export function heatmapWeeks(
  reviews: readonly { day: string; undone?: boolean; practice?: boolean }[],
  today: string,
  weeks = 8,
): HeatCell[][] {
  const counts = new Map<string, number>();
  for (const review of reviews) {
    if (review.undone || review.practice) continue;
    counts.set(review.day, (counts.get(review.day) ?? 0) + 1);
  }
  const end = new Date(today + "T00:00:00");
  if (!Number.isFinite(end.getTime())) return [];
  const endWeekStart = shiftDay(today, -end.getDay());
  const first = shiftDay(endWeekStart, -(weeks - 1) * 7);
  const out: HeatCell[][] = [];
  for (let week = 0; week < weeks; week += 1) {
    const cells: HeatCell[] = [];
    for (let day = 0; day < 7; day += 1) {
      const key = shiftDay(first, week * 7 + day);
      const count = counts.get(key) ?? 0;
      cells.push({ day: key, count, level: heatLevel(count) });
    }
    out.push(cells);
  }
  return out;
}

export function heatLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count < 10) return 1;
  if (count < 25) return 2;
  if (count < 50) return 3;
  return 4;
}

/** Rounded axis ticks from 0 to at least max. */
export function niceTicks(max: number, count = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0];
  const rough = max / Math.max(1, count);
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((value) => value >= rough) ?? power * 10;
  if (!(step > 0) || !Number.isFinite(step)) return [0];
  const ticks: number[] = [];
  for (let value = 0; value < max + step; value += step) ticks.push(Number(value.toFixed(6)));
  return ticks;
}

/** A filled area under a polyline, for gradient backgrounds. */
export function areaPath(points: readonly { x: number; y: number }[], baseY: number): string {
  if (!points.length) return "";
  const first = points[0];
  const last = points[points.length - 1];
  const line = points.map((point) => point.x.toFixed(1) + "," + point.y.toFixed(1)).join(" ");
  return "M " + first.x.toFixed(1) + " " + baseY.toFixed(1) + " L " + line + " L " + last.x.toFixed(1) + " " + baseY.toFixed(1) + " Z";
}

/** Index of the sample nearest an x position, for a crosshair. */
export function nearestIndex(xs: readonly number[], x: number): number {
  if (!xs.length) return -1;
  let best = 0;
  let distance = Infinity;
  xs.forEach((value, index) => {
    const gap = Math.abs(value - x);
    if (gap < distance) { distance = gap; best = index; }
  });
  return best;
}

export interface DayDetail {
  day: string;
  reviews: number;
  correct: number;
  accuracy: number;
  cards: number;
}

/** One day's review volume, accuracy and distinct cards. */
export function dayDetail(reviews: readonly { day: string; cardId?: string; rating?: number; undone?: boolean; practice?: boolean }[], day: string): DayDetail {
  let count = 0;
  let correct = 0;
  const cards = new Set<string>();
  for (const review of reviews) {
    if (review.day !== day || review.undone || review.practice) continue;
    count += 1;
    if ((review.rating ?? 0) >= 3) correct += 1;
    if (review.cardId) cards.add(review.cardId);
  }
  return { day, reviews: count, correct, accuracy: count ? correct / count : 0, cards: cards.size };
}

/** Absolute change, for KPI deltas; null when the previous window is empty. */
export function deltaBetween(current: number, previous: number | null): number | null {
  if (previous === null || !Number.isFinite(previous)) return null;
  return current - previous;
}
