/**
 * The task screen: everything sfc-todo knows, grouped by when it is due.
 *
 * The desktop plugin's board can drag cards between columns; a phone cannot
 * usefully do that, so the grouping is the server's and the only write is the
 * tick. Adding a task is here because "I remembered something while reviewing"
 * is exactly when a phone is in the hand and the desktop is across the room.
 */

import { actionId, api, ApiError, OfflineError } from "../api";
import type { WebTask, WebTasks } from "../../protocol";
import { enqueueTask } from "../offline/db";
import { go, session, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { emptyState, pageHeader, section, segmented } from "../ui/page";
import { taskRow } from "../ui/taskRow";

type Filter = "today" | "all" | "done";

const GROUP_LABEL: Record<string, string> = {
  overdue: "已逾期",
  today: "今天",
  upcoming: "接下来",
  later: "以后",
  done: "已完成",
};

const GROUP_ORDER = ["overdue", "today", "upcoming", "later"] as const;

const PRIORITIES: { value: string; label: string }[] = [
  { value: "", label: "无" },
  { value: "high", label: "高" },
  { value: "medium", label: "中" },
  { value: "low", label: "低" },
];

export async function tasksPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  let filter: Filter = context.params.get("show") === "done" ? "done" : "all";
  let search = "";
  let priorityFilter = "";
  let data: WebTasks | null = null;
  let error: string | null = null;
  const busy = new Set<string>();
  let today = "";

  const host = el("div", "page page-tasks");
  const headHost = el("div", "page-head-host");
  const bodyHost = el("div", "page-body");
  host.appendChild(headHost);
  host.appendChild(bodyHost);

  try {
    const [tasks, dashboard] = await Promise.all([api.tasks(), api.dashboard()]);
    data = tasks;
    today = dashboard.day;
  } catch (caught) {
    if (caught instanceof OfflineError) {
      session.online = false;
      error = "连不上电脑。任务需要联网写入，到有网络的地方再试。";
    } else if (caught instanceof ApiError) {
      error = caught.message;
    } else {
      error = "任务加载失败。";
    }
  }

  function header(): void {
    headHost.replaceChildren();
    const counts = data ? countGroups(data) : null;
    // One descriptive line instead of two stacked counters: the group headings
    // below already say which bucket each task is in.
    headHost.appendChild(pageHeader({
      title: "任务",
      subtitle: counts
        ? "今天 " + counts.today + " 项 · 已逾期 " + counts.overdue + " 项 · 已完成 " + counts.done + " 项"
        : "和 Obsidian 里的任务板是同一份数据",
      meta: today ? today.slice(5) : undefined,
    }));
  }

  function countGroups(tasks: WebTasks): { today: number; overdue: number; done: number } {
    return {
      today: tasks.groups.today.length,
      overdue: tasks.groups.overdue.length,
      done: tasks.groups.done.length,
    };
  }

  function render(): void {
    header();
    bodyHost.replaceChildren();

    if (error) {
      const card = el("div", "card notice notice-warn");
      card.appendChild(el("p", "notice-text", error));
      bodyHost.appendChild(card);
      return;
    }
    if (!data) {
      bodyHost.appendChild(el("p", "muted", "载入中…"));
      return;
    }
    if (!data.available) {
      bodyHost.appendChild(emptyState(
        "tasks",
        "任务插件没有启用",
        "在电脑上启用 sfc-todo 后，这里会出现你的任务板。",
      ));
      return;
    }

    bodyHost.appendChild(toolbar());

    bodyHost.appendChild(segmented<Filter>(
      [
        { value: "today", label: "今天" },
        { value: "all", label: "全部" },
        { value: "done", label: "已完成" },
      ],
      filter,
      (value) => {
        filter = value;
        render();
      },
    ));

    const tasks = data;
    if (filter === "today") {
      renderGroups(["overdue", "today"] as const, tasks);
    } else if (filter === "all") {
      // Completed work stays on the list: ticking a row that then vanishes
      // reads as a failed tap, and the person has no way to tick it back.
      renderGroups([...GROUP_ORDER, "done"] as const, tasks);
    } else {
      renderGroups(["done"] as const, tasks);
    }

    bodyHost.appendChild(addTaskForm(tasks));
  }

  function renderGroups(groups: readonly string[], tasks: WebTasks): void {
    let shown = 0;
    for (const group of groups) {
      const list = (tasks.groups as Record<string, WebTask[]>)[group] ?? [];
      const rows = list.filter(matches).slice(0, 60);
      if (!rows.length) continue;
      shown += rows.length;
      const block = section(
        GROUP_LABEL[group] ?? group,
        el("span", "section-count", String(rows.length)),
        "section-tasks",
      );
      for (const task of rows) {
        block.appendChild(taskRow(task, {
          today,
          busy: busy.has(task.id),
          onToggle: (target, targetDone) => {
            void toggle(target, targetDone);
          },
          onOpen: (target) => go("task", { id: target.id }),
        }));
      }
      bodyHost.appendChild(block);
    }
    if (!shown) {
      bodyHost.appendChild(emptyState(
        filter === "done" ? "check" : "tasks",
        filter === "done" ? "还没有完成的任务" : "这里空着",
        filter === "done"
          ? "完成一项任务后会出现在这里。"
          : search || priorityFilter
            ? "没有符合条件的任务，换个关键词或清掉优先级筛选。"
            : "今天没有到期的任务，可以在下面加一条。",
      ));
    }
  }

  async function toggle(task: WebTask, targetDone: boolean): Promise<void> {
    if (busy.has(task.id)) return;
    busy.add(task.id);
    const snapshot = task.done;
    task.done = targetDone;
    render();
    try {
      await api.toggleTask(task.id, targetDone, actionId());
      // The plugin writes the markdown asynchronously, so the first read after
      // the toggle can still report the old tick. Poll briefly for the state
      // the server just said it applied instead of painting a stale row.
      let refreshed = await api.tasks();
      for (let attempt = 0; attempt < 4 && !hasState(refreshed, task.id, targetDone); attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 120));
        refreshed = await api.tasks();
      }
      data = refreshed;
      session.online = true;
      render();
    } catch (caught) {
      task.done = snapshot;
      if (caught instanceof OfflineError) {
        session.online = false;
        await enqueueTask({ eventId: actionId(), taskId: task.id, targetDone, at: Date.now() });
        toast("已记下，联网后同步", "warn");
      } else if (caught instanceof ApiError) {
        toast(caught.message, "warn");
      }
    } finally {
      busy.delete(task.id);
      render();
    }
  }

  /** Search and priority narrow what is already loaded; grouping stays server-side. */
  function matches(task: WebTask): boolean {
    if (priorityFilter) {
      if (priorityFilter === "high" && !["high", "highest"].includes(task.priority ?? "")) return false;
      if (priorityFilter === "low" && !["low", "lowest"].includes(task.priority ?? "")) return false;
      if (priorityFilter === "medium" && task.priority !== "medium") return false;
    }
    if (!search) return true;
    const needle = search.toLowerCase();
    return (
      task.description.toLowerCase().includes(needle) ||
      task.tags.some((tag) => tag.toLowerCase().includes(needle))
    );
  }

  function toolbar(): HTMLElement {
    const host = el("div", "task-toolbar");
    const input = el("input", "input input-search");
    input.type = "search";
    input.placeholder = "搜任务或标签…";
    input.value = search;
    input.setAttribute("aria-label", "搜索任务");
    let timer: number | null = null;
    input.addEventListener("input", () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        search = input.value.trim();
        const caret = input.selectionStart ?? search.length;
        render();
        const again = bodyHost.querySelector<HTMLInputElement>(".input-search");
        if (again) {
          again.focus();
          again.setSelectionRange(caret, caret);
        }
      }, 200);
    });
    host.appendChild(input);
    host.appendChild(segmented<string>(
      [
        { value: "", label: "优先级" },
        { value: "high", label: "高" },
        { value: "medium", label: "中" },
        { value: "low", label: "低" },
      ],
      priorityFilter,
      (value) => {
        priorityFilter = value;
        render();
      },
    ));
    return host;
  }

  function hasState(tasks: WebTasks, id: string, done: boolean): boolean {
    const groups = tasks.groups as Record<string, WebTask[]>;
    return Object.values(groups).some((list) => list.some((task) => task.id === id && task.done === done));
  }

  function addTaskForm(tasks: WebTasks): HTMLElement {
    const block = section("加一条任务", undefined, "section-add");
    const form = el("form", "add-form");
    const title = el("input", "input");
    title.type = "text";
    title.placeholder = "要做什么？例如：复盘资料分析第 3 讲";
    title.autocomplete = "off";
    title.maxLength = 200;
    form.appendChild(title);

    const row = el("div", "add-row");
    const due = el("input", "input input-date");
    due.type = "date";
    row.appendChild(due);

    const priority = el("select", "input input-select");
    for (const option of PRIORITIES) {
      const node = el("option", "", option.label);
      node.value = option.value;
      priority.appendChild(node);
    }
    row.appendChild(priority);

    const submit = el("button", "btn btn-primary", "加入");
    submit.type = "submit";
    row.appendChild(submit);
    form.appendChild(row);

    const note = el("p", "muted small", "写进当前的任务板文件，和 Obsidian 里手动加的一条一样。");
    form.appendChild(note);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = title.value.trim();
      if (!value) {
        title.focus();
        return;
      }
      submit.disabled = true;
      void (async () => {
        try {
          await api.addTask({
            title: value,
            due: due.value || undefined,
            priority: priority.value || undefined,
          });
          title.value = "";
          due.value = "";
          data = await api.tasks();
          toast("已加入任务板", "ok");
          render();
        } catch (caught) {
          if (caught instanceof OfflineError) {
            toast("连不上电脑，任务没能写入", "warn");
          } else if (caught instanceof ApiError) {
            toast(caught.message, "warn");
          }
          submit.disabled = false;
        }
      })();
    });

    if (!tasks.available) form.classList.add("is-disabled");
    block.appendChild(form);
    return block;
  }

  render();

  // A quick jump into review, since the two screens are used together.
  if (data && data.groups.overdue.length + data.groups.today.length > 0) {
    const jump = el("button", "fab", "");
    jump.type = "button";
    jump.setAttribute("aria-label", "去复习");
    jump.appendChild(icon("cards", 22));
    jump.addEventListener("click", () => go("review"));
    host.appendChild(jump);
  }

  void context;
  return host;
}