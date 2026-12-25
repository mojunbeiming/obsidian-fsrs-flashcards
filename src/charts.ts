/**
 * SVG renderers for the cognitive-domain charts.
 *
 * Geometry comes from sdk/src/chart.ts and sdk/src/domains.ts; this file only
 * turns numbers into elements. Colors are never written here: every shape
 * carries a class the stylesheet resolves against the theme.
 */
import {
  areaPath,
  clusterDots,
  dayLabel,
  logScale,
  nearestIndex,
  niceTicks,
  radarGeometry,
  ringDash,
  stackedWidths,
  terrainSplit,
  type DayPoint,
  type DuePoint,
  type HistogramBucket,
  type RadarInput,
} from "../sdk/src/chart";
import type { DomainNode } from "../sdk/src/domain";
import { layoutDomain, regionNodes, type DomainSpec } from "../sdk/src/domains";
import { domainNodeName } from "./domainNames";
import { setTip } from "./chartTip";

type Attrs = Record<string, string | number>;

let namespace: string | null = null;

/** The SVG namespace, borrowed from an element Obsidian knows how to make. */
function svgNamespace(): string {
  if (namespace) return namespace;
  const host = document.createElement("div");
  const probe = host.createSvg("svg") as SVGElement;
  host.removeChild(probe);
  namespace = probe.namespaceURI ?? "";
  return namespace;
}

