/**
 * The two moments on the home page that are worth animating, and nothing else.
 *
 * Both helpers are opt-out by construction: with "reduce motion" set they take
 * the same state and simply skip the frames, so no caller has to ask. The count
 * up runs once per session — a number that re-counts every time the tab is
 * re-focused is a number that feels unstable, which is the opposite of the point.
 */

import { prefersReducedMotion } from "./dom";

export { prefersReducedMotion };

/**
 * Tick a number up to its value.
 *
 * The final frame always writes the exact value rather than the interpolated
 * one: a rounding bug here would leave the headline count one short.
 */
export function countUp(node: HTMLElement, to: number, ms = 420): void {
  if (prefersReducedMotion() || to <= 0) {
    node.textContent = String(to);
    return;
  }
  const started = performance.now();
  const frame = (now: number) => {
    const progress = Math.min(1, (now - started) / ms);
    // Ease-out: the last digit settles instead of ticking in a straight line.
    const eased = 1 - Math.pow(1 - progress, 3);
    node.textContent = String(Math.round(to * eased));
    if (progress < 1) window.requestAnimationFrame(frame);
    else node.textContent = String(to);
  };
  window.requestAnimationFrame(frame);
}

/** True once per browser tab, so the opening sequence does not replay on every route change. */
export function firstVisit(key: string): boolean {
  try {
    if (window.sessionStorage.getItem(key)) return false;
    window.sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * Stagger a set of blocks by 60ms.
 *
 * Only for a handful of sections on a cold start: a list of twelve rows that
 * arrives one row at a time is slower to read than a list that is simply there.
 */
export function staggerIn(nodes: HTMLElement[], step = 60): void {
  if (prefersReducedMotion()) return;
  nodes.forEach((node, index) => {
    node.classList.add("is-staggered");
    node.style.animationDelay = index * step + "ms";
  });
}
