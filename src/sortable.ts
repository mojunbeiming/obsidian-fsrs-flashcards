/**
 * Pointer-driven row sorting.
 *
 * One implementation for the card-list detail page and both editor modals:
 * drag starts only from a handle, a ghost follows the pointer, an insertion
 * line shows the exact drop point, edges auto-scroll, and the keyboard can move
 * a row with Alt+ArrowUp / Alt+ArrowDown.
 */
export interface SortableOptions {
  rowSelector: string;
  handleSelector: string;
  /** Called with the row's data-sort-id and its final index. */
  onReorder: (id: string, toIndex: number) => void;
  /** False disables starting a drag (for example while a filter is active). */
  enabled?: () => boolean;
  /** The element that scrolls while dragging; defaults to the container. */
  scroller?: () => HTMLElement | null;
}

interface DragState {
  row: HTMLElement;
  id: string;
  from: number;
  pointerId: number;
  ghost: HTMLElement;
  offsetY: number;
  lastY: number;
  frame: number | null;
  to: number;
}

const AUTO_SCROLL_EDGE = 44;
const AUTO_SCROLL_STEP = 12;

function rowId(row: HTMLElement): string {
  return row.dataset.sortId ?? "";
}

export function makeSortable(container: HTMLElement, options: SortableOptions): () => void {
  container.classList.add("sfc-sortable");
  const line = document.createElement("div");
  line.className = "sfc-sort-line";
  line.setAttribute("aria-hidden", "true");
  container.appendChild(line);

  let state: DragState | null = null;

  const rows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>(options.rowSelector));
  const scroller = (): HTMLElement | null => (options.scroller ? options.scroller() : container);

  const placeLine = (to: number): void => {
    const list = rows();
    const target = list[to];
    let top = 0;
    if (target) top = target.offsetTop - 1;
    else {
      const last = list[list.length - 1];
      top = last ? last.offsetTop + last.offsetHeight : 0;
    }
    line.style.top = top + "px";
  };

  const insertionIndex = (clientY: number): number => {
    if (!state) return 0;
    const list = rows();
    let candidate = list.length;
    for (let index = 0; index < list.length; index += 1) {
      const row = list[index];
      if (row === state.row) continue;
      const rect = row.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        candidate = index;
        break;
      }
    }
    let to = candidate - (state.from < candidate ? 1 : 0);
    to = Math.max(0, Math.min(list.length - 1, to));
    return to;
  };

  const scrollTick = (): void => {
    if (!state) return;
    const host = scroller();
    if (!host) {
      state.frame = null;
      return;
    }
    const rect = host.getBoundingClientRect();
    const canScroll = host.scrollHeight > host.clientHeight + 4;
    const up = state.lastY < rect.top + AUTO_SCROLL_EDGE;
    const down = state.lastY > rect.bottom - AUTO_SCROLL_EDGE;
    if (canScroll) {
      if (up) host.scrollTop -= AUTO_SCROLL_STEP;
      else if (down) host.scrollTop += AUTO_SCROLL_STEP;
    } else if (up) {
      window.scrollBy(0, -AUTO_SCROLL_STEP);
    } else if (down) {
      window.scrollBy(0, AUTO_SCROLL_STEP);
    }
    state.frame = window.requestAnimationFrame(scrollTick);
  };

  const finish = (commit: boolean): void => {
    if (!state) return;
    const { row, ghost, pointerId, to, from, id, frame } = state;
    if (frame != null) window.cancelAnimationFrame(frame);
    ghost.remove();
    line.classList.remove("is-visible");
    row.classList.remove("is-dragging");
    document.body.classList.remove("sfc-dragging-active");
    state = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKeyDown);
    if (pointerId >= 0 && row.hasPointerCapture?.(pointerId)) row.releasePointerCapture(pointerId);
    if (commit && to !== from) options.onReorder(id, to);
  };

  const onMove = (event: PointerEvent): void => {
    if (!state) return;
    const ghost = state.ghost;
    ghost.style.top = event.clientY - state.offsetY + "px";
    state.lastY = event.clientY;
    const to = insertionIndex(event.clientY);
    state.to = to;
    placeLine(to);
  };

  const onUp = (): void => finish(true);
  const onCancel = (): void => finish(false);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (options.enabled && !options.enabled()) return;
    const target = event.target as HTMLElement | null;
    const handle = target?.closest<HTMLElement>(options.handleSelector);
    if (!handle || !container.contains(handle)) return;
    const row = handle.closest<HTMLElement>(options.rowSelector);
    if (!row || !container.contains(row)) return;
    event.preventDefault();
    const list = rows();
    const from = list.indexOf(row);
    if (from < 0) return;
    const rect = row.getBoundingClientRect();
    const ghost = row.cloneNode(true) as HTMLElement;
    ghost.classList.add("sfc-drag-ghost");
    ghost.classList.remove("is-dragging");
    ghost.style.setProperty("--sfc-ghost-width", rect.width + "px");
    ghost.style.setProperty("--sfc-ghost-height", rect.height + "px");
    ghost.style.left = rect.left + "px";
    ghost.style.top = rect.top + "px";
    document.body.appendChild(ghost);
    row.classList.add("is-dragging");
    document.body.classList.add("sfc-dragging-active");
    line.classList.add("is-visible");
    state = {
      row,
      id: rowId(row),
      from,
      pointerId: event.pointerId,
      ghost,
      offsetY: event.clientY - rect.top,
      lastY: event.clientY,
      frame: null,
      to: from,
    };
    placeLine(from);
    if (handle.setPointerCapture) {
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // The window listeners still receive the gesture.
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
    state.frame = window.requestAnimationFrame(scrollTick);
  };

  const onHandleKey = (event: KeyboardEvent): void => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    if (options.enabled && !options.enabled()) return;
    const target = event.target as HTMLElement | null;
    const handle = target?.closest<HTMLElement>(options.handleSelector);
    if (!handle || !container.contains(handle)) return;
    const row = handle.closest<HTMLElement>(options.rowSelector);
    if (!row) return;
    const list = rows();
    const from = list.indexOf(row);
    const to = event.key === "ArrowUp" ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= list.length) return;
    event.preventDefault();
    const id = rowId(row);
    options.onReorder(id, to);
    window.requestAnimationFrame(() => {
      const next = container.querySelector<HTMLElement>('[data-sort-id="' + id + '"] ' + options.handleSelector);
      next?.focus();
    });
  };

  container.addEventListener("pointerdown", onPointerDown);
  container.addEventListener("keydown", onHandleKey);

  return () => {
    finish(false);
    container.removeEventListener("pointerdown", onPointerDown);
    container.removeEventListener("keydown", onHandleKey);
    line.remove();
  };
}