export function svgEl(tag: string, attrs: Attrs = {}): SVGElement {
  const el = document.createElementNS(svgNamespace(), tag) as unknown as SVGElement;
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function add(parent: SVGElement, child: SVGElement): SVGElement {
  parent.appendChild(child);
  return child;
}

function label(
  parent: SVGElement,
  x: number,
  y: number,
  content: string,
  cls: string,
  size = 10,
  anchor: "start" | "middle" | "end" = "start",
): void {
  const text = add(parent, svgEl("text", { x, y, "font-size": size, "text-anchor": anchor, class: cls }));
  text.textContent = content;
}

function titleOf(el: SVGElement, content: string): void {
  el.setAttribute("role", "img");
  const title = add(el, svgEl("title"));
  title.textContent = content;
}

/** A progress ring. The centre is a number, the arc is its ratio. */
export function ringSvg(opts: {
  size: number;
  stroke: number;
  ratio: number;
  center: string;
  caption?: string;
  cls?: string;
}): SVGSVGElement {
  const size = opts.size;
  const radius = (size - opts.stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dash = ringDash(opts.ratio, circumference);
  const root = svgEl("svg", {
    viewBox: "0 0 " + size + " " + size,
    width: size,
    height: size,
    class: "sfc-ring " + (opts.cls ?? ""),
  }) as SVGSVGElement;
  titleOf(root, opts.caption ?? opts.center);
  add(root, svgEl("circle", {
    cx: size / 2, cy: size / 2, r: radius, fill: "none",
    "stroke-width": opts.stroke, class: "sfc-svg-track",
  }));
  add(root, svgEl("circle", {
    cx: size / 2, cy: size / 2, r: radius, fill: "none",
    "stroke-width": opts.stroke, "stroke-linecap": "round",
    "stroke-dasharray": dash.dash + " " + dash.gap,
    transform: "rotate(-90 " + size / 2 + " " + size / 2 + ")",
    class: "sfc-svg-accent sfc-ring-arc",
    "data-circumference": circumference.toFixed(2),
  }));
  label(root, size / 2, size / 2 + 4, opts.center, "sfc-svg-text-strong", Math.round(size / 5), "middle");
  return root;
}

function statusClass(status: string): string {
  return status === "solid" ? "is-solid" : status === "autonomous" ? "is-autonomous" : status === "exploring" ? "is-exploring" : "is-fog";
}

/** The domain map: regions laid out from the domain spec, nodes as rings. */
export function mapSvg(
  nodes: readonly DomainNode[],
  domain: DomainSpec,
  targetId: string | null,
  onPick: (deck: string, nodeId: string) => void,
): SVGSVGElement {
  const byId = new Map(nodes.map((node) => [node.deck, node]));
  const layout = layoutDomain(domain);
  const root = svgEl("svg", {
    viewBox: "0 0 " + layout.width + " " + layout.height,
    class: "sfc-map-svg",
    "aria-label": "认知域地图",
  }) as SVGSVGElement;
  titleOf(root, "认知域地图：环长是稳定度，雾浓度是遗忘风险");
  const defs = add(root, svgEl("defs"));
  const blurCloud = add(defs, svgEl("filter", { id: "sfc-cloud", x: "-30%", y: "-30%", width: "160%", height: "160%" }));
  add(blurCloud, svgEl("feGaussianBlur", { stdDeviation: 16 }));
  const blurSoft = add(defs, svgEl("filter", { id: "sfc-soft", x: "-60%", y: "-60%", width: "220%", height: "220%" }));
  add(blurSoft, svgEl("feGaussianBlur", { stdDeviation: 8 }));

  for (const [index, box] of layout.regions.entries()) {
    const region = domain.regions.find((entry) => entry.id === box.regionId);
    if (!region) continue;
    const rows = regionNodes(domain, region.id).map((node) => byId.get(node.id)).filter(Boolean) as DomainNode[];
    const fog = rows.length ? rows.reduce((sum, node) => sum + node.fog, 0) / rows.length : 0.5;
    const opacity = Math.min(0.3, fog * 0.3);
    const gradientId = "sfc-fog-" + index;
    const clipId = "sfc-clip-" + index;
    const gradient = add(defs, svgEl("radialGradient", { id: gradientId, cx: "50%", cy: "46%", r: "72%" }));
    for (const [offset, scale] of [["0%", 1], ["55%", 0.6], ["100%", 0]] as [string, number][]) {
      add(gradient, svgEl("stop", { offset, "stop-opacity": (opacity * scale).toFixed(3), class: "sfc-fog-stop" }));
    }
    const clip = add(defs, svgEl("clipPath", { id: clipId }));
    add(clip, svgEl("rect", { x: box.x, y: box.y, width: box.width, height: box.height, rx: 48 }));
    add(root, svgEl("rect", { x: box.x, y: box.y, width: box.width, height: box.height, rx: 48, class: "sfc-map-island" }));
    const fogGroup = add(root, svgEl("g", { "clip-path": "url(#" + clipId + ")" }));
    add(fogGroup, svgEl("rect", { x: box.x, y: box.y, width: box.width, height: box.height, fill: "url(#" + gradientId + ")" }));
    for (const [fx, fy, frx, fry] of [[0.3, 0.4, 0.34, 0.34], [0.68, 0.58, 0.3, 0.28], [0.5, 0.24, 0.26, 0.2]]) {
      add(fogGroup, svgEl("ellipse", {
        cx: (box.x + box.width * fx).toFixed(0), cy: (box.y + box.height * fy).toFixed(0),
        rx: (box.width * frx).toFixed(0), ry: (box.height * fry).toFixed(0),
        class: "sfc-fog-blob", filter: "url(#sfc-cloud)",
        opacity: (opacity * 0.55).toFixed(3),
      }));
    }
    label(root, box.x + 22, box.y + 30, region.name, "sfc-svg-text-strong", 14);
    if (region.motto) label(root, box.x + 22, box.y + 48, region.motto, "sfc-svg-faint", 10);
    label(root, box.x + box.width - 22, box.y + 30, "到期 " + rows.reduce((sum, node) => sum + node.dueCount, 0), "sfc-svg-faint", 10, "end");
  }

  for (const spec of domain.nodes) {
    const reading = byId.get(spec.id);
    if (!reading) continue;
    const pos = layout.nodes[spec.id];
    if (!pos) continue;
    const isTarget = spec.id === targetId;
    const radius = isTarget ? 24 : 20;
    const circumference = 2 * Math.PI * radius;
    const ratio = Math.min(1, reading.stability / 30);
    const dash = ringDash(ratio, circumference);
    const group = add(root, svgEl("g", {
      class: "sfc-map-node " + statusClass(reading.status) + (isTarget ? " is-target" : ""),
      tabindex: 0,
      role: "button",
      "data-node-id": spec.id,
    }));
    setTip(group, {
      title: spec.name,
      subtitle: (domain.regions.find((region) => region.id === spec.region)?.name ?? spec.region) + " · " + statusLabel(reading.status),
      rows: [
        { label: "稳定度", value: reading.stability.toFixed(1) + " 天" },
        { label: "今天想起来", value: Math.round(reading.availability * 100) + "%" },
        { label: "到期", value: reading.dueCount + " 张" },
        { label: "卡片", value: reading.total + " 张" },
        { label: "雾", value: Math.round(reading.fog * 100) + "%" },
      ],
      note: "点击开始这个节点的复习",
    }, true);
    if (isTarget) {
      add(group, svgEl("circle", { cx: pos.x, cy: pos.y, r: radius + 12, class: "sfc-target-ring", fill: "none" }));
    }
    add(group, svgEl("circle", {
      cx: pos.x, cy: pos.y, r: radius + 10, class: "sfc-fog-halo", filter: "url(#sfc-soft)",
      opacity: (0.06 + (1 - reading.fog) * 0.22).toFixed(2),
    }));
    add(group, svgEl("circle", { cx: pos.x, cy: pos.y, r: radius, class: "sfc-ring-track", fill: "none", "stroke-width": 5 }));
    add(group, svgEl("circle", {
      cx: pos.x, cy: pos.y, r: radius, fill: "none", "stroke-width": 5, "stroke-linecap": "round",
      "stroke-dasharray": dash.dash + " " + dash.gap,
      transform: "rotate(-90 " + pos.x + " " + pos.y + ")",
      class: "sfc-svg-accent sfc-ring-progress",
      "data-ratio": ratio.toFixed(4),
      "data-circumference": circumference.toFixed(2),
    }));
    label(group, pos.x, pos.y + 4, shortLabel(spec.name), "sfc-svg-text-strong", 11, "middle");
    const full = spec.name.length > 4 ? spec.name : "";
    if (full) label(group, pos.x, pos.y + radius + 15, full, "sfc-svg-text", 10, "middle");
    label(group, pos.x, pos.y + radius + (full ? 27 : 15),
      reading.sample ? "S " + reading.stability.toFixed(1) + "d · R " + Math.round(reading.availability * 100) + "%" : "未开始",
      "sfc-svg-faint", 9, "middle");
    if (reading.dueCount) label(group, pos.x, pos.y + radius + (full ? 39 : 27), "到期 " + reading.dueCount, "sfc-svg-faint", 9, "middle");
    const pick = (): void => onPick(spec.deckPrefixes[0] ?? "", spec.id);
    group.addEventListener("click", pick);
    group.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter" || (event as KeyboardEvent).key === " ") pick();
    });
  }

  label(root, 24, layout.height - 8, "位置为版面布局，不编码数据；环 = 稳定度 S/30，雾 = 1−S/21，均来自 FSRS 字段。", "sfc-svg-faint", 9);
  return root;
}

