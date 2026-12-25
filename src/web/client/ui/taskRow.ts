/**
 * One task line, shared by the home page and the task page.
 *
 * The checkbox is a real `role="checkbox"` button rather than an `<input>`:
 * the toggle is a network round trip with a pending state, and a disabled
 * checkbox during that window reads as "this task is off limits". A button with
 * aria-checked and aria-busy says the same thing without lying.
 */

import type { WebTask } from "../../protocol";
import { el } from "./dom";
import { icon } from "./icons";
import { dayLabel } from "./format";

const PRIORITY_LABEL: Record<string, string> = {
  highest: "最高",
  high: "高",
  medium: "中",
  low: "低",
  lowest: "最低",
};

export interface TaskRowOptions {
  today: string;
  onToggle: (task: WebTask, targetDone: boolean) => void;
  /** Set while this row's toggle is in flight. */
  busy?: boolean;
  compact?: boolean;
  /** When given, the row grows a chevron that opens the task's own page. */
  onOpen?: (task: WebTask) => void;
}

export function taskRow(task: WebTask, options: TaskRowOptions): HTMLElement {
  const depth = Math.max(0, Math.min(3, task.depth ?? 0));
  const row = el(
    "div",
    "task-row" +
      (task.done ? " is-done" : "") +
      (options.compact ? " is-compact" : "") +
      (depth ? " is-sub" : "") +
      (task.cancelled ? " is-cancelled" : ""),
  );
  // Indentation is a custom property rather than a class per level: the depth
  // comes from the markdown outline and can be anything, and a bordered left
  // rule reads better than progressively smaller text.
  if (depth) row.style.setProperty("--depth", String(depth));

  const check = el("button", "task-check");
  check.type = "button";
  check.setAttribute("role", "checkbox");
  check.setAttribute("aria-checked", task.done ? "true" : "false");
  check.setAttribute("aria-label", task.done ? "取消完成" : "标记完成");
  if (options.busy) check.setAttribute("aria-busy", "true");
  if (task.done) check.appendChild(icon("check", 15));
  check.addEventListener("click", () => {
    if (options.busy) return;
    options.onToggle(task, !task.done);
  });
  row.appendChild(check);

  const text = el("div", "task-text");
  const title = el("p", "task-title", task.description);
  text.appendChild(title);
  const meta = el("div", "task-meta");
  if (task.due) {
    const overdue = !task.done && task.due < options.today;
    meta.appendChild(el("span", "task-due" + (overdue ? " is-overdue" : ""), dayLabel(task.due, options.today)));
  }
  if (task.priority && PRIORITY_LABEL[task.priority]) {
    meta.appendChild(el("span", "task-priority p-" + task.priority, PRIORITY_LABEL[task.priority] ?? ""));
  }
  for (const tag of task.tags.slice(0, 3)) meta.appendChild(el("span", "task-tag", "#" + tag));
  if (task.recurrence) meta.appendChild(el("span", "task-repeat", "重复"));
  if (!task.due && !task.priority && !task.tags.length && !task.recurrence) {
    meta.appendChild(el("span", "task-due", task.group === "done" ? "已完成" : "未安排"));
  }
  text.appendChild(meta);
  row.appendChild(text);

  if (options.onOpen) {
    const open = el("button", "task-open");
    open.type = "button";
    open.setAttribute("aria-label", "打开任务详情");
    open.appendChild(icon("chevron", 16));
    open.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onOpen?.(task);
    });
    row.appendChild(open);
  }
  return row;
}