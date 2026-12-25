/**
 * A one-line explanation on hover or focus.
 *
 * The card preview answers "what is in this row"; this answers "what does that
 * word mean" for the words the UI has to abbreviate (fog, exploring, 稳固,
 * 复习 3). It is deliberately not a second preview: one line of text, no
 * actions, dismissed as soon as the pointer leaves.
 */

import { el } from "./dom";

const DELAY = 320;

let host: HTMLElement | null = null;
let timer: number | null = null;

function node(): HTMLElement {
  if (!host) {
    host = el("div", "tip");
    host.setAttribute("role", "tooltip");
    host.hidden = true;
    document.body.appendChild(host);
  }
  return host;
}

function hide(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  const tip = node();
  tip.hidden = true;
  tip.classList.remove("is-open");
}

function place(anchor: HTMLElement, text: string): void {
  const tip = node();
  tip.textContent = text;
  tip.hidden = false;
  const box = anchor.getBoundingClientRect();
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const gap = 8;
  let x = box.left + box.width / 2 - width / 2;
  x = Math.max(8, Math.min(window.innerWidth - width - 8, x));
  let y = box.top - height - gap;
  if (y < 8) y = box.bottom + gap;
  tip.style.left = Math.round(x) + "px";
  tip.style.top = Math.round(y) + "px";
  tip.classList.add("is-open");
}

/** Attach a tip to an element; the text is read lazily so it can change. */
export function attachTip(anchor: HTMLElement, text: () => string): void {
  if (typeof matchMedia === "function" && !matchMedia("(hover: hover)").matches) return;
  const show = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      const value = text();
      if (value) place(anchor, value);
    }, DELAY);
  };
  anchor.addEventListener("pointerenter", show);
  anchor.addEventListener("pointerleave", hide);
  anchor.addEventListener("focus", show);
  anchor.addEventListener("blur", hide);
  anchor.addEventListener("pointerdown", hide);
  window.addEventListener("scroll", hide, { passive: true });
}