function shortLabel(name: string): string {
  const clean = name.replace(/\s+/g, "");
  return clean.length > 3 ? clean.slice(0, 3) : clean;
}

/** The terrain: stability against availability, area by card count. */
export function terrainSvg(
  nodes: readonly DomainNode[],
  domain: DomainSpec,
  onPick: (deck: string) => void,
): SVGSVGElement {
  const width = 620, height = 330;
  const pad = { left: 44, right: 14, top: 16, bottom: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const plotX = (x01: number): number => pad.left + x01 * plotW;
  const plotY = (y01: number): number => pad.top + (1 - y01) * plotH;
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, class: "sfc-terrain", "aria-label": "记忆地形" }) as SVGSVGElement;
  titleOf(root, "记忆地形：横轴稳定度，纵轴今天能想起来的概率");
  add(root, svgEl("line", { x1: pad.left, y1: pad.top + plotH, x2: pad.left + plotW, y2: pad.top + plotH, class: "sfc-axis" }));
  add(root, svgEl("line", { x1: pad.left, y1: pad.top, x2: pad.left, y2: pad.top + plotH, class: "sfc-axis" }));
  add(root, svgEl("line", { x1: pad.left, y1: plotY(0.8), x2: pad.left + plotW, y2: plotY(0.8), class: "sfc-guide is-accent" }));
  add(root, svgEl("line", { x1: plotX(logScale(7)), y1: pad.top, x2: plotX(logScale(7)), y2: pad.top + plotH, class: "sfc-guide is-accent" }));
  for (const tick of [1, 7, 30]) {
    add(root, svgEl("line", { x1: plotX(logScale(tick)), y1: pad.top, x2: plotX(logScale(tick)), y2: pad.top + plotH, class: "sfc-guide" }));
    label(root, plotX(logScale(tick)), pad.top + plotH + 16, tick + "d", "sfc-svg-faint", 9, "middle");
  }
  label(root, pad.left - 6, plotY(1) + 3, "100%", "sfc-svg-faint", 9, "end");
  label(root, pad.left - 6, plotY(0.8) + 3, "80%", "sfc-svg-accent-text", 9, "end");
  label(root, pad.left - 6, plotY(0) + 3, "0%", "sfc-svg-faint", 9, "end");
  label(root, pad.left + plotW, plotY(0.8) - 5, "稳固线 S≥7 · R≥80%", "sfc-svg-accent-text", 9, "end");

  const split = terrainSplit(nodes);
  for (const point of split.live) {
    const radius = 5 + Math.sqrt(point.total) * 0.9;
    const group = add(root, svgEl("g", { class: "sfc-terrain-point", tabindex: 0, role: "button" }));
    const dot = add(group, svgEl("circle", {
      cx: plotX(point.x), cy: plotY(point.y), r: radius,
      class: "sfc-point sfc-terrain-dot " + (point.status === "exploring" ? "is-exploring" : "is-solid"),
    }));
    const spec = domain.nodes.find((node) => node.id === point.key);
    const reading = nodes.find((node) => node.deck === point.key);
    setTip(dot, {
      title: domainNodeName(domain, point.key),
      subtitle: (spec ? domain.regions.find((region) => region.id === spec.region)?.name ?? "" : "") + " · " + statusLabel(point.status),
      rows: [
        { label: "稳定度", value: point.x.toFixed(1) + " 天" },
        { label: "今天想起来", value: Math.round(point.y * 100) + "%" },
        { label: "卡片", value: point.total + " 张" },
        { label: "到期", value: (reading?.dueCount ?? 0) + " 张" },
      ],
    }, true);
    label(group, plotX(point.x) + radius + 5, plotY(point.y) + 3, domainNodeName(domain, point.key), "sfc-svg-text", 10);
    group.addEventListener("click", () => onPick(domain.nodes.find((node) => node.id === point.key)?.deckPrefixes[0] ?? ""));
  }

  const dots = clusterDots(split.unexplored, 6, 13);
  const originX = pad.left + 22;
  const originY = pad.top + plotH - 46;
  const cluster = add(root, svgEl("g", { class: "sfc-terrain-cluster" }));
  for (const dot of dots) {
    add(cluster, svgEl("circle", { cx: originX + dot.x, cy: originY + dot.y, r: 4, class: "sfc-cluster-dot" }));
  }
  add(cluster, svgEl("line", { x1: pad.left, y1: pad.top + plotH, x2: originX - 10, y2: originY + 6, class: "sfc-guide" }));
  label(cluster, originX + 32, originY - 22, split.unexplored + " 个未开始节点", "sfc-svg-text", 9, "middle");
  label(cluster, originX + 32, originY - 9, "S=0 · R=0，集中画在这里", "sfc-svg-faint", 8, "middle");
  label(root, pad.left, height - 5, "x = 稳定度（log） · y = 今天能想起来的概率 · 圆面积 = 卡片数", "sfc-svg-faint", 9);
  return root;
}

