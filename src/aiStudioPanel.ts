/**
 * The AI card workspace as a floating panel.
 *
 * The requirement was "does not get in the way", and that rules out an
 * Obsidian Modal: a modal draws a backdrop over the workspace, dims the note
 * the cards are being made from, and closes when you click outside it. This is a
 * fixed-position element instead -- nothing is dimmed, the note beside it stays
 * clickable and typeable, an outside click does not throw away work in
 * progress, and opening it never moves the caret out of the editor.
 *
 * What it keeps from a dialog: a title bar, a close button, Escape, drag to
 * move, and a corner grip to resize. It sits at `--layer-popover` so menus,
 * notices and modals still cover it -- a dialog opened *from* the panel must be
 * on top of it, not behind it.
 *
 * The content is `AiStudioPane`, the same object the tab shell mounts, so the
 * two hosts cannot drift apart.
 */

import { setIcon } from "obsidian";
import type SfcFlashcards from "./main";
import { AiStudioPane } from "./aiStudioPane";

const MARGIN = 32;
const MIN_WIDTH = 480;
const MIN_HEIGHT = 320;

interface Geometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the panel was left, for this session.
 *
 * Session memory rather than a saved setting on purpose: where a window sits is
 * not a preference, and persisting it would put a UI coordinate into the
 * plugin's data file and its settings contract.
 */
let remembered: Geometry | null = null;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Bottom-right of the viewport, one margin in from every edge. */
function defaultGeometry(): Geometry {
  const width = Math.min(1080, window.innerWidth - MARGIN * 2);
  const height = Math.min(720, window.innerHeight - MARGIN * 2);
  return {
    left: Math.max(MARGIN, window.innerWidth - width - MARGIN),
    top: Math.max(MARGIN, window.innerHeight - height - MARGIN),
    width,
    height,
  };
}

/** Keep a remembered or dragged rectangle inside the current window. */
function fitToViewport(geometry: Geometry): Geometry {
  const width = clamp(geometry.width, MIN_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - MARGIN));
  const height = clamp(geometry.height, MIN_HEIGHT, Math.max(MIN_HEIGHT, window.innerHeight - MARGIN));
  return {
    width,
    height,
    left: clamp(geometry.left, 0, Math.max(0, window.innerWidth - width)),
    top: clamp(geometry.top, 0, Math.max(0, window.innerHeight - height)),
  };
}

export class AiStudioPanel {
  private readonly rootEl: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly pane: AiStudioPane;
  private readonly closeButton: HTMLButtonElement;
  private readonly shrinkButton: HTMLButtonElement;
  private readonly gripEl: HTMLDivElement;
  private geometry: Geometry;
  private minimized = false;
  private closed = false;
  /** Removes whatever listener the drag or resize in progress installed. */
  private endGesture: (() => void) | null = null;

