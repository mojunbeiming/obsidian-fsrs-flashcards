/**
 * The wrong-card list: what keeps coming back, and what is finally sticking.
 *
 * This is the one screen that exists mainly because a phone is good at it:
 * sitting on a bus, scrolling the cards that beat you last week, then tapping
 * one to see it again. The desktop plugin can show the same list, but it costs
 * a click through the command palette.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebWrong, WebWrongEntry } from "../../protocol";
import { go, session, toast } from "../store";
import { el } from "../ui/dom";
import { num } from "../ui/format";
import { emptyState, pageHeader, section, segmented } from "../ui/page";

type Filter = "all" | "hard";

export async function wrongPage(_context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  let filter: Filter = "all";
  let data: WebWrong | null = null;
  let error: string | null = null;

  const host = el("div", "page page-wrong");
  const headHost = el("div", "page-head-host");
  const bodyHost = el("div", "page-body");
  host.appendChild(headHost);
  host.appendChild(bodyHost);

  try {
    data = await api.wrong(80);
  } catch (caught) {
    if (caught instanceof OfflineError) {
      session.online = false;
      error = "连不上电脑，错题列表需要服务器算。";
    } else if (caught instanceof ApiError) {
      error = caught.message;
    }
  }

  function render(): void {
    headHost.replaceChildren(pageHeader({
      title: "错题",
      eyebrow: data ? num(data.total) + " 张卡出过错" : undefined,
      subtitle: "按最近出错排序；连续答对两次会从这里消失",
    }));
    bodyHost.replaceChildren();

    if (error) {
      const card = el("div", "card notice notice-warn");
      card.appendChild(el("p", "notice-text", error));
      bodyHost.appendChild(card);
      return;
    }
    if (!data) return;

    const entries = filter === "hard"
      ? data.entries.filter((entry) => entry.correctStreak === 0)
      : data.entries;
    bodyHost.appendChild(segmented<Filter>(
      [
        { value: "all", label: "全部" },
        { value: "hard", label: "还没稳住" },
      ],
      filter,
      (value) => {
        filter = value;
        render();
      },
    ));

    if (!entries.length) {
      bodyHost.appendChild(emptyState(
        "check",
        filter === "hard" ? "没有一直错的卡" : "还没有错题",
        filter === "hard" ? "连续答对的卡已经从这份列表里退场了。" : "答错一次后，卡片会出现在这里。",
      ));
      return;
    }

    const list = section(filter === "hard" ? "还没稳住" : "全部错题", el("span", "section-count", String(entries.length)));
    for (const entry of entries) list.appendChild(wrongRow(entry));
    bodyHost.appendChild(list);

    const practice = el("button", "btn btn-primary btn-wide", "复习这些牌组");
    practice.type = "button";
    practice.addEventListener("click", () => go("review"));
    bodyHost.appendChild(practice);
  }

  function wrongRow(entry: WebWrongEntry): HTMLElement {
    const row = el("div", "wrong-row");
    const text = el("div", "wrong-text");
    const meta = el("div", "wrong-meta");
    meta.appendChild(el("span", "chip", entry.deck));
    meta.appendChild(el("span", "chip tone-warn", "错 " + entry.wrongCount + " 次"));
    if (entry.correctStreak > 0) {
      meta.appendChild(el("span", "chip tone-ok", "连对 " + entry.correctStreak));
    }
    if (entry.lastDay) meta.appendChild(el("span", "wrong-day", entry.lastDay.slice(5)));
    text.appendChild(meta);
    text.appendChild(el("p", "wrong-preview", entry.preview));
    if (entry.lastResponse) {
      text.appendChild(el("p", "wrong-response", "上次答：" + entry.lastResponse));
    }
    row.appendChild(text);

    const open = el("button", "btn btn-ghost btn-sm", "看这张");
    open.type = "button";
    open.addEventListener("click", () => go("review", { deck: entry.deck }));
    row.appendChild(open);
    return row;
  }

  render();
  void toast;
  return host;
}