/** 14-day consolidation bars; empty days keep a 2px baseline. */
export function barsSvg(series: readonly DayPoint[]): SVGSVGElement {
  const width = 540, height = 112, baseY = height - 18;
  const max = Math.max(1, ...series.map((point) => point.deltaS));
  const slot = series.length ? width / series.length : width;
  const barWidth = Math.max(4, slot - 13);
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, class: "sfc-bars", "aria-label": "近 14 天巩固量" }) as SVGSVGElement;
  titleOf(root, "近 14 天每天新增的稳定度");
  add(root, svgEl("line", { x1: 0, y1: baseY, x2: width, y2: baseY, class: "sfc-axis" }));
  series.forEach((point, index) => {
    const x = index * slot + (slot - barWidth) / 2;
    const barHeight = point.deltaS > 0 ? Math.max(2, (point.deltaS / max) * (height - 30)) : 2;
    add(root, svgEl("rect", {
      x, y: baseY - barHeight, width: barWidth, height: barHeight, rx: 3,
      class: point.deltaS > 0 ? "sfc-bar" : "sfc-bar is-empty",
    }));
    label(root, x + barWidth / 2, height - 4, dayLabel(point.day, true), "sfc-svg-faint", 8, "middle");
    if (point.deltaS > 0) label(root, x + barWidth / 2, baseY - barHeight - 6, "+" + point.deltaS.toFixed(0), "sfc-svg-text", 8, "middle");
  });
  return root;
}

