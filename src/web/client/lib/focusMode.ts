/**
 * Whether the review screen opens in focus mode.
 *
 * The choice is a habit, not a record: it lives in localStorage and nowhere
 * else. A URL parameter wins for one visit (a bookmark, or a link from the AI
 * page), and "off" is written back only when the person actually toggles it.
 */

export const FOCUS_KEY = "sfc-review-focus";

export interface FocusStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStore(): FocusStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** focus=1 / focus=0; anything else leaves the stored habit alone. */
export function focusFromParams(params: URLSearchParams): boolean | null {
  const value = params.get("focus");
  if (value === "1" || value === "on") return true;
  if (value === "0" || value === "off") return false;
  return null;
}

export function readFocus(store: FocusStore | null = defaultStore()): boolean {
  if (!store) return false;
  try {
    return store.getItem(FOCUS_KEY) === "on";
  } catch {
    return false;
  }
}

/**
 * A break screen may only take over the review page while it is actually
 * running. A paused or stale break from yesterday must never swallow the page
 * on load; the focus bar can still offer to resume it.
 */
export function restShowsBreak(focus: boolean, mode: string, running: boolean): boolean {
  return focus && mode !== "focus" && running;
}

export function writeFocus(on: boolean, store: FocusStore | null = defaultStore()): void {
  if (!store) return;
  try {
    store.setItem(FOCUS_KEY, on ? "on" : "off");
  } catch {
    // Private mode or a full quota: focus still works for this visit.
  }
}
