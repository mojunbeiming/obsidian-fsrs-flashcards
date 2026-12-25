/**
 * How a route change looks.
 *
 * The shell swaps one page element for another; without this the phone jumped
 * from a card list to a card with no sense of "forward" or "back". The depth
 * table is the only thing that knows which is which -- a detail page is one
 * level below its list, so going to it slides one way and coming back slides
 * the other. Everything here degrades to a plain swap, and reduced motion
 * turns it into an instant one.
 */

import { prefersReducedMotion } from "../ui/dom";

/** Lower is closer to the top of the app. */
const DEPTH: Record<string, number> = {
  home: 0,
  cards: 1,
  lists: 1,
  review: 1,
  tasks: 1,
  stats: 1,
  mine: 1,
  wrong: 1,
  downloads: 1,
  ai: 1,
  logs: 1,
  pair: 0,
  card: 2,
  list: 2,
  task: 2,
  pack: 2,
};

export function routeDepth(name: string): number {
  return DEPTH[name] ?? 1;
}

/** A stable key for "the same page", so scroll can be restored per page. */
export function routeKey(name: string, params: URLSearchParams): string {
  const text = params.toString();
  return text ? name + "?" + text : name;
}

/**
 * Swap the page, animating in the direction the navigation went.
 *
 * The callback must be synchronous (it is the View Transition contract), so
 * callers build the page first and hand the finished element over.
 */
export function runSwap(apply: () => void, from: number, to: number): void {
  const root = document.documentElement;
  const direction = to === from ? 0 : to > from ? 1 : -1;
  root.dataset.nav = direction > 0 ? "fwd" : direction < 0 ? "back" : "flat";
  if (!prefersReducedMotion() && typeof document.startViewTransition === "function") {
    document.startViewTransition(apply);
  } else {
    apply();
  }
}

let progressTimer: number | null = null;

/** A thin bar at the top of the screen, but only if loading is actually slow. */
export function startProgress(delay = 160): () => void {
  const bar = document.getElementById("route-progress") ?? createBar();
  const stop = (): void => {
    if (progressTimer !== null) {
      window.clearTimeout(progressTimer);
      progressTimer = null;
    }
    bar.classList.remove("is-on");
    bar.classList.remove("is-done");
  };
  progressTimer = window.setTimeout(() => {
    progressTimer = null;
    bar.classList.add("is-on");
  }, delay);
  return () => {
    stop();
    bar.classList.add("is-done");
    window.setTimeout(() => bar.classList.remove("is-done"), 220);
  };
}

function createBar(): HTMLElement {
  const bar = document.createElement("div");
  bar.id = "route-progress";
  bar.className = "route-progress";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "正在加载");
  document.body.appendChild(bar);
  return bar;
}
