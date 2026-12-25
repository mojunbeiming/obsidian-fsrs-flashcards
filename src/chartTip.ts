/**
 * One shared tooltip for charts and achievement cards.
 *
 * Marks register content with setTip(); a single delegated controller positions
 * the layer, clamps it to the viewport, and supports pointer, keyboard and tap.
 */
export interface TipRow {
  label: string;
  value: string;
  tone?: string;
}

export interface TipContent {
  title: string;
  subtitle?: string;
  rows?: TipRow[];
  note?: string;
}

const contentByElement = new WeakMap<Element, TipContent>();
let tipEl: HTMLElement | null = null;
let active: Element | null = null;

function ensureTip(): HTMLElement {
  if (tipEl && tipEl.isConnected) return tipEl;
  const element = document.createElement("div");
  element.className = "sfc-chart-tip";
  element.setAttribute("role", "tooltip");
  document.body.appendChild(element);
  tipEl = element;
  return element;
}

export function setTip(element: Element, content: TipContent, focusable = false): void {
  install();
  contentByElement.set(element, content);
  element.setAttribute("data-sfc-tip", "1");
  if (focusable && element instanceof SVGElement) {
    element.setAttribute("tabindex", "0");
    // Do not turn an interactive mark into role=img: a screen reader then
    // announces a picture instead of a button and the keyboard cannot activate
    // it. Only supply a role when the caller did not already choose one.
    if (!element.getAttribute("role")) element.setAttribute("role", "button");
    if (!element.getAttribute("aria-label")) element.setAttribute("aria-label", content.title);
  }
}

export function showTip(content: TipContent, clientX: number, clientY: number): void {
  const element = ensureTip();
  element.empty();
  element.createDiv({ cls: "sfc-tip-title", text: content.title });
  if (content.subtitle) element.createDiv({ cls: "sfc-tip-sub", text: content.subtitle });
  if (content.rows?.length) {
    const rows = element.createDiv({ cls: "sfc-tip-rows" });
    for (const row of content.rows) {
      const line = rows.createDiv({ cls: "sfc-tip-row" });
      if (row.tone) line.createSpan({ cls: "sfc-tip-dot is-" + row.tone });
      line.createSpan({ cls: "sfc-tip-label", text: row.label });
      line.createSpan({ cls: "sfc-tip-value", text: row.value });
    }
  }
  if (content.note) element.createDiv({ cls: "sfc-tip-note", text: content.note });
  element.addClass("is-visible");
  const rect = element.getBoundingClientRect();
  const margin = 12;
  let left = clientX + 14;
  let top = clientY + 14;
  if (left + rect.width > window.innerWidth - margin) left = clientX - rect.width - 14;
  if (top + rect.height > window.innerHeight - margin) top = clientY - rect.height - 14;
  element.style.left = Math.max(margin, left) + "px";
  element.style.top = Math.max(margin, top) + "px";
}

export function hideTip(): void {
  active = null;
  if (tipEl) tipEl.removeClass("is-visible");
}

function contentFor(target: EventTarget | null): { element: Element; content: TipContent } | null {
  if (!(target instanceof Element)) return null;
  const element = target.closest("[data-sfc-tip]");
  if (!element) return null;
  const content = contentByElement.get(element);
  return content ? { element, content } : null;
}

/**
 * Install the single delegated controller once.
 *
 * The listeners live on document.body, which outlives the plugin. Without a
 * dispose path every disable/enable cycle added another controller, and the
 * second one's tooltip fought the first. main.onunload calls disposeTip().
 */
let cleanups: Array<() => void> | null = null;

function install(): void {
  if (cleanups || typeof document === "undefined") return;
  let lastTarget: Element | null = null;
  const onOver = (event: PointerEvent) => {
    const found = contentFor(event.target);
    if (!found) return;
    if (found.element !== lastTarget) {
      lastTarget = found.element;
      active = found.element;
    }
    showTip(found.content, event.clientX, event.clientY);
  };
  const onOut = (event: PointerEvent) => {
    const found = contentFor(event.target);
    if (!found) return;
    const next = event.relatedTarget;
    if (next instanceof Node && found.element.contains(next)) return;
    if (active === found.element) {
      lastTarget = null;
      hideTip();
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    const found = contentFor(event.target);
    if (!found) return;
    const rect = found.element.getBoundingClientRect();
    showTip(found.content, rect.right, rect.top + rect.height / 2);
  };
  const onFocusOut = () => hideTip();
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse") return;
    const found = contentFor(event.target);
    if (found) showTip(found.content, event.clientX, event.clientY);
    else hideTip();
  };
  const onScroll = () => hideTip();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") hideTip();
  };
  document.body.addEventListener("pointerover", onOver);
  document.body.addEventListener("pointerout", onOut);
  document.body.addEventListener("focusin", onFocusIn);
  document.body.addEventListener("focusout", onFocusOut);
  document.body.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("scroll", onScroll, true);
  document.addEventListener("keydown", onKeyDown);
  cleanups = [
    () => document.body.removeEventListener("pointerover", onOver),
    () => document.body.removeEventListener("pointerout", onOut),
    () => document.body.removeEventListener("focusin", onFocusIn),
    () => document.body.removeEventListener("focusout", onFocusOut),
    () => document.body.removeEventListener("pointerdown", onPointerDown),
    () => window.removeEventListener("scroll", onScroll, true),
    () => document.removeEventListener("keydown", onKeyDown),
  ];
}

/** Remove the delegated controller and the tooltip layer (called on unload). */
export function disposeTip(): void {
  for (const cleanup of cleanups ?? []) cleanup();
  cleanups = null;
  tipEl?.remove();
  tipEl = null;
  active = null;
  document.body.classList.remove("sfc-tip-open");
}
