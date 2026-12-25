/**
 * The trends page: six readings of the same log, each answering a different
 * question. Chart geometry lives in sdk/src/chart.ts; this file arranges it.
 */
import { setIcon } from "obsidian";
import {
  dayDetail,
  daySeries,
  deltaBetween,
  forecastDue,
  heatmapWeeks,
  shiftDay,
  stabilityHistogram,
  statusBuckets,
} from "../sdk/src/chart";
import { deckMatchesPrefix, regionNodes, type DomainSpec } from "../sdk/src/domains";
import type { DomainNode } from "../sdk/src/domain";
import type SfcFlashcards from "./main";
import {
  barsSvg,
  forecastSvg,
  histogramSvg,
  lineSvg,
  radarSvg,
  regionBarSvg,
  terrainSvg,
} from "./charts";
import type { GameSnapshot } from "./gameRuntime";
import { animateNumber, drawLine, drawRadar, enterAll, growBars, growSegments, motionPausedNote, popCells, popPoints } from "./motion";
import { setTip } from "./chartTip";

function todayKey(): string {
  const now = new Date();
  return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
}

function sectionHead(panel: HTMLElement, icon: string, title: string, hint?: string): void {
  const head = panel.createDiv({ cls: "sfc-panel-head" });
  const glyph = head.createSpan({ cls: "sfc-ico" });
  setIcon(glyph, icon);
  head.createSpan({ cls: "sfc-panel-title", text: title });
  if (hint) head.createSpan({ cls: "sfc-muted sfc-small sfc-panel-hint", text: hint });
}

function regionMastery(snap: GameSnapshot, domain: DomainSpec, regionId: string): number {
  const readings = regionNodes(domain, regionId)
    .map((spec) => snap.nodes.find((node) => node.deck === spec.id))
    .filter((node): node is DomainNode => !!node);
  if (!readings.length) return 0;
  return readings.filter((node) => node.status === "solid" || node.status === "autonomous").length / readings.length;
}

export interface TrendsContext {
  plugin: SfcFlashcards;
  snap: GameSnapshot;
  domain: DomainSpec;
  open: (deck: string) => void;
  animate: boolean;
}