  constructor(private readonly plugin: SfcFlashcards) {
    this.geometry = fitToViewport(remembered ?? defaultGeometry());
    this.rootEl = document.body.createDiv({ cls: "sfc-aiw-panel" });
    this.rootEl.setAttr("role", "dialog");
    this.rootEl.setAttr("aria-label", "AI 制卡工作台");

    // The chrome bar: a grip, a drag surface and two window controls. The
    // pane below it brings its own heading, so there is no second title here.
    const bar = this.rootEl.createDiv({ cls: "sfc-aiw-panel-bar" });
    bar.setAttr("title", "拖动移动面板");
    const grip = bar.createSpan({ cls: "sfc-aiw-panel-grip-icon" });
    setIcon(grip, "grip-horizontal");
    const controls = bar.createDiv({ cls: "sfc-aiw-panel-controls" });

    this.shrinkButton = controls.createEl("button", {
      cls: "sfc-aiw-panel-control",
      attr: { type: "button", "aria-label": "收起面板", title: "收起" },
    });
    setIcon(this.shrinkButton, "minimize-2");
    this.shrinkButton.onclick = () => this.toggleMinimized();

    this.closeButton = controls.createEl("button", {
      cls: "sfc-aiw-panel-control",
      attr: { type: "button", "aria-label": "关闭面板", title: "关闭" },
    });
    setIcon(this.closeButton, "x");
    this.closeButton.onclick = () => this.close();

    this.bodyEl = this.rootEl.createDiv({ cls: "sfc-aiw-panel-body" });
    this.pane = new AiStudioPane(this.plugin, this.bodyEl);

    this.gripEl = this.rootEl.createDiv({ cls: "sfc-aiw-panel-corner" });
    this.gripEl.setAttr("title", "拖动调整大小");

    bar.addEventListener("pointerdown", (event) => this.startDrag(event));
    this.gripEl.addEventListener("pointerdown", (event) => this.startResize(event));
    this.rootEl.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      // Escape belongs to whatever the caret is in while a field has focus
      // (the pane's own textareas use it to leave a picker), so it only closes
      // the panel from the panel's own chrome.
      if (isTextEntry(event.target)) return;
      event.preventDefault();
      this.close();
    });

    this.applyGeometry();
    this.pane.open();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Focus nothing: the panel is used beside the note, not instead of it. */
  reveal(): void {
    if (this.closed) return;
    if (this.minimized) this.toggleMinimized();
    // A selection handed over while the panel was already open would otherwise
    // sit in the pending field forever: `open()` runs once.
    this.pane.refreshFromPending();
    this.rootEl.addClass("sfc-aiw-panel-attention");
    window.setTimeout(() => this.rootEl.removeClass("sfc-aiw-panel-attention"), 600);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.endGesture?.();
    this.endGesture = null;
    remembered = this.geometry;
    this.rootEl.remove();
  }

  private toggleMinimized(): void {
    this.minimized = !this.minimized;
    this.rootEl.toggleClass("sfc-aiw-panel-min", this.minimized);
    this.rootEl.toggleClass("is-minimized", this.minimized);
    setIcon(this.shrinkButton, this.minimized ? "maximize-2" : "minimize-2");
    const label = this.minimized ? "展开面板" : "收起面板";
    this.shrinkButton.setAttr("aria-label", label);
    this.shrinkButton.setAttr("title", this.minimized ? "展开" : "收起");
    this.applyGeometry();
  }

  private applyGeometry(): void {
    this.rootEl.style.left = `${Math.round(this.geometry.left)}px`;
    this.rootEl.style.top = `${Math.round(this.geometry.top)}px`;
    this.rootEl.style.width = `${Math.round(this.geometry.width)}px`;
    // Cleared rather than set to a number so the CSS `height: auto` collapses
    // the panel to its bar when minimized; an inline height would win over it.
    this.rootEl.style.height = this.minimized ? "" : `${Math.round(this.geometry.height)}px`;
  }

  private startDrag(event: PointerEvent): void {
    if (event.button !== 0 || this.minimized) return;
    // Window controls are not drag handles.
    if (event.target instanceof HTMLElement && event.target.closest("button")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const from = { left: this.geometry.left, top: this.geometry.top };
    event.preventDefault();
    this.trackGesture((moveEvent) => {
      this.geometry = fitToViewport({
        ...this.geometry,
        left: from.left + (moveEvent.clientX - startX),
        top: from.top + (moveEvent.clientY - startY),
      });
      this.applyGeometry();
    });
  }

  private startResize(event: PointerEvent): void {
    if (event.button !== 0 || this.minimized) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const from = { width: this.geometry.width, height: this.geometry.height };
    event.preventDefault();
    event.stopPropagation();
    this.trackGesture((moveEvent) => {
      this.geometry = fitToViewport({
        ...this.geometry,
        width: from.width + (moveEvent.clientX - startX),
        height: from.height + (moveEvent.clientY - startY),
      });
      this.applyGeometry();
    });
  }

  /** Follow one pointer until it is released, then stop following it. */
  private trackGesture(onMove: (event: PointerEvent) => void): void {
    this.endGesture?.();
    const move = (event: PointerEvent): void => onMove(event);
    const finish = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      this.endGesture = null;
      remembered = this.geometry;
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    this.endGesture = finish;
  }
}

/** A field where Escape means "leave this field", not "close the window". */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}