/** 14-day retention: only days with at least five answers get a joined point. */
export function lineSvg(series: readonly DayPoint[]): SVGSVGElement {
  const width = 540, height = 112, baseY = height - 18;
  const slot = series.length ? width / series.length : width;
  const yOf = (value: number): number => baseY - value * (height - 32);
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, class: "sfc-bars", "aria-label": "近 14 天留存率" }) as SVGSVGElement;
  titleOf(root, "近 14 天留存率，只有样本足够的日子才连线");
  const defs = add(root, svgEl("defs"));
  const gradient = add(defs, svgEl("linearGradient", { id: "sfc-line-fill", x1: "0", y1: "0", x2: "0", y2: "1" }));
  add(gradient, svgEl("stop", { offset: "0%", class: "sfc-fill-strong" }));
  add(gradient, svgEl("stop", { offset: "100%", class: "sfc-fill-soft" }));
  add(root, svgEl("line", { x1: 0, y1: yOf(0.85), x2: width, y2: yOf(0.85), class: "sfc-guide is-accent" }));
  label(root, 2, yOf(0.85) - 4, "85%", "sfc-svg-accent-text", 8, "start");
  add(root, svgEl("line", { x1: 0, y1: baseY, x2: width, y2: baseY, class: "sfc-axis" }));
  const cross = add(root, svgEl("line", { x1: 0, y1: 4, x2: 0, y2: baseY, class: "sfc-crosshair", opacity: 0 }));
  const points: { x: number; y: number }[] = [];
  const xs: number[] = [];
  series.forEach((point, index) => {
    const x = index * slot + slot / 2;
    const sampled = point.reviews >= 5;
    const dot = sampled
      ? add(root, svgEl("circle", { cx: x, cy: yOf(point.accuracy), r: 3.2, class: "sfc-point is-solid sfc-line-point" }))
      : add(root, svgEl("circle", { cx: x, cy: baseY, r: 2.4, class: "sfc-point is-empty sfc-line-point" }));
    setTip(dot, {
      title: point.day,
      subtitle: sampled ? "样本足够" : "样本不足 5 题",
      rows: [
        { label: "题量", value: point.reviews + " 题" },
        { label: "正确率", value: Math.round(point.accuracy * 100) + "%" },
      ],
    }, true);
    if (sampled) {
      points.push({ x, y: yOf(point.accuracy) });
      xs.push(x);
    }
    label(root, x, height - 4, dayLabel(point.day, true), "sfc-svg-faint", 8, "middle");
  });
  if (points.length > 1) {
    add(root, svgEl("path", { d: areaPath(points, baseY), class: "sfc-line-area" }));
    add(root, svgEl("polyline", {
      points: points.map((point) => point.x.toFixed(1) + "," + point.y.toFixed(1)).join(" "),
      fill: "none", pathLength: 1, class: "sfc-svg-accent sfc-line-path",
    }));
  }
  root.addEventListener("pointermove", (event) => {
    if (xs.length < 2) return;
    const rect = root.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * width;
    const index = nearestIndex(xs, x);
    cross.setAttribute("x1", String(xs[index] ?? 0));
    cross.setAttribute("x2", String(xs[index] ?? 0));
    cross.setAttribute("opacity", "1");
  });
  root.addEventListener("pointerleave", () => cross.setAttribute("opacity", "0"));
  return root;
}

