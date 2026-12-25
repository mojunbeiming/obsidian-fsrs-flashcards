/**
 * A floating preview of one card or task, without leaving the list.
 *
 * Three ways in, because there are three kinds of pointer:
 *   - hover, after a short delay, so sweeping the mouse over a list does not
 *     flash a panel per row;
 *   - keyboard focus, which is what makes the same affordance reachable without
 *     a mouse;
 *   - long press on touch, because a phone has no hover at all.
 *
 * Everything is measured before it is shown: the panel flips above the anchor
 * when there is no room below, and is clamped into the viewport. It is
 * `position: fixed` on purpose -- an absolutely positioned panel inside a
 * scrolling list is clipped by the nearest scroll container.
 */

import { el } from "./dom";
import { clear } from "./dom";
import { prefersReducedMotion } from "./dom";

export interface PreviewContent {
  /** The heading line, usually a card's prompt text or a task's description. */
  title: string;
  /** Small caps line above the title: deck name, task file, kind. */
  eyebrow?: string;
  /** Plain-text body, cut by the caller. Never HTML from a card. */
  body?: string;
  tags?: string[];
  hint?: string;
}

export type PreviewLoader = () => Promise<PreviewContent | null> | PreviewContent | null;

const HOVER_DELAY = 200;
const PRESS_DELAY = 400;
const MAX_WIDTH = 340;
const GAP = 10;

let host: HTMLDivElement | null = null;
let openFor: HTMLElement | null = null;
let timer: number | null = null;
let request = 0;

function ensureHost(): HTMLDivElement {
  if (host) return host;
  host = el("div", "preview");
  host.hidden = true;
  host.setAttribute("role", "tooltip");
  host.addEventListener("pointerdown", (event) => event.preventDefault());
  document.body.appendChild(host);
  window.addEventListener("scroll", hidePreview, { passive: true, capture: true });
  window.addEventListener("resize", hidePreview);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hidePreview();
  });
  document.addEventListener("pointerdown", hidePreview, { capture: true });
  return host;
}

export function hidePreview(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  request += 1;
  openFor = null;
  if (host) host.hidden = true;
}

function place(anchor: HTMLElement): void {
  if (!host) return;
  const box = anchor.getBoundingClientRect();
  const panel = host.getBoundingClientRect();
  const width = Math.min(MAX_WIDTH, window.innerWidth - 24);
  host.style.width = width + "px";
  const left = Math.min(Math.max(12, box.left), Math.max(12, window.innerWidth - width - 12));
  const below = box.bottom + GAP;
  const above = box.top - panel.height - GAP;
  const top = below + panel.height < window.innerHeight - 12 ? below : Math.max(12, above);
  host.style.left = left + "px";
  host.style.top = top + "px";
}

function paint(content: PreviewContent): void {
  if (!host) return;
  clear(host);
  const card = el("div", "preview-card");
  if (content.eyebrow) card.appendChild(el("p", "preview-eyebrow", content.eyebrow));
  card.appendChild(el("p", "preview-title", content.title));
  if (content.body) card.appendChild(el("p", "preview-body", content.body));
  if (content.tags && content.tags.length) {
    const tags = el("div", "preview-tags");
    for (const tag of content.tags.slice(0, 5)) tags.appendChild(el("span", "chip", "#" + tag));
    card.appendChild(tags);
  }
  card.appendChild(el("p", "preview-hint", content.hint ?? "点开看完整内容"));
  host.appendChild(card);
}

async function show(anchor: HTMLElement, load: PreviewLoader): Promise<void> {
  const token = (request += 1);
  openFor = anchor;
  const content = await load();
  if (token !== request || !content) return;
  const panel = ensureHost();
  paint(content);
  panel.hidden = false;
  panel.style.width = Math.min(MAX_WIDTH, window.innerWidth - 24) + "px";
  place(anchor);
  // Re-place once the content has laid out: the first measurement ran with the
  // panel still hidden, so its height was zero and "above" was wrong.
  place(anchor);
  if (!prefersReducedMotion()) panel.classList.add("is-open");
}

/**
 * Wire one row to a preview. Returns a cleanup function.
 *
 * The same loader is used for all three gestures; the caller caches whatever is
 * expensive (a card fetch) so a hover storm is one request per card.
 */
export function attachPreview(anchor: HTMLElement, load: PreviewLoader): () => void {
  const cancel = () => hidePreview();
  const hover = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => void show(anchor, load), HOVER_DELAY);
  };
  const press = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => void show(anchor, load), PRESS_DELAY);
  };
  const focus = () => void show(anchor, load);

  anchor.addEventListener("pointerenter", hover);
  anchor.addEventListener("pointerleave", cancel);
  anchor.addEventListener("pointerdown", press);
  anchor.addEventListener("pointerup", cancel);
  anchor.addEventListener("pointercancel", cancel);
  anchor.addEventListener("focus", focus);
  anchor.addEventListener("blur", cancel);

  return () => {
    anchor.removeEventListener("pointerenter", hover);
    anchor.removeEventListener("pointerleave", cancel);
    anchor.removeEventListener("pointerdown", press);
    anchor.removeEventListener("pointerup", cancel);
    anchor.removeEventListener("pointercancel", cancel);
    anchor.removeEventListener("focus", focus);
    anchor.removeEventListener("blur", cancel);
    if (openFor === anchor) hidePreview();
  };
}
