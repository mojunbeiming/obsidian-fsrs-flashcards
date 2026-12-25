/**
 * Session-wide state: what this server is, whether it answers, and how to move.
 *
 * Module state rather than a framework store. The page is five screens and one
 * websocket-free API; a reactivity library would add a build dependency to save
 * about forty lines of explicit re-render calls, and every re-render here has a
 * reason a reader can point at.
 */

import { el } from "./ui/dom";

export interface Session {
  serverName: string;
  version: string;
  hasClientAssets: boolean;
  /** Last observed server reachability. */
  online: boolean;
}

export const session: Session = {
  serverName: "",
  version: "",
  hasClientAssets: false,
  online: true,
};

const listeners = new Set<() => void>();

export function onSessionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateSession(patch: Partial<Session>): void {
  Object.assign(session, patch);
  for (const listener of listeners) listener();
}

export interface Route {
  name: string;
  params: URLSearchParams;
}

export function parseRoute(hash = location.hash): Route {
  const text = hash.replace(/^#\/?/, "");
  const [name, query] = text.split("?");
  return { name: name || "home", params: new URLSearchParams(query ?? "") };
}

/** Navigate, leaving a history entry so the phone's back gesture works. */
export function go(name: string, params?: Record<string, string>): void {
  const search = new URLSearchParams(params ?? {}).toString();
  location.hash = "#/" + name + (search ? "?" + search : "");
}

export function replace(name: string, params?: Record<string, string>): void {
  const search = new URLSearchParams(params ?? {}).toString();
  history.replaceState(null, "", "#/" + name + (search ? "?" + search : ""));
}

let toastTimer: number | null = null;

/** A short message at the bottom of the screen. */
export function toast(message: string, tone: "info" | "ok" | "warn" = "info"): void {
  const host = document.getElementById("toast");
  if (!host) return;
  host.textContent = message;
  host.className = "toast is-visible tone-" + tone;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    host.className = "toast";
    toastTimer = null;
  }, 2600);
}

/** A full-width inline error with an optional retry action. */
export function errorCard(message: string, retry?: () => void): HTMLElement {
  const card = el("div", "card notice notice-error");
  card.appendChild(el("p", "notice-text", message));
  if (retry) {
    const button = el("button", "btn btn-quiet", "重试");
    button.type = "button";
    button.addEventListener("click", retry);
    card.appendChild(button);
  }
  return card;
}

/** Run `callback` once the browser reports a connection again. */
export function whenOnline(callback: () => void): () => void {
  const run = () => {
    updateSession({ online: true });
    callback();
  };
  window.addEventListener("online", run);
  return () => window.removeEventListener("online", run);
}

export function markOffline(): void {
  updateSession({ online: false });
}

export function isOfflineError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "OfflineError");
}

export function isUnpairedError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "UnpairedError");
}

/**
 * Theme: "auto" defers to the system, the other two pin the palette.
 *
 * The palette lives in app.css and both are defined there; this only sets the
 * attribute that picks one, so a flash of the wrong theme is impossible when
 * the boot script runs before the first paint.
 */
export type ThemeName = "auto" | "light" | "dark";

export function applyTheme(theme: ThemeName): void {
  if (theme === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.dataset.theme = theme;
}

/** A skeleton block, so a slow LAN load does not look like an empty page. */
export function skeleton(rows = 3): HTMLElement {
  const host = el("div", "skeleton");
  for (let index = 0; index < rows; index += 1) host.appendChild(el("div", "skeleton-row"));
  return host;
}