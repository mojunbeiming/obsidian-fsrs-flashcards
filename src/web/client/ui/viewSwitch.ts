/**
 * The three-state display control: rows, a wall, or dense rows.
 *
 * It is a group of toggle buttons rather than a select because the state is
 * visible at a glance and one tap is the whole interaction; aria-pressed is the
 * state, so the stylesheet and assistive technology read the same attribute.
 */

import { el } from "./dom";
import { icon } from "./icons";
import { VIEW_LABEL, VIEW_MODES, type ViewMode } from "../lib/viewMode";

const ICON: Record<ViewMode, string> = {
  list: "viewList",
  grid: "viewGrid",
  compact: "viewCompact",
};

export function viewSwitch(current: ViewMode, onChange: (mode: ViewMode) => void): HTMLElement {
  const wrap = el("div", "view-switch");
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "显示方式");
  const buttons = new Map<ViewMode, HTMLButtonElement>();
  for (const mode of VIEW_MODES) {
    const button = el("button", "view-switch-btn");
    button.type = "button";
    button.setAttribute("aria-pressed", String(mode === current));
    button.setAttribute("aria-label", VIEW_LABEL[mode]);
    button.title = VIEW_LABEL[mode];
    button.appendChild(icon(ICON[mode], 16));
    button.addEventListener("click", () => {
      for (const [candidate, node] of buttons) node.setAttribute("aria-pressed", String(candidate === mode));
      onChange(mode);
    });
    wrap.appendChild(button);
    buttons.set(mode, button);
  }
  return wrap;
}