/** One node at a given stability, used by the fog explainer. */
export function fogNodeSvg(stability: number, size = 96): SVGSVGElement {
  const root = svgEl("svg", { viewBox: "0 0 96 96", width: size, height: size, class: "sfc-fog-demo" }) as SVGSVGElement;
  const fog = Math.max(0.06, Math.min(0.9, 1 - stability / 21));
  const dash = ringDash(Math.min(1, stability / 30), 2 * Math.PI * 26);
  add(root, svgEl("circle", { cx: 48, cy: 48, r: 34, class: "sfc-fog-blob", opacity: (fog * 0.85).toFixed(2) }));
  add(root, svgEl("circle", { cx: 48, cy: 48, r: 26, class: "sfc-ring-track", fill: "none", "stroke-width": 5 }));
  add(root, svgEl("circle", {
    cx: 48, cy: 48, r: 26, fill: "none", "stroke-width": 5, "stroke-linecap": "round",
    "stroke-dasharray": dash.dash + " " + dash.gap, transform: "rotate(-90 48 48)", class: "sfc-svg-accent",
  }));
  label(root, 48, 52, stability < 1 ? "0.8d" : stability + "d", "sfc-svg-text-strong", 11, "middle");
  return root;
}

/** Region summary used on the trends page: one stacked bar per region. */
export function regionBarSvg(nodes: readonly DomainNode[], width = 320, height = 8): SVGSVGElement {
  const counts = [
    nodes.filter((node) => node.status === "fog").length,
    nodes.filter((node) => node.status === "exploring").length,
    nodes.filter((node) => node.status === "solid").length,
    nodes.filter((node) => node.status === "autonomous").length,
  ];
  const shares = stackedWidths(counts);
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, width: "100%", height, class: "sfc-regionbar", "aria-label": "节点状态分布" }) as SVGSVGElement;
  let cursor = 0;
  const labels = ["雾", "探索", "稳固", "自治"];
  ["is-fog", "is-exploring", "is-solid", "is-autonomous"].forEach((cls, index) => {
    const segment = shares[index] * width;
    if (segment <= 0) return;
    const rect = add(root, svgEl("rect", { x: cursor, y: 0, width: segment, height, class: "sfc-segment sfc-region-segment " + cls }));
    setTip(rect, {
      title: labels[index],
      rows: [
        { label: "节点", value: counts[index] + " 个" },
        { label: "占比", value: Math.round(shares[index] * 100) + "%" },
      ],
    });
    cursor += segment;
  });
  return root;
}

/** Region balance radar; values are mastery ratios. */
export function radarSvg(values: readonly RadarInput[], size = 320): SVGSVGElement {
  const cx = size / 2, cy = size / 2 + 4, radius = size * 0.33;
  const geometry = radarGeometry(values, cx, cy, radius);
  const root = svgEl("svg", { viewBox: "0 0 " + size + " " + size, class: "sfc-radar", "aria-label": "区域掌握均衡" }) as SVGSVGElement;
  titleOf(root, "区域掌握均衡：越靠外，该区域稳固节点占比越高");
  for (const ring of geometry.rings) add(root, svgEl("polygon", { points: ring, class: "sfc-radar-ring" }));
  for (const axis of geometry.axes) {
    add(root, svgEl("line", { x1: axis.x1, y1: axis.y1, x2: axis.x2, y2: axis.y2, class: "sfc-radar-axis" }));
    const anchor = axis.labelX > cx + 6 ? "start" : axis.labelX < cx - 6 ? "end" : "middle";
    label(root, axis.labelX, axis.labelY + 3, axis.label, "sfc-radar-label", 9, anchor);
  }
  add(root, svgEl("polygon", {
    points: geometry.polygon, class: "sfc-radar-poly", pathLength: 1,
  }));
  for (const [index, point] of geometry.points.entries()) {
    const dot = add(root, svgEl("circle", { cx: point.x, cy: point.y, r: 3.2, class: "sfc-point is-solid sfc-radar-point" }));
    setTip(dot, {
      title: values[index].label,
      rows: [
        { label: "稳固占比", value: Math.round(values[index].value * 100) + "%" },
        { label: "口径", value: "稳固 + 自治节点占比" },
      ],
    }, true);
  }
  return root;
}

