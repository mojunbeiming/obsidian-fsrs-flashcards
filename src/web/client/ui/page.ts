/**
 * The pieces every screen shares: a title block, a section heading, tiles.
 *
 * Kept here rather than in CSS-only pseudo-elements so the structure is in the
 * DOM: a screen reader gets a real heading, and the tab bar's current tab is an
 * actual aria-current rather than a class that only looks right.
 */

import { append, el, type Child } from "./dom";
import { icon } from "./icons";

export interface PageHeaderOptions {
  title: string;
  subtitle?: string;
  /** Small text on the right, e.g. the date or a count. */
  meta?: string;
  /** Larger line above the title, used as a greeting. */
  eyebrow?: string;
}

export function pageHeader(options: PageHeaderOptions): HTMLElement {
  const header = el("header", "page-head");
  const text = el("div", "page-head-text");
  if (options.eyebrow) text.appendChild(el("p", "eyebrow", options.eyebrow));
  text.appendChild(el("h1", "page-title", options.title));
  if (options.subtitle) text.appendChild(el("p", "page-sub", options.subtitle));
  header.appendChild(text);
  if (options.meta) header.appendChild(el("span", "page-meta", options.meta));
  return header;
}

export function section(heading: string, extra?: Child, className = ""): HTMLElement {
  const host = el("section", "section " + className);
  const head = el("div", "section-head");
  head.appendChild(el("h2", "section-title", heading));
  if (extra) head.appendChild(el("div", "section-extra", extra));
  host.appendChild(head);
  return host;
}

export interface TileOptions {
  label: string;
  value: string;
  hint?: string;
  tone?: "plain" | "accent" | "muted";
}

export function tile(options: TileOptions): HTMLElement {
  const host = el("div", "tile" + (options.tone && options.tone !== "plain" ? " tone-" + options.tone : ""));
  host.appendChild(el("span", "tile-value", options.value));
  host.appendChild(el("span", "tile-label", options.label));
  if (options.hint) host.appendChild(el("span", "tile-hint", options.hint));
  return host;
}

export function emptyState(iconName: string, heading: string, body: string, action?: Child): HTMLElement {
  const host = el("div", "empty");
  const badge = el("div", "empty-icon");
  badge.appendChild(icon(iconName, 26));
  host.appendChild(badge);
  host.appendChild(el("p", "empty-title", heading));
  host.appendChild(el("p", "empty-body", body));
  if (action) append(host, action);
  return host;
}

export function chip(text: string, tone: "neutral" | "accent" | "warn" | "ok" = "neutral"): HTMLElement {
  return el("span", "chip tone-" + tone, text);
}

/** A row that behaves like a link: whole row tappable, chevron on the right. */
export function rowLink(options: {
  title: string;
  subtitle?: string;
  trailing?: Child;
  onClick: () => void;
  iconName?: string;
}): HTMLElement {
  const button = el("button", "row row-link");
  button.type = "button";
  if (options.iconName) {
    const badge = el("span", "row-icon");
    badge.appendChild(icon(options.iconName, 19));
    button.appendChild(badge);
  }
  const text = el("span", "row-text");
  text.appendChild(el("span", "row-title", options.title));
  if (options.subtitle) text.appendChild(el("span", "row-sub", options.subtitle));
  button.appendChild(text);
  if (options.trailing) button.appendChild(el("span", "row-trailing", options.trailing));
  button.appendChild(el("span", "row-chevron"));
  button.lastElementChild?.appendChild(icon("chevron", 16));
  button.addEventListener("click", options.onClick);
  return button;
}

/** A segmented control; used for deck filters and stats ranges. */
export function segmented<T extends string>(
  options: { value: T; label: string }[],
  current: T,
  onChange: (value: T) => void,
): HTMLElement {
  const host = el("div", "segmented");
  host.setAttribute("role", "tablist");
  // When the group has an "all" entry, tapping the armed segment disarms it.
  // Without this the only way back to "全部" was to find that chip again --
  // on a phone, one horizontal scroll away from where the thumb already was.
  const clearable = options.some((option) => option.value === "");
  let active: string = current;
  const buttons: { value: string; button: HTMLButtonElement }[] = [];
  const paint = (): void => {
    for (const entry of buttons) {
      entry.button.classList.toggle("is-active", entry.value === active);
      if (entry.value === active) entry.button.setAttribute("aria-selected", "true");
      else entry.button.removeAttribute("aria-selected");
    }
  };
  for (const option of options) {
    const button = el("button", "seg" + (option.value === current ? " is-active" : ""), option.label);
    button.type = "button";
    button.setAttribute("role", "tab");
    if (option.value === current) button.setAttribute("aria-selected", "true");
    // The control owns its own highlight: a caller that keeps its state in a URL
    // query has no reason to rebuild the whole toolbar just to move one ring,
    // and the screens that did not rebuild it looked like the tap did nothing.
    button.addEventListener("click", () => {
      const next = clearable && option.value === active ? "" : option.value;
      active = next;
      paint();
      onChange(next as T);
    });
    host.appendChild(button);
    buttons.push({ value: option.value, button });
  }
  return host;
}
