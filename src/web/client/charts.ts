/**
 * Charts, drawn as SVG by hand.
 *
 * The geometry is a few dozen lines per chart, so a charting dependency would be
 * size without benefit; more importantly, every chart here has to read on a
 * 390px screen, and defaults from a library are tuned for 800px dashboards. The
 * shapes are deliberately plain: bars for counts, a grid for the heatmap, a ring
 * for a single goal. No axes, no gridlines -- the number is in the label.
 */

import { el } from "./ui/dom";
import { weekdayInitial } from "./ui/format";
import type { WebDayPoint, WebHeatCell } from "../protocol";

const SVG = "http://www.w3.org/2000/svg";

function svgNode<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function title(text: string): SVGTitleElement {
  const node = svgNode("title", {});
  node.textContent = text;
  return node;
}

/** A ring that fills to `value / max`. Used for the daily goal. */
export function goalRing(value: number, max: number, size = 108): SVGSVGElement {
  const bounded = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const radius = size / 2 - 7;
  const circumference = 2 * Math.PI * radius;
  const svg = svgNode("svg", { viewBox: "0 0 " + size + " " + size, width: size, height: size, class: "ring" });
  svg.appendChild(svgNode("circle", {
    cx: size / 2, cy: size / 2, r: radius,
    fill: "none", stroke: "currentColor", "stroke-opacity": 0.14, "stroke-width": 7,
  }));
  const arc = svgNode("circle", {
    cx: size / 2, cy: size / 2, r: radius,
    fill: "none", stroke: "currentColor", "stroke-width": 7, "stroke-linecap": "round",
    "stroke-dasharray": circumference, "stroke-dashoffset": circumference * (1 - bounded),
    transform: "rotate(-90 " + size / 2 + " " + size / 2 + ")",
  });
  arc.appendChild(title(Math.round(bounded * 100) + "%"));
  svg.appendChild(arc);
  return svg;
}

/** Fourteen bars, one per day, with today on the right. */
export function activityBars(series: WebDayPoint[], height = 56): HTMLElement {
  const host = el("div", "bars");
  const max = Math.max(1, ...series.map((point) => point.reviews));
  series.forEach((point, index) => {
    const column = el("div", "bars-col");
    const bar = el("div", "bars-bar");
    const ratio = point.reviews / max;
    bar.style.height = Math.max(point.reviews > 0 ? 3 : 1, Math.round(ratio * height)) + "px";
    if (index === series.length - 1) bar.classList.add("is-today");
    bar.title = point.day + "：" + point.reviews + " 张，正确率 " + Math.round(point.accuracy * 100) + "%";
    column.appendChild(bar);
    if (index % 3 === 0 || index === series.length - 1) {
      column.appendChild(el("span", "bars-label", weekdayInitial(point.day)));
    } else {
      column.appendChild(el("span", "bars-label", ""));
    }
    host.appendChild(column);
  });
  return host;
}

/**
 * Daily accuracy, one dot per day that has answers.
 *
 * The geometry is proportional (no preserveAspectRatio squashing) so the dots
 * stay round at every width; the guides at 50% and 100% are there because an
 * unlabelled sparkline cannot be read after the fact.
 */
export function accuracyLine(series: WebDayPoint[]): SVGSVGElement {
  const width = 320;
  const height = 96;
  const pad = 10;
  const points = series.filter((point) => point.reviews > 0);
  const svg = svgNode("svg", { viewBox: "0 0 " + width + " " + height, class: "line" });
  for (const value of [0.5, 1]) {
    const y = height - pad - value * (height - pad * 2);
    svg.appendChild(svgNode("line", {
      x1: pad, x2: width - pad, y1: y, y2: y,
      stroke: "currentColor", "stroke-opacity": 0.14, "stroke-dasharray": "2 4", "stroke-width": 1,
    }));
  }
  if (points.length < 2) {
    const empty = svgNode("text", { x: width / 2, y: height / 2, "text-anchor": "middle", class: "line-empty" });
    empty.textContent = "再答几天就有曲线了";
    svg.appendChild(empty);
    return svg;
  }
  const stepX = (width - pad * 2) / (series.length - 1 || 1);
  const path: string[] = [];
  const dots: SVGCircleElement[] = [];
  series.forEach((point, index) => {
    if (point.reviews === 0) return;
    const x = pad + index * stepX;
    const y = height - pad - point.accuracy * (height - pad * 2);
    path.push((path.length ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1));
    const dot = svgNode("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 2.6, fill: "currentColor", class: "line-dot" });
    dot.appendChild(title(point.day + "：" + Math.round(point.accuracy * 100) + "% · " + point.reviews + " 张"));
    dots.push(dot);
  });
  svg.appendChild(svgNode("path", {
    d: path.join(" "), fill: "none", stroke: "currentColor", "stroke-width": 2,
    "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-opacity": 0.75,
  }));
  for (const dot of dots) svg.appendChild(dot);
  return svg;
}

/** The review heatmap: one column per week, days down the column. */
export function heatmap(weeks: WebHeatCell[][]): HTMLElement {
  const host = el("div", "heat");
  const max = Math.max(1, ...weeks.flat().map((cell) => cell.count));
  for (const week of weeks) {
    const column = el("div", "heat-col");
    for (const cell of week) {
      const box = el("div", "heat-cell");
      const level = cell.count === 0 ? 0 : Math.max(1, Math.round((cell.count / max) * 4));
      box.dataset.level = String(level);
      box.title = cell.day + "：" + cell.count + " 张";
      box.setAttribute("aria-label", box.title);
      column.appendChild(box);
    }
    host.appendChild(column);
  }
  return host;
}

/** Horizontal bars for a small labelled distribution. */
export function distribution(rows: { label: string; count: number }[]): HTMLElement {
  const host = el("div", "dist");
  const max = Math.max(1, ...rows.map((row) => row.count));
  for (const row of rows) {
    const line = el("div", "dist-row");
    line.appendChild(el("span", "dist-label", row.label));
    const track = el("div", "dist-track");
    const fill = el("div", "dist-fill");
    fill.style.width = Math.round((row.count / max) * 100) + "%";
    track.appendChild(fill);
    line.appendChild(track);
    line.appendChild(el("span", "dist-value", String(row.count)));
    host.appendChild(line);
  }
  return host;
}

/** A single bar per forecast day, with the count under it. */
export function forecastBars(rows: { day: string; count: number }[], today: string): HTMLElement {
  const host = el("div", "bars bars-forecast");
  const max = Math.max(1, ...rows.map((row) => row.count));
  rows.forEach((row, index) => {
    const column = el("div", "bars-col");
    const bar = el("div", "bars-bar");
    bar.style.height = Math.max(row.count > 0 ? 4 : 1, Math.round((row.count / max) * 58)) + "px";
    if (row.day === today) bar.classList.add("is-today");
    column.appendChild(bar);
    column.appendChild(el("span", "bars-label", index === 0 ? "今天" : row.day.slice(5)));
    column.title = row.day + "：预计到期 " + row.count + " 张";
    host.appendChild(column);
  });
  return host;
}