/** Next seven days of due counts. */
export function forecastSvg(points: readonly DuePoint[], width = 360, height = 130): SVGSVGElement {
  const pad = { left: 10, right: 10, top: 18, bottom: 24 };
  const plotW = width - pad.left - pad.right;
  const baseY = height - pad.bottom;
  const max = Math.max(1, ...points.map((point) => point.count));
  const slot = points.length ? plotW / points.length : plotW;
  const barWidth = Math.max(6, slot - 14);
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, class: "sfc-histogram", "aria-label": "未来七天到期" }) as SVGSVGElement;
  titleOf(root, "未来七天每天到期的卡片数");
  for (const tick of niceTicks(max)) {
    const y = baseY - (tick / max) * (height - pad.top - pad.bottom);
    add(root, svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "sfc-guide" }));
    if (tick > 0) label(root, width - pad.right, y - 2, String(tick), "sfc-svg-faint", 8, "end");
  }
  add(root, svgEl("line", { x1: pad.left, y1: baseY, x2: width - pad.right, y2: baseY, class: "sfc-axis" }));
  points.forEach((point, index) => {
    const x = pad.left + index * slot + (slot - barWidth) / 2;
    const barHeight = point.count > 0 ? Math.max(3, (point.count / max) * (height - pad.top - pad.bottom)) : 2;
    const bar = add(root, svgEl("rect", {
      x, y: baseY - barHeight, width: barWidth, height: barHeight, rx: 3,
      class: (point.count > 0 ? "sfc-bar" : "sfc-bar is-empty") + " sfc-bar-rise",
      style: "--i:" + index,
    }));
    setTip(bar, {
      title: point.day,
      subtitle: index === 0 ? "今天（含逾期）" : "未来第 " + index + " 天",
      rows: [{ label: "到期", value: point.count + " 张" }],
    });
    if (point.count > 0) label(root, x + barWidth / 2, baseY - barHeight - 5, String(point.count), "sfc-svg-text", 9, "middle");
    label(root, x + barWidth / 2, height - 6, dayLabel(point.day, true), "sfc-svg-faint", 8, "middle");
  });
  return root;
}

/** Stability distribution across all cards. */
export function histogramSvg(buckets: readonly HistogramBucket[], width = 360, height = 130): SVGSVGElement {
  const pad = { left: 10, right: 10, top: 18, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const baseY = height - pad.bottom;
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count));
  const slot = buckets.length ? plotW / buckets.length : plotW;
  const barWidth = Math.max(10, slot - 10);
  const root = svgEl("svg", { viewBox: "0 0 " + width + " " + height, class: "sfc-histogram", "aria-label": "稳定度分布" }) as SVGSVGElement;
  titleOf(root, "全部卡片按稳定度分布");
  for (const tick of niceTicks(max)) {
    const y = baseY - (tick / max) * (height - pad.top - pad.bottom);
    add(root, svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "sfc-guide" }));
    if (tick > 0) label(root, width - pad.right, y - 2, String(tick), "sfc-svg-faint", 8, "end");
  }
  add(root, svgEl("line", { x1: pad.left, y1: baseY, x2: width - pad.right, y2: baseY, class: "sfc-axis" }));
  buckets.forEach((bucket, index) => {
    const x = pad.left + index * slot + (slot - barWidth) / 2;
    const barHeight = bucket.count > 0 ? Math.max(3, (bucket.count / max) * (height - pad.top - pad.bottom)) : 2;
    const bar = add(root, svgEl("rect", {
      x, y: baseY - barHeight, width: barWidth, height: barHeight, rx: 3,
      class: (bucket.count > 0 ? "sfc-bar" : "sfc-bar is-empty") + " sfc-bar-rise",
      style: "--i:" + index,
    }));
    const totalCards = buckets.reduce((sum, row) => sum + row.count, 0);
    setTip(bar, {
      title: bucket.label,
      rows: [
        { label: "卡片", value: bucket.count + " 张" },
        { label: "占比", value: (totalCards ? Math.round((bucket.count / totalCards) * 100) : 0) + "%" },
      ],
    });
    if (bucket.count > 0) label(root, x + barWidth / 2, baseY - barHeight - 5, String(bucket.count), "sfc-svg-text", 9, "middle");
    label(root, x + barWidth / 2, height - 6, bucket.label, "sfc-svg-faint", 8, "middle");
  });
  return root;
}

function statusLabel(status: string): string {
  return status === "solid" ? "稳固" : status === "autonomous" ? "自治" : status === "exploring" ? "探索中" : "迷雾";
}
