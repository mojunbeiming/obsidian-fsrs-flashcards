/**
 * The statistics screen: what was done, and whether it is sticking.
 *
 * The home page answers "what should I do now"; this page answers "is this
 * working". Both read the same series from the server, so a number here can
 * never disagree with the smaller version on the dashboard. The page leads with
 * one sentence built from the range, then the evidence behind it: four numbers,
 * the trend, then distribution.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebDayPoint, WebStats } from "../../protocol";
import { session } from "../store";
import { accuracyLine, distribution, forecastBars, heatmap } from "../charts";
import { el } from "../ui/dom";
import { num, percent } from "../ui/format";
import { emptyState, pageHeader, section, segmented } from "../ui/page";

type Range = "7" | "14" | "30";

const RANGE_LABEL: Record<Range, string> = { "7": "7 天", "14": "14 天", "30": "30 天" };

export async function statsPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const initial = context.params.get("range");
  let range: Range = initial === "7" || initial === "30" ? initial : "14";
  let data: WebStats | null = null;
  let error: string | null = null;

  const host = el("div", "page page-stats");
  const headHost = el("div", "page-head-host");
  const bodyHost = el("div", "page-body");
  host.appendChild(headHost);
  host.appendChild(bodyHost);

  function fail(caught: unknown): void {
    if (caught instanceof OfflineError) {
      session.online = false;
      error = "连不上电脑，统计需要服务器算。";
    } else if (caught instanceof ApiError) {
      error = caught.message;
    } else {
      error = "统计加载失败。";
    }
  }

  function load(): void {
    data = null;
    error = null;
    headHost.replaceChildren(pageHeader({ title: "统计", eyebrow: "近 " + RANGE_LABEL[range], subtitle: "数据来自这份 vault 的复习记录" }));
    bodyHost.replaceChildren(el("p", "muted", "载入中…"));
    void (async () => {
      try {
        data = await api.stats(Number(range), 12);
        session.online = true;
      } catch (caught) {
        fail(caught);
      }
      render();
    })();
  }

  function render(): void {
    headHost.replaceChildren(pageHeader({
      title: "统计",
      eyebrow: "近 " + RANGE_LABEL[range],
      subtitle: "数据来自这份 vault 的复习记录",
      meta: data ? dateRange(data.series) : undefined,
    }));
    bodyHost.replaceChildren();

    if (error) {
      const card = el("div", "card notice notice-warn");
      card.appendChild(el("p", "notice-text", error));
      bodyHost.appendChild(card);
      return;
    }
    if (!data) return;

    const stats = data;
    if (!stats.facts) {
      bodyHost.appendChild(emptyState(
        "spark",
        "还没有足够的记录",
        "答几张卡之后，这里会出现正确率、连续天数与稳定性分布。",
      ));
      return;
    }

    const totals = rangeTotals(stats.series);
    const stabilityTotal = stats.stability.reduce((sum, bucket) => sum + bucket.count, 0);
    const solid = (stats.stability[4]?.count ?? 0) + (stats.stability[5]?.count ?? 0);

    bodyHost.appendChild(verdict(stats, totals));
    bodyHost.appendChild(kpiRow(totals, solid, stabilityTotal));

    const trend = section("答题趋势", segmented<Range>(
      (["7", "14", "30"] as Range[]).map((value) => ({ value, label: RANGE_LABEL[value] })),
      range,
      (value) => {
        range = value;
        load();
      },
    ), "section-trend");
    trend.appendChild(accuracyLine(stats.series));
    const axis = el("div", "line-axis");
    axis.appendChild(el("span", "", stats.series.length ? shortDay(stats.series[0].day) : ""));
    axis.appendChild(el("span", "", "正确率"));
    axis.appendChild(el("span", "", stats.series.length ? shortDay(stats.series[stats.series.length - 1].day) : ""));
    trend.appendChild(axis);
    trend.appendChild(el("p", "section-note", totals.reviews
      ? "这 " + RANGE_LABEL[range] + "共 " + num(totals.reviews) + " 张，平均每天 " + (totals.reviews / stats.series.length).toFixed(1) + " 张。"
      : "这段时间还没有作答记录。"));
    bodyHost.appendChild(trend);

    const grid = el("div", "stats-grid");
    const heat = section("复习热力图", el("span", "muted small", "每列一周"));
    heat.appendChild(heatmap(stats.heat));
    const legend = el("div", "heat-legend");
    legend.appendChild(el("span", "muted small", "少"));
    for (let level = 0; level <= 4; level += 1) {
      const box = el("span", "heat-cell");
      box.dataset.level = String(level);
      legend.appendChild(box);
    }
    legend.appendChild(el("span", "muted small", "多"));
    heat.appendChild(legend);
    grid.appendChild(heat);

    const dist = section("稳定性分布", el("span", "muted small", "按记忆强度分桶"));
    dist.appendChild(distribution(stats.stability.map((bucket) => ({ label: bucket.label, count: bucket.count }))));
    grid.appendChild(dist);

    const forecast = section("未来 7 天到期", el("span", "muted small", "提前知道哪天忙"));
    forecast.appendChild(forecastBars(stats.forecast, ""));
    grid.appendChild(forecast);

    const buckets = section("记忆状态", el("span", "muted small", "卡片处在哪一段"));
    buckets.appendChild(statusBuckets(stats));
    grid.appendChild(buckets);

    bodyHost.appendChild(grid);
  }

  /**
   * One sentence about the range. It names the period, the volume and the
   * accuracy, then drops to whatever the person would want to know next: the
   * best day, or the fact that the range is still empty.
   */
  function verdict(stats: WebStats, totals: { reviews: number; accuracy: number; best: WebDayPoint | null }): HTMLElement {
    const card = el("section", "card stats-lead");
    const facts = stats.facts;
    if (!facts) return card;
    const period = "近 " + RANGE_LABEL[range];

    const lead = el("p", "stats-lead-line");
    if (totals.reviews === 0) {
      lead.textContent = period + "还没有作答记录。";
    } else {
      lead.appendChild(document.createTextNode(period + "答了 "));
      lead.appendChild(el("b", "", num(totals.reviews)));
      lead.appendChild(document.createTextNode(" 张，正确率 "));
      lead.appendChild(el("b", "", percent(totals.accuracy)));
      lead.appendChild(document.createTextNode("。"));
    }
    card.appendChild(lead);

    const lines: string[] = [];
    if (totals.best) {
      lines.push("最勤的一天是 " + shortDay(totals.best.day) + "，做了 " + num(totals.best.reviews) + " 张。");
    }
    if (facts.streak > 0) lines.push("已经连续 " + facts.streak + " 天有记录。");
    if (facts.accuracy50Count > 0) {
      lines.push("最近 " + num(facts.accuracy50Count) + " 张的正确率是 " + percent(facts.accuracy50) + "。");
    }
    if (lines.length) {
      const list = el("ul", "stats-lines");
      for (const line of lines) list.appendChild(el("li", "", line));
      card.appendChild(list);
    }
    return card;
  }

  function kpiRow(
    totals: { reviews: number; accuracy: number; best: WebDayPoint | null },
    solid: number,
    stabilityTotal: number,
  ): HTMLElement {
    const row = el("div", "kpi-row");
    const add = (value: string, label: string, hint: string, tone?: string): void => {
      const cell = el("div", "kpi" + (tone ? " " + tone : ""));
      cell.appendChild(el("span", "kpi-value", value));
      cell.appendChild(el("span", "kpi-label", label));
      cell.appendChild(el("span", "kpi-hint", hint));
      row.appendChild(cell);
    };
    const perDay = totals.reviews / Math.max(1, rangeDays(range));
    add(num(totals.reviews), "作答合计", "日均 " + perDay.toFixed(1) + " 张");
    add(totals.reviews ? percent(totals.accuracy) : "—", "平均正确率", totals.reviews ? "这 " + RANGE_LABEL[range] + "的加权值" : "还没有样本");
    add(totals.best ? shortDay(totals.best.day) : "—", "最勤的一天", totals.best ? num(totals.best.reviews) + " 张" : "还没有记录");
    add(stabilityTotal && solid ? sharePercent(solid / stabilityTotal) : "—", "稳固卡占比", "稳定性 ≥ 15 天 · " + num(stabilityTotal) + " 张");
    return row;
  }

  function statusBuckets(stats: WebStats): HTMLElement {
    const total = stats.buckets.fog + stats.buckets.exploring + stats.buckets.solid + stats.buckets.autonomous;
    const wrap = el("div", "status-buckets");
    for (const [key, label] of [["fog", "迷雾"], ["exploring", "探索"], ["solid", "稳固"], ["autonomous", "自主"]] as const) {
      const cell = el("div", "status-cell status-" + key);
      cell.appendChild(el("span", "status-value", String(stats.buckets[key])));
      cell.appendChild(el("span", "status-label", total ? label + " · " + percent(stats.buckets[key] / total) : label));
      wrap.appendChild(cell);
    }
    return wrap;
  }

  load();

  // Re-render on reconnect: the stats page is the one most likely to be opened
  // right after the phone regains signal.
  window.addEventListener("online", () => {
    if (!data) load();
  });

  return host;
}

