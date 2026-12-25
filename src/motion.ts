/**
 * Interface motion, with an explicit escape hatch.
 *
 * Windows and some Linux desktops report prefers-reduced-motion: reduce when
 * animation effects are disabled system-wide; without an override every chart
 * entrance would silently do nothing. The default is "system" so that pref is
 * respected; "on" exists for a user who wants the effect anyway, and "off"
 * disables it.
 */
import type { MotionSetting } from "./settings";

const EASE = "cubic-bezier(0.2, 0.7, 0.3, 1)";

export function motionEnabled(setting: MotionSetting | undefined): boolean {
  if (setting === "on") return true;
  if (setting === "off") return false;
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== true;
}

/** True when the system, not the user, is suppressing motion. */
export function motionPausedBySystem(setting: MotionSetting | undefined): boolean {
  if (setting !== "system" || typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export interface EnterOptions {
  delay?: number;
  step?: number;
  duration?: number;
  distance?: number;
}

/** Slide-and-fade a list of blocks in, staggered. */
export function enterAll(elements: Iterable<HTMLElement>, options: EnterOptions = {}): void {
  let index = 0;
  for (const element of elements) {
    element.animate(
      [
        { opacity: 0, transform: "translateY(" + (options.distance ?? 10) + "px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: options.duration ?? 420,
        delay: (options.delay ?? 0) + index * (options.step ?? 45),
        easing: EASE,
        fill: "both",
      },
    );
    index += 1;
  }
}

/** Fade and lift the whole page body when a tab becomes active. */
export function enterPanel(element: HTMLElement): void {
  element.animate(
    [
      { opacity: 0, transform: "translateY(12px)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 320, easing: EASE, fill: "both" },
  );
}

/** Bars grow from their baseline, one after another. */
export function growBars(rects: Iterable<SVGElement>, step = 24): void {
  let index = 0;
  for (const rect of rects) {
    rect.animate(
      [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }],
      { duration: 460, delay: index * step, easing: EASE, fill: "both" },
    );
    index += 1;
  }
}

/** Draw a radar polygon with the stroke-dash trick (pathLength must be 1). */
export function drawRadar(polygon: SVGElement | null): void {
  if (!polygon) return;
  (polygon as SVGGeometryElement).style.strokeDasharray = "1";
  polygon.animate(
    [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }],
    { duration: 900, easing: "ease-out", fill: "both" },
  );
}

/** Heat cells pop in, capped so a large calendar does not take forever. */
export function popCells(cells: Iterable<HTMLElement>): void {
  let index = 0;
  for (const cell of cells) {
    cell.animate(
      [
        { opacity: 0, transform: "scale(0.5)" },
        { opacity: 1, transform: "scale(1)" },
      ],
      { duration: 260, delay: Math.min(index, 24) * 12, easing: EASE, fill: "both" },
    );
    index += 1;
  }
}

export interface NumberOptions {
  decimals?: number;
  prefix?: string;
  suffix?: string;
  duration?: number;
  from?: number;
}

/** Count a number up in text; callers set the final text when motion is off. */
export function animateNumber(element: HTMLElement, to: number, options: NumberOptions = {}): void {
  const decimals = options.decimals ?? 0;
  const prefix = options.prefix ?? "";
  const suffix = options.suffix ?? "";
  const from = options.from ?? 0;
  const duration = options.duration ?? 620;
  const start = performance.now();
  const render = (value: number): void => {
    element.setText(prefix + value.toFixed(decimals) + suffix);
  };
  render(from);
  const tick = (now: number): void => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    render(from + (to - from) * eased);
    if (progress < 1) window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}

/** Grow a progress bar from zero to its ratio. */
export function animateWidth(element: HTMLElement, ratio: number, delay = 0): void {
  element.style.width = "0%";
  element.animate(
    [{ width: "0%" }, { width: (Math.max(0, Math.min(1, ratio)) * 100).toFixed(1) + "%" }],
    { duration: 520, delay, easing: EASE, fill: "both" },
  );
}

/** A one-line hint explaining why motion is paused, or null. */
export function motionPausedNote(setting: MotionSetting | undefined): string | null {
  return motionPausedBySystem(setting) ? "系统开启了「减少动态」，动效已暂停；在设置 → 认知域 → 界面动效里可选「始终开启」。" : null;
}

/** Draw a sampled line/polyline with the dash trick. */
export function drawLine(path: SVGElement | null): void {
  if (!path) return;
  (path as SVGGeometryElement).style.strokeDasharray = "1";
  path.animate(
    [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }],
    { duration: 760, delay: 120, easing: "ease-out", fill: "both" },
  );
}

/** Pop chart dots in, staggered. */
export function popPoints(points: Iterable<SVGElement>, step = 40): void {
  let index = 0;
  for (const point of points) {
    point.animate(
      [
        { opacity: 0, transform: "scale(0.4)" },
        { opacity: 1, transform: "scale(1)" },
      ],
      { duration: 320, delay: index * step, easing: EASE, fill: "both" },
    );
    index += 1;
  }
}

/** Grow the hero/availability ring from zero to its current arc. */
export function drawRing(arc: SVGElement | null): void {
  if (!arc) return;
  const circumference = Number(arc.getAttribute("data-circumference") ?? 0);
  if (!Number.isFinite(circumference) || circumference <= 0) return;
  const finalDash = arc.getAttribute("stroke-dasharray") ?? "";
  (arc as SVGGeometryElement).style.strokeDasharray = "0 " + circumference.toFixed(2);
  arc.animate(
    [{ strokeDasharray: "0 " + circumference.toFixed(2) }, { strokeDasharray: finalDash }],
    { duration: 720, delay: 120, easing: EASE, fill: "both" },
  );
}

/** Grow stacked region segments from the left. */
export function growSegments(segments: Iterable<SVGElement>): void {
  let index = 0;
  for (const segment of segments) {
    segment.animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration: 460, delay: 120 + index * 50, easing: EASE, fill: "both" },
    );
    index += 1;
  }
}
