/**
 * How a collection is drawn: rows, a wall of cards, or dense rows.
 *
 * The choice belongs to the surface, not to the app: someone scanning a
 * 700-card library on a laptop wants the wall, and the same person on a phone
 * wants rows. It is remembered per surface in localStorage, so a refresh keeps
 * it and the two screens do not fight over one setting.
 *
 * No URL parameter on purpose: a shared link should carry the filter, not the
 * layout of the person who copied it.
 */

export type ViewMode = "list" | "grid" | "compact";

export const VIEW_MODES: readonly ViewMode[] = ["list", "grid", "compact"];

export const VIEW_LABEL: Record<ViewMode, string> = {
  list: "列表",
  grid: "卡片墙",
  compact: "紧凑",
};

/** The DOM class a container carries for a mode. */
export function viewClass(mode: ViewMode): string {
  return "is-view-" + mode;
}

/** Anything unknown (an old value, a typo, null) falls back to rows. */
export function asViewMode(value: string | null | undefined): ViewMode {
  return value === "grid" || value === "compact" || value === "list" ? value : "list";
}

export function viewKey(surface: string): string {
  return "sfc-view:" + surface;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Reads the remembered mode; storage can be unavailable (file:// in some browsers). */
export function readView(surface: string, storage: Storage | null = defaultStorage()): ViewMode {
  try {
    return asViewMode(storage?.getItem(viewKey(surface)));
  } catch {
    return "list";
  }
}

/** Writes the mode; a refused write is not an error, the screen still switched. */
export function saveView(surface: string, mode: ViewMode, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(viewKey(surface), mode);
  } catch {
    /* private mode or a full quota: the switch still works for this visit */
  }
}