/**
 * A share that is honestly small: "0%" for 1 of 709 cards reads like a bug, so
 * anything under 1% keeps one decimal.
 */
function sharePercent(value: number): string {
  if (value <= 0) return "—";
  return value < 0.01 ? (value * 100).toFixed(1) + "%" : percent(value);
}

/** Sum and weighted accuracy over the returned days (zero days included). */
function rangeTotals(series: WebDayPoint[]): { reviews: number; accuracy: number; best: WebDayPoint | null } {
  let reviews = 0;
  let correct = 0;
  let best: WebDayPoint | null = null;
  for (const point of series) {
    reviews += point.reviews;
    correct += point.reviews * point.accuracy;
    if (point.reviews > 0 && (!best || point.reviews > best.reviews)) best = point;
  }
  return { reviews, accuracy: reviews ? correct / reviews : 0, best };
}

function rangeDays(range: Range): number {
  return Number(range);
}

/** "11-19" — the year is noise on a range of days. */
function shortDay(day: string): string {
  const parts = day.split("-");
  return parts.length >= 3 ? parts[1] + "-" + parts[2] : day;
}

function dateRange(series: WebDayPoint[]): string {
  if (!series.length) return "";
  const first = series[0];
  const last = series[series.length - 1];
  return shortDay(first.day) + " – " + shortDay(last.day);
}
