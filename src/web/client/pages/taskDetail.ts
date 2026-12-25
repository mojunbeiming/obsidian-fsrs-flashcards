/**
 * One task, on its own screen.
 *
 * The list is for triage; this page is for the one task that turned out to need
 * a decision -- when it is really due, which board it lives on, and what the
 * next concrete step is. Reading it is a full fetch of the board and a lookup by
 * id: the board is small and this keeps one source of truth on the server.
 */

import { actionId, api, ApiError, OfflineError } from "../api";
import type { WebTask, WebTasks } from "../../protocol";
import { go, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { pageHeader, section } from "../ui/page";
import { dayLabel } from "../ui/format";

const PRIORITY_LABEL: Record<string, string> = {
  highest: "最高",
  high: "高",
  medium: "中",
  low: "低",
  lowest: "最低",
};

export async function taskDetailPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const id = context.params.get("id") ?? "";
  const host = el("div", "page page-task-detail");
  host.appendChild(skeleton(3));

  let task: WebTask | null = null;
  let today = "";
  let error: string | null = null;
  try {
    const [board, dashboard] = await Promise.all([api.tasks(), api.dashboard()]);
    today = dashboard.day;
    task = findTask(board, id);
    if (!task) error = "这条任务不在任务板上了，可能已经在电脑上删掉。";
  } catch (caught) {
    error = caught instanceof OfflineError ? "连不上电脑，任务需要在线查看。" : message(caught);
  }

  if (!task || error) {
    host.replaceChildren();
    host.appendChild(pageHeader({ title: "任务" }));
    const card = el("div", "card notice notice-warn");
    card.appendChild(el("p", "notice-text", error ?? "找不到这条任务。"));
    const back = el("button", "btn btn-primary", "回到任务列表");
    back.type = "button";
    back.addEventListener("click", () => go("tasks"));
    card.appendChild(back);
    host.appendChild(card);
    return host;
  }

  host.replaceChildren();
  const head = pageHeader({
    eyebrow: task.group === "done" ? "已完成" : "任务",
    title: task.description,
    subtitle: task.due ? dayLabel(task.due, today) + " · " + task.due : "没有截止日期",
  });
  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => go("tasks"));
  head.appendChild(back);
  host.appendChild(head);

  const facts = section("这条任务");
  const rows = el("div", "detail-rows");
  rows.appendChild(factRow("状态", task.done ? "已完成" : task.cancelled ? "已取消" : "未完成"));
  rows.appendChild(factRow("截止", task.due ? task.due + "（" + dayLabel(task.due, today) + "）" : "未安排"));
  rows.appendChild(factRow("计划", task.scheduled ?? "未安排"));
  rows.appendChild(factRow("优先级", task.priority ? PRIORITY_LABEL[task.priority] ?? task.priority : "无"));
  rows.appendChild(factRow("重复", task.recurrence ?? "不重复"));
  rows.appendChild(factRow("标签", task.tags.length ? "#" + task.tags.join(" #") : "无"));
  if (task.file) rows.appendChild(factRow("所在文件", task.file + (task.line ? ":" + task.line : "")));
  if (task.depth > 0) rows.appendChild(factRow("层级", "第 " + (task.depth + 1) + " 层子任务"));
  facts.appendChild(rows);
  host.appendChild(facts);

  const actions = section("操作");
  const toggle = el("button", "btn btn-primary btn-wide", task.done ? "取消完成" : "标记完成");
  toggle.type = "button";
  toggle.appendChild(icon("check", 18));
  toggle.addEventListener("click", () => {
    toggle.disabled = true;
    void (async () => {
      try {
        await api.toggleTask(task!.id, !task!.done, actionId());
        toast(task!.done ? "已取消完成" : "已标记完成", "ok");
        context.rerender();
      } catch (caught) {
        toast(caught instanceof OfflineError ? "连不上电脑，没能写入" : message(caught), "warn");
        toggle.disabled = false;
      }
    })();
  });
  actions.appendChild(toggle);

  const ai = el("button", "btn btn-ghost btn-wide");
  ai.type = "button";
  ai.appendChild(icon("spark", 18));
  ai.appendChild(el("span", "", "让 AI 拆成几步"));
  ai.addEventListener("click", () => go("ai", { action: "plan", task: task!.description }));
  actions.appendChild(ai);

  const review = el("button", "btn btn-ghost btn-wide");
  review.type = "button";
  review.appendChild(icon("cards", 18));
  review.appendChild(el("span", "", "先去复习"));
  review.addEventListener("click", () => go("review"));
  actions.appendChild(review);
  host.appendChild(actions);

  return host;
}

function factRow(label: string, value: string): HTMLElement {
  const row = el("div", "detail-row");
  row.appendChild(el("span", "detail-label", label));
  row.appendChild(el("span", "detail-value", value));
  return row;
}

function findTask(board: WebTasks, id: string): WebTask | null {
  const groups = board.groups as Record<string, WebTask[]>;
  for (const list of Object.values(groups)) {
    const found = list.find((task) => task.id === id);
    if (found) return found;
  }
  return null;
}

function message(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return "加载失败。";
}
