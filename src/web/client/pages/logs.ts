/**
 * The run log, readable on the phone that hit the problem.
 *
 * The desktop keeps a 500-entry ring buffer; this page is a client of it with a
 * cursor and a five-second poll, not a websocket. That is deliberate: the log is
 * for "it broke thirty seconds ago", and a poll that stops when the page is
 * hidden costs nothing when it is not.
 */

import { api, OfflineError } from "../api";
import type { WebLogEntry } from "../../protocol";
import { go, skeleton } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { emptyState, pageHeader, segmented } from "../ui/page";
import { flushLogs, logEvent } from "../lib/log";

type Level = "" | "info" | "warn" | "error";

const POLL_MS = 5000;
const MAX_ROWS = 400;

export async function logsPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const host = el("div", "page page-logs");
  host.appendChild(skeleton(3));

  let level: Level = (context.params.get("level") as Level) ?? "";
  let source = context.params.get("source") ?? "";
  let entries: WebLogEntry[] = [];
  let since = 0;
  let timer: number | null = null;
  let loading = false;

  host.replaceChildren();
  const head = pageHeader({
    title: "运行日志",
    subtitle: "电脑上最近 500 条事件，包含这台手机的报错。",
  });
  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => go("mine"));
  head.appendChild(back);
  host.appendChild(head);

  const controls = el("div", "logs-controls");
  controls.appendChild(segmented<Level>(
    [
      { value: "", label: "全部" },
      { value: "info", label: "信息" },
      { value: "warn", label: "警告" },
      { value: "error", label: "错误" },
    ],
    level,
    (value) => {
      level = value;
      entries = [];
      since = 0;
      void load(true);
    },
  ));
  const actions = el("div", "logs-actions");
  const copy = el("button", "btn btn-quiet btn-sm", "复制");
  copy.type = "button";
  copy.addEventListener("click", () => {
    const text = entries.map((entry) => line(entry)).join("\n");
    void navigator.clipboard?.writeText(text).then(
      () => logEvent("info", "logs", "复制日志"),
      () => undefined,
    );
  });
  actions.appendChild(copy);
  const exportButton = el("button", "btn btn-quiet btn-sm", "导出");
  exportButton.type = "button";
  exportButton.addEventListener("click", () => {
    window.open("/api/logs/export", "_blank");
  });
  actions.appendChild(exportButton);
  const refresh = el("button", "btn btn-quiet btn-sm");
  refresh.type = "button";
  refresh.appendChild(icon("refresh", 16));
  refresh.setAttribute("aria-label", "刷新");
  refresh.addEventListener("click", () => void load(true));
  actions.appendChild(refresh);
  controls.appendChild(actions);
  host.appendChild(controls);

  const chipsHost = el("div", "logs-sources");
  host.appendChild(chipsHost);

  const listHost = el("div", "log-list");
  host.appendChild(listHost);

  const foot = el("p", "muted small", "");
  host.appendChild(foot);

  function line(entry: WebLogEntry): string {
    const at = new Date(entry.at);
    const pad = (value: number) => String(value).padStart(2, "0");
    const stamp = pad(at.getHours()) + ":" + pad(at.getMinutes()) + ":" + pad(at.getSeconds());
    return stamp + " [" + entry.level + "] " + entry.source + ": " + entry.message + (entry.meta ? " " + entry.meta : "");
  }

  async function load(reset: boolean): Promise<void> {
    if (loading) return;
    loading = true;
    if (reset) {
      entries = [];
      since = 0;
    }
    try {
      const page = await api.logs({ since: reset ? 0 : since, level, source, limit: 200 });
      const incoming = reset ? page.entries : merge(entries, page.entries);
      entries = incoming.slice(-MAX_ROWS);
      since = page.nextSince;
      foot.textContent = "共 " + page.total + " 条 · 显示最近 " + entries.length + " 条 · 每 5 秒刷新";
    } catch (caught) {
      if (caught instanceof OfflineError) foot.textContent = "连不上电脑。日志在电脑上。";
      else foot.textContent = "日志读取失败。";
    } finally {
      loading = false;
      render();
    }
  }

  function merge(old: WebLogEntry[], next: WebLogEntry[]): WebLogEntry[] {
    const seen = new Set(old.map((entry) => entry.id));
    const out = old.slice();
    for (const entry of next) if (!seen.has(entry.id)) out.push(entry);
    return out.sort((a, b) => a.id - b.id);
  }

  function render(): void {
    renderSources();
    listHost.replaceChildren();
    if (!entries.length) {
      listHost.appendChild(emptyState("alert", "还没有日志", "这条时间线会记录配对、评分、同步和报错。"));
      return;
    }
    // Newest first: the thing that just failed is the thing you came to read.
    for (const entry of [...entries].reverse()) {
      const row = el("div", "log-row level-" + entry.level);
      const head = el("div", "log-row-head");
      head.appendChild(el("span", "log-time", line(entry).slice(0, 8)));
      head.appendChild(el("span", "log-level", entry.level));
      head.appendChild(el("span", "log-source", entry.source));
      row.appendChild(head);
      row.appendChild(el("p", "log-message", entry.message));
      if (entry.meta) row.appendChild(el("p", "log-meta", entry.meta));
      listHost.appendChild(row);
    }
  }

  function renderSources(): void {
    const sources = Array.from(new Set(entries.map((entry) => entry.source))).filter(Boolean).slice(0, 12);
    chipsHost.replaceChildren();
    if (!sources.length) return;
    const all = el("button", "chip chip-button" + (source ? "" : " is-active"), "全部来源");
    all.type = "button";
    all.addEventListener("click", () => {
      source = "";
      entries = [];
      since = 0;
      void load(true);
    });
    chipsHost.appendChild(all);
    for (const name of sources) {
      const button = el("button", "chip chip-button" + (source === name ? " is-active" : ""), name);
      button.type = "button";
      button.addEventListener("click", () => {
        source = name;
        entries = [];
        since = 0;
        void load(true);
      });
      chipsHost.appendChild(button);
    }
  }

  function start(): void {
    if (timer !== null) return;
    timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void load(false);
    }, POLL_MS);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    } else {
      void load(false);
      start();
    }
  });

  void flushLogs();
  await load(true);
  start();
  return host;
}