export function renderTrendsPage(root: HTMLElement, ctx: TrendsContext): void {
  const { plugin, snap, domain, open } = ctx;
  const reviews = plugin.game.reviews();
  const cards = plugin.store.allCards;
  const today = todayKey();
  const series = daySeries(reviews, today, 14);
  const facts = snap.facts;
  const animate = ctx.animate;
  const sections: HTMLElement[] = [];
  const counters: { element: HTMLElement; to: number; decimals: number; suffix: string }[] = [];

  const note = motionPausedNote(plugin.store.settings.motion);
  if (note) root.createDiv({ cls: "sfc-motion-note sfc-muted sfc-small", text: note });

  const sumGain = (rows: typeof series): number => rows.reduce((sum, point) => sum + point.deltaS, 0);
  const gain7 = sumGain(series.slice(-7));
  const gainPrev = sumGain(series.slice(0, 7));
  const gainDelta = deltaBetween(gain7, gainPrev);
  const due7 = forecastDue(cards, today, 7).reduce((sum, point) => sum + point.count, 0);

  const kpis = root.createDiv({ cls: "sfc-kpi-strip" });
  const kpi = (
    icon: string,
    value: string,
    label: string,
    extra: { numeric?: { to: number; decimals: number; suffix: string }; delta?: string; rows?: { label: string; value: string }[]; note?: string } = {},
  ): void => {
    const cell = kpis.createDiv({ cls: "sfc-kpi" });
    const glyph = cell.createSpan({ cls: "sfc-kpi-icon" });
    setIcon(glyph, icon);
    const valueEl = cell.createDiv({ cls: "sfc-kpi-value" });
    if (extra.numeric && animate) {
      valueEl.setText("0" + extra.numeric.suffix);
      counters.push({ element: valueEl, ...extra.numeric });
    } else {
      valueEl.setText(value);
    }
    cell.createDiv({ cls: "sfc-muted sfc-small sfc-kpi-label", text: label });
    if (extra.delta) cell.createDiv({ cls: "sfc-kpi-delta sfc-small", text: extra.delta });
    setTip(cell, { title: label, subtitle: value, rows: extra.rows ?? [], note: extra.note });
  };
  kpi("layers", facts.consolidation.toFixed(1) + " 天", "已巩固稳定度", {
    numeric: { to: facts.consolidation, decimals: 1, suffix: " 天" },
    delta: "近 7 天 +" + gain7.toFixed(1) + " 天" + (gainDelta === null ? "" : "（前 7 天 " + (gainDelta >= 0 ? "+" : "") + gainDelta.toFixed(1) + "）"),
    rows: [
      { label: "累计巩固", value: facts.consolidation.toFixed(1) + " 天" },
      { label: "近 7 天", value: "+" + gain7.toFixed(1) + " 天" },
      { label: "前 7 天", value: "+" + gainPrev.toFixed(1) + " 天" },
    ],
    note: "每次复习稳定度上升的部分计入，遗忘扣减不计负分。",
  });
  kpi(
    "activity",
    facts.accuracy50Count >= 5 ? Math.round(facts.accuracy50 * 100) + "%" : "—",
    "近 50 题正确率",
    {
      numeric: facts.accuracy50Count >= 5 ? { to: Math.round(facts.accuracy50 * 100), decimals: 0, suffix: "%" } : undefined,
      delta: "样本 " + facts.accuracy50Count + " 题",
      rows: [
        { label: "正确率", value: facts.accuracy50Count >= 5 ? Math.round(facts.accuracy50 * 100) + "%" : "样本不足" },
        { label: "样本", value: facts.accuracy50Count + " 题" },
      ],
      note: "只取最近 50 次作答；样本少于 5 题不显示百分比。",
    },
  );
  kpi("flame", facts.streak + " 天", "连续复习", {
    numeric: { to: facts.streak, decimals: 0, suffix: " 天" },
    delta: "近 7 天答题 " + sumGain(series.slice(-7)) + " 天巩固",
    rows: [
      { label: "连续", value: facts.streak + " 天" },
      { label: "今日答题", value: facts.todayReviews + " 题" },
      { label: "今日正确率", value: facts.todayReviews ? Math.round(facts.todayAccuracy * 100) + "%" : "—" },
    ],
  });
  kpi("calendar-clock", String(snap.dueToday), "今日到期", {
    numeric: { to: snap.dueToday, decimals: 0, suffix: "" },
    delta: "未来 7 天共 " + due7 + " 张",
    rows: [
      { label: "今日到期", value: snap.dueToday + " 张" },
      { label: "未来 7 天", value: due7 + " 张" },
    ],
    note: "逾期卡计入今天。",
  });

  const terrain = root.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(terrain);
  sectionHead(terrain, "map", "记忆地形", "圆面积 = 卡片数");
  terrain.appendChild(terrainSvg(snap.nodes, domain, (deck) => open(deck)));

  const grid = root.createDiv({ cls: "sfc-trends-grid" });

  const radar = grid.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(radar);
  sectionHead(radar, "radar", "区域均衡", "外圈 = 更稳固");
  if (domain.regions.length >= 3) {
    radar.appendChild(radarSvg(domain.regions.slice(0, 6).map((region) => ({
      label: region.name,
      value: regionMastery(snap, domain, region.id),
    }))));
    radar.createDiv({ cls: "sfc-muted sfc-small", text: "每个轴一个区域，值 = 该区域进入稳固或自治的节点占比；凹进去的角就是今天的短板。" });
  } else {
    radar.createDiv({ cls: "sfc-muted sfc-small", text: "区域少于 3 个，雷达图要在至少 3 个轴上才有意义。" });
  }

  const forecast = grid.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(forecast);
  sectionHead(forecast, "hourglass", "未来 7 天到期", "含逾期");
  const due = forecastDue(cards, today, 7);
  forecast.appendChild(forecastSvg(due));
  const busiest = due.reduce((top, point) => (point.count > top.count ? point : top), due[0]);
  forecast.createDiv({ cls: "sfc-muted sfc-small", text: "峰值 " + (busiest ? busiest.day.slice(5) + " · " + busiest.count + " 张" : "—") + "；逾期卡计入今天。" });

  const histogram = grid.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(histogram);
  sectionHead(histogram, "bar-chart-3", "稳定度分布", cards.length + " 张卡");
  histogram.appendChild(histogramSvg(stabilityHistogram(cards)));
  histogram.createDiv({ cls: "sfc-muted sfc-small", text: "看形状：如果都堆在 <1 天，说明新卡多、还没进入长期记忆。" });

  const consolidation = grid.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(consolidation);
  sectionHead(consolidation, "chart-column", "近 14 天巩固量");
  consolidation.appendChild(barsSvg(series));
  const total = series.reduce((sum, point) => sum + point.deltaS, 0);
  consolidation.createDiv({ cls: "sfc-muted sfc-small", text: "合计 +" + total.toFixed(0) + " 天；只画有记录的日子。" });

  const retention = grid.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(retention);
  sectionHead(retention, "activity", "近 14 天留存率");
  retention.appendChild(lineSvg(series));
  retention.createDiv({ cls: "sfc-muted sfc-small", text: "样本 ≥5 题才连线；虚线是 85% 的精准线。" });

  const heatPanel = root.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(heatPanel);
  sectionHead(heatPanel, "calendar-days", "复习日历", "近 8 周");
  const weeks = heatmapWeeks(reviews, today, 8);
  const heatScroll = heatPanel.createDiv({ cls: "sfc-heatmap-scroll" });
  const heat = heatScroll.createDiv({ cls: "sfc-heatmap" });
  weeks.forEach((week, weekIndex) => {
    const row = heat.createDiv({ cls: "sfc-heat-week" });
    week.forEach((cell, dayIndex) => {
      const block = row.createDiv({ cls: "sfc-heat-cell sfc-heat-level-" + cell.level });
      block.style.setProperty("--i", String(Math.min(20, weekIndex * 7 + dayIndex)));
      const stat = dayDetail(reviews, cell.day);
      setTip(block, {
        title: cell.day,
        subtitle: cell.count ? "复习 " + cell.count + " 题" : "当天没有复习",
        rows: [
          { label: "题量", value: stat.reviews + " 题" },
          { label: "正确率", value: stat.reviews ? Math.round(stat.accuracy * 100) + "%" : "—" },
          { label: "卡片", value: stat.cards + " 张" },
        ],
      });
    });
  });
  const heatLegend = heatPanel.createDiv({ cls: "sfc-heat-legend" });
  heatLegend.createSpan({ cls: "sfc-muted sfc-small", text: "少" });
  for (const level of [0, 1, 2, 3, 4]) heatLegend.createDiv({ cls: "sfc-heat-cell sfc-heat-level-" + level });
  heatLegend.createSpan({ cls: "sfc-muted sfc-small", text: "多" });
  heatPanel.createDiv({ cls: "sfc-muted sfc-small", text: "一格一天，从 0 到 50+ 题分五档；空格是真的没复习，不是缺失数据。" });

  const overview = root.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(overview);
  sectionHead(overview, "layers", "节点状态总览");
  for (const region of domain.regions) {
    const readings = regionNodes(domain, region.id)
      .map((spec) => snap.nodes.find((node) => node.deck === spec.id))
      .filter((node): node is DomainNode => !!node);
    const buckets = statusBuckets(readings);
    const row = overview.createDiv({ cls: "sfc-region-row" });
    row.createDiv({ cls: "sfc-region-name", text: region.name });
    row.appendChild(regionBarSvg(readings));
    row.createDiv({
      cls: "sfc-muted sfc-small",
      text: "雾 " + buckets.fog + " · 探索 " + buckets.exploring + " · 稳固 " + buckets.solid + " · 自治 " + buckets.autonomous,
    });
  }

  const tablePanel = root.createDiv({ cls: "sfc-panel sfc-fade-in" });
  sections.push(tablePanel);
  sectionHead(tablePanel, "table", "节点数据表", "点击列头排序");
  const tableControls = tablePanel.createDiv({ cls: "sfc-filter-row" });
  const regionSelect = tableControls.createEl("select", { cls: "dropdown", attr: { "aria-label": "按区域筛选" } });
  regionSelect.createEl("option", { text: "全部区域", value: "" });
  for (const region of domain.regions) regionSelect.createEl("option", { text: region.name, value: region.id });
  const tableSearch = tableControls.createEl("input", { cls: "sfc-input sfc-filter-search", attr: { type: "search", placeholder: "搜索节点或区域" } });

  const statusText = (status: string): string =>
    status === "solid" ? "稳固" : status === "autonomous" ? "自治" : status === "exploring" ? "探索中" : "迷雾";
  const accuracyOf = (node: DomainNode): number | null => {
    const spec = domain.nodes.find((entry) => entry.id === node.deck);
    if (!spec) return null;
    const from = shiftDay(today, -13);
    let total = 0;
    let correct = 0;
    for (const review of reviews) {
      if (review.undone || review.practice || review.day < from) continue;
      if (!spec.deckPrefixes.some((prefix) => deckMatchesPrefix(review.deck, prefix))) continue;
      total += 1;
      if (review.rating >= 3) correct += 1;
    }
    return total ? correct / total : null;
  };
  const tableRows = snap.nodes.map((node) => {
    const spec = domain.nodes.find((entry) => entry.id === node.deck);
    const region = domain.regions.find((entry) => entry.id === spec?.region);
    return {
      node,
      name: spec?.name ?? node.deck,
      region: region?.name ?? "—",
      regionId: spec?.region ?? "",
      deck: spec?.deckPrefixes[0] ?? "",
      accuracy: accuracyOf(node),
    };
  });
  type TableRow = (typeof tableRows)[number];
  type SortKey = "name" | "region" | "status" | "stability" | "availability" | "due" | "total" | "accuracy";
  let sortKey: SortKey = "stability";
  let sortDir = -1;
  const valueOf = (row: TableRow, key: SortKey): number | string => {
    if (key === "name") return row.name;
    if (key === "region") return row.region;
    if (key === "status") return row.node.status;
    if (key === "stability") return row.node.stability;
    if (key === "availability") return row.node.availability;
    if (key === "due") return row.node.dueCount;
    if (key === "total") return row.node.total;
    return row.accuracy ?? -1;
  };
  const scroll = tablePanel.createDiv({ cls: "sfc-table-scroll" });
  const table = scroll.createEl("table", { cls: "sfc-data-table" });
  const thead = table.createEl("thead");
  const headRow = thead.createEl("tr");
  const columns: { key: SortKey; label: string; numeric: boolean }[] = [
    { key: "name", label: "节点", numeric: false },
    { key: "region", label: "区域", numeric: false },
    { key: "status", label: "状态", numeric: false },
    { key: "stability", label: "稳定度", numeric: true },
    { key: "availability", label: "可得性", numeric: true },
    { key: "due", label: "到期", numeric: true },
    { key: "total", label: "卡片", numeric: true },
    { key: "accuracy", label: "近14天正确率", numeric: true },
  ];
  const headerButtons: { key: SortKey; button: HTMLButtonElement }[] = [];
  for (const column of columns) {
    const th = headRow.createEl("th", { cls: column.numeric ? "is-numeric" : "" });
    const button = th.createEl("button", { cls: "sfc-sort", text: column.label });
    headerButtons.push({ key: column.key, button });
    button.onclick = () => {
      if (sortKey === column.key) sortDir = -sortDir;
      else {
        sortKey = column.key;
        sortDir = column.numeric ? -1 : 1;
      }
      renderTable();
    };
  }
  const tbody = table.createEl("tbody");
  const renderTable = (): void => {
    for (const entry of headerButtons) {
      const active = entry.key === sortKey;
      entry.button.toggleClass("is-active", active);
      entry.button.setText(entry.button.textContent?.replace(/[ ↑↓]+$/, "") + (active ? (sortDir > 0 ? " ↑" : " ↓") : ""));
    }
    tbody.empty();
    const query = tableSearch.value.trim().toLowerCase();
    const region = regionSelect.value;
    const visible = tableRows
      .filter((row) => (!region || row.regionId === region) && (!query || row.name.toLowerCase().includes(query) || row.region.toLowerCase().includes(query)))
      .sort((a, b) => {
        const left = valueOf(a, sortKey);
        const right = valueOf(b, sortKey);
        if (typeof left === "number" && typeof right === "number") return (left - right) * sortDir;
        return String(left).localeCompare(String(right)) * sortDir;
      });
    if (!visible.length) {
      const empty = tbody.createEl("tr");
      const cell = empty.createEl("td", { attr: { colspan: String(columns.length) } });
      cell.createDiv({ cls: "sfc-muted sfc-small", text: "这个筛选下没有节点。" });
      return;
    }
    for (const row of visible) {
      const tr = tbody.createEl("tr", { cls: "sfc-data-row" });
      tr.onclick = () => { if (row.deck) open(row.deck); };
      tr.createEl("td", { text: row.name });
      tr.createEl("td", { cls: "sfc-muted", text: row.region });
      const statusCell = tr.createEl("td");
      statusCell.createSpan({ cls: "sfc-status-pill is-" + (row.node.status === "solid" || row.node.status === "autonomous" ? "review" : row.node.status === "exploring" ? "learning" : "new"), text: statusText(row.node.status) });
      tr.createEl("td", { cls: "is-numeric", text: row.node.stability.toFixed(1) + " 天" });
      tr.createEl("td", { cls: "is-numeric", text: Math.round(row.node.availability * 100) + "%" });
      tr.createEl("td", { cls: "is-numeric", text: String(row.node.dueCount) });
      tr.createEl("td", { cls: "is-numeric", text: String(row.node.total) });
      tr.createEl("td", { cls: "is-numeric", text: row.accuracy === null ? "—" : Math.round(row.accuracy * 100) + "%" });
    }
  };
  regionSelect.onchange = renderTable;
  tableSearch.oninput = renderTable;
  renderTable();
  tablePanel.createDiv({ cls: "sfc-muted sfc-small", text: "稳定度取节点内卡片中位数；正确率取该节点牌组近 14 天作答；点击行进入该节点复习。" });

  if (animate) {
    enterAll(sections, { step: 55 });
    growBars(Array.from(root.querySelectorAll<SVGElement>(".sfc-bar-rise")));
    drawRadar(root.querySelector<SVGElement>(".sfc-radar-poly"));
    popCells(Array.from(root.querySelectorAll<HTMLElement>(".sfc-heatmap .sfc-heat-cell")));
    drawLine(root.querySelector<SVGElement>(".sfc-line-path"));
    popPoints(Array.from(root.querySelectorAll<SVGElement>(".sfc-radar-point, .sfc-terrain-dot, .sfc-line-point")));
    growSegments(Array.from(root.querySelectorAll<SVGElement>(".sfc-region-segment")));
    for (const counter of counters) {
      animateNumber(counter.element, counter.to, { decimals: counter.decimals, suffix: counter.suffix });
    }
  }
}
