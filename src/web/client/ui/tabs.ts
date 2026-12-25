/**
 * The second row of navigation inside a tab.
 *
 * 卡片 is two screens (the library and the saved lists) and "which of the two"
 * is a navigation question, not a filter: it changes the page, so it is a
 * link-like control with aria-current, kept out of the bottom bar where the
 * five top-level destinations already live.
 */

import { el } from "./dom";
import { icon } from "./icons";
import { go } from "../store";

export interface ModuleTab {
  route: string;
  label: string;
  iconName: string;
  badge?: string;
}

export function moduleTabs(tabs: ModuleTab[], current: string): HTMLElement {
  const nav = el("nav", "module-tabs");
  nav.setAttribute("aria-label", "卡片模块");
  for (const tab of tabs) {
    const button = el("button", "module-tab");
    button.type = "button";
    button.appendChild(icon(tab.iconName, 18));
    button.appendChild(el("span", "module-tab-label", tab.label));
    if (tab.badge) button.appendChild(el("span", "module-tab-badge", tab.badge));
    if (tab.route === current) {
      button.classList.add("is-active");
      button.setAttribute("aria-current", "page");
    }
    button.addEventListener("click", () => go(tab.route));
    nav.appendChild(button);
  }
  return nav;
}
