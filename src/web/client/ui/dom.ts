/**
 * DOM, as a handful of functions.
 *
 * The page is built from nodes, never from HTML strings assembled out of card
 * content: card prompts are already sanitised server-side, but a single
 * `innerHTML` on a live element is how that guarantee gets lost in a later
 * refactor. `raw()` is the one deliberate door for HTML that the server vouches
 * for, and it is named so that every use is visible.
 */

export type Child = Node | string | null | undefined | false;

/** Create an element with class names, attributes and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  children?: Child | Child[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  append(node, children);
  return node;
}

export function append(parent: Node, children?: Child | Child[]): void {
  if (children === null || children === undefined || children === false) return;
  if (Array.isArray(children)) {
    for (const child of children) append(parent, child);
    return;
  }
  parent.appendChild(typeof children === "string" ? document.createTextNode(children) : children);
}

/** An element carrying server-rendered card HTML. */
export function raw(html: string, className?: string): HTMLDivElement {
  const node = document.createElement("div");
  if (className) node.className = className;
  node.innerHTML = html;
  return node;
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function on<K extends keyof HTMLElementEventMap>(
  node: HTMLElement,
  type: K,
  handler: (event: HTMLElementEventMap[K]) => void,
): void {
  node.addEventListener(type, handler as EventListener);
}

/** Escape text for the few places a string must reach an attribute or label. */
export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Parse "A,C" or "2" into option indices. */
export function parseSelection(text: string, max: number): number[] {
  const out: number[] = [];
  for (const piece of text.split(/[\s,，、|]+/)) {
    const token = piece.trim().toUpperCase();
    if (!token) continue;
    const code = token.charCodeAt(0) - 65;
    const index = token.length === 1 && code >= 0 && code < 26 ? code : Number(token) - 1;
    if (Number.isInteger(index) && index >= 0 && index < max && !out.includes(index)) out.push(index);
  }
  return out.sort((a, b) => a - b);
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
