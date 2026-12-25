/**
 * Drag to reorder, on a finger as well as a mouse.
 *
 * HTML5 drag-and-drop is not used on purpose: it does not fire on touch at all
 * on Android Chrome, which is the device this page exists for. Pointer events
 * with a short hold do, and the hold is what keeps a drag from stealing an
 * ordinary vertical scroll -- a list you cannot scroll is worse than a list you
 * cannot reorder.
 *
 * The visual preview is the real DOM: the dragged row is moved between its
 * neighbours as the finger passes them, so the drop index is simply where the
 * row ended up rather than a second model of the layout.
 */

const HOLD_MS = 240;
const SLOP_PX = 8;

export interface SortableOptions {
  /** Rows in visual order; called after every DOM change. */
  items: () => HTMLElement[];
  /** The row was dropped at `to`; the caller persists and re-renders on failure. */
  onMove: (from: number, to: number) => void;
  /** Rows matching this selector are ignored (buttons inside a row, etc.). */
  ignore?: string;
}

/** Makes the children of `container` reorderable. Returns a teardown. */
export function makeSortable(container: HTMLElement, options: SortableOptions): () => void {
  let timer: number | null = null;
  let pressed: HTMLElement | null = null;
  let startY = 0;
  let startX = 0;
  let dragging = false;
  let startIndex = -1;

  const clearTimer = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  const release = (): void => {
    clearTimer();
    if (dragging) container.classList.remove("is-drag-active");
    if (pressed) pressed.classList.remove("is-dragging");
    pressed = null;
    dragging = false;
    startIndex = -1;
    container.removeAttribute("data-drag");
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const row = target.closest<HTMLElement>("[data-sortable]");
    if (!row || !container.contains(row)) return;
    if (options.ignore && target.closest(options.ignore)) return;
    pressed = row;
    startY = event.clientY;
    startX = event.clientX;
    startIndex = options.items().indexOf(row);
    clearTimer();
    timer = window.setTimeout(() => {
      if (!pressed) return;
      dragging = true;
      container.classList.add("is-drag-active");
      pressed.classList.add("is-dragging");
      container.setAttribute("data-drag", "1");
    }, HOLD_MS);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!pressed) return;
    if (!dragging) {
      // Moving before the hold elapses means the person is scrolling.
      if (Math.abs(event.clientY - startY) > SLOP_PX || Math.abs(event.clientX - startX) > SLOP_PX) release();
      return;
    }
    event.preventDefault();
    const rows = options.items().filter((row) => row !== pressed);
    const y = event.clientY;
    let insertAfter: HTMLElement | null = null;
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (y > box.top + box.height / 2) insertAfter = row;
    }
    const current = pressed;
    if (insertAfter) {
      if (insertAfter.nextElementSibling !== current) insertAfter.after(current);
    } else if (rows.length) {
      const first = rows[0];
      if (first !== current) first.before(current);
    }
  };

  const onPointerUp = (): void => {
    if (!pressed) return;
    const moved = dragging;
    const row = pressed;
    // release() clears startIndex, so the drop index has to be read before it:
    // reading it afterwards made every drop a no-op that persisted nothing.
    const from = startIndex;
    release();
    if (!moved) return;
    const to = options.items().indexOf(row);
    if (to >= 0 && from >= 0 && to !== from) options.onMove(from, to);
  };

  // A drag that ended on a row must not also open the row it started on.
  const onClick = (event: MouseEvent): void => {
    if (container.getAttribute("data-drag") === "1") {
      event.preventDefault();
      event.stopPropagation();
      container.removeAttribute("data-drag");
    }
  };

  container.addEventListener("pointerdown", onPointerDown);
  container.addEventListener("pointermove", onPointerMove, { passive: false });
  container.addEventListener("pointerup", onPointerUp);
  container.addEventListener("pointercancel", release);
  container.addEventListener("pointerleave", onPointerUp);
  container.addEventListener("click", onClick, true);

  return () => {
    release();
    container.removeEventListener("pointerdown", onPointerDown);
    container.removeEventListener("pointermove", onPointerMove);
    container.removeEventListener("pointerup", onPointerUp);
    container.removeEventListener("pointercancel", release);
    container.removeEventListener("pointerleave", onPointerUp);
    container.removeEventListener("click", onClick, true);
  };
}
