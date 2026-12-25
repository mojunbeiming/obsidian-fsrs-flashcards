/**
 * The settings screen: this device, the offline copy, and the queue.
 *
 * Everything here is about the phone rather than the vault, which is why it is
 * a separate screen: the numbers a person needs before going somewhere without
 * signal -- how big the offline pack is, how many answers are waiting to sync.
 */

import { api } from "../api";
import { listPacks, setMeta, getMeta, queuedReviews, queuedTasks } from "../offline/db";
import { flush, pendingCount } from "../offline/sync";
import { isStandalone, offlineEventCount, offlineEvents } from "../offline/standalone";
import { applyTheme, go, session, toast, updateSession } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { ago } from "../ui/format";
import { pageHeader, rowLink, section } from "../ui/page";

type Theme = "auto" | "light" | "dark";

const THEME_KEY = "sfc-theme";

export async function theme(): Promise<Theme> {
  const stored = await getMeta<string>(THEME_KEY);
  return stored === "light" || stored === "dark" ? stored : "auto";
}

export async function setTheme(value: Theme): Promise<void> {
  await setMeta(THEME_KEY, value);
  applyTheme(value);
}

export async function minePage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const host = el("div", "page page-mine");
  const body = el("div", "page-body");
  host.appendChild(pageHeader({ title: "我的", subtitle: "设备、离线包和同步" }));
  host.appendChild(body);

  let currentTheme: Theme = await theme();
  const pending = await pendingCount();
  const packs = await listPacks();
  const queue = { reviews: (await queuedReviews()).length, tasks: (await queuedTasks()).length };

  // -- this server ---------------------------------------------------------
  const server = section("这台电脑");
  server.appendChild(infoRow("服务器", session.serverName || "这台电脑"));
  server.appendChild(infoRow("版本", session.version || "—"));
  server.appendChild(infoRow("状态", session.online ? "已连接" : "已断开", session.online ? "ok" : "warn"));
  // A service worker needs a secure context, so this line can only be "on"
  // when the page came from the plugin's own HTTPS port with its CA trusted.
  // Saying which one it is prevents "why does it still vanish offline".
  const secureShell = window.isSecureContext && location.protocol === "https:";
  server.appendChild(infoRow(
    "离线外壳",
    isStandalone() ? "离线文件（不需要）" : secureShell ? "已启用 · 可离线打开" : "未启用 · 关掉电脑后打不开",
    isStandalone() ? undefined : secureShell ? "ok" : "warn",
  ));
  if (!isStandalone() && !secureShell) {
    server.appendChild(el("p", "muted small", "想关掉电脑也能打开：在电脑上打开配对窗口，按提示装一次证书，再用那个 HTTPS 地址访问。HTTP 地址下浏览器不允许后台缓存。"));
  }
  server.appendChild(rowLink({
    title: "检查连接",
    subtitle: "重新向电脑确认一次，不会动任何记录",
    iconName: "refresh",
    onClick: () => {
      void (async () => {
        try {
          const probe = await api.probe();
          updateSession({ online: true, version: probe.version });
          context.rerender();
          toast("连接正常", "ok");
        } catch {
          updateSession({ online: false });
          toast("连不上电脑", "warn");
        }
      })();
    },
  }));
  body.appendChild(server);

  // -- sync queue ----------------------------------------------------------
  const sync = section("待同步", el("span", "section-count", String(pending)));
  if (pending > 0) {
    sync.appendChild(el("p", "muted small", "离线时答的 " + queue.reviews + " 张卡和勾的 " + queue.tasks + " 项任务，联网后会自动同步；也可以现在手动同步。"));
    const button = el("button", "btn btn-primary btn-wide", "立即同步");
    button.type = "button";
    button.addEventListener("click", () => {
      button.disabled = true;
      void (async () => {
        const result = await flush();
        if (result.failed) {
          toast("同步失败，稍后再试", "warn");
        } else {
          toast("已同步 " + result.applied + " 条", "ok");
        }
        context.rerender();
      })();
    });
    sync.appendChild(button);
  } else {
    sync.appendChild(el("p", "muted small", "没有待同步的作答。"));
  }
  body.appendChild(sync);

  // -- the single file's records -------------------------------------------
  // The downloaded HTML has no server to write to, so it keeps its answers in
  // its own localStorage. These two rows are the only bridge back: export on
  // the offline device, import here, and the desktop's sync endpoint applies
  // them through the same idempotent path the phone queue uses.
  const bridge = section("离线单文件的记录", isStandalone()
    ? el("span", "section-count", String(offlineEventCount()))
    : undefined);
  if (isStandalone()) {
    const count = offlineEventCount();
    bridge.appendChild(el("p", "muted small", count
      ? "这个文件已经记下 " + count + " 条作答和任务操作。导出成文件，回去后在「我的」里导入。"
      : "还没有记录。在这个文件里答几张卡、勾几项任务，就会出现在这里。"));
    const exportButton = el("button", "btn btn-primary btn-wide", "导出离线记录");
    exportButton.type = "button";
    exportButton.disabled = !count;
    exportButton.addEventListener("click", () => {
      const data = { exportedAt: Date.now(), ...offlineEvents() };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = el("a", "") as HTMLAnchorElement;
      link.href = url;
      link.download = "sfc-offline-" + new Date().toISOString().slice(0, 10) + ".json";
      link.click();
      URL.revokeObjectURL(url);
      toast("已导出，回去后导入", "ok");
    });
    bridge.appendChild(exportButton);
  } else {
    bridge.appendChild(el("p", "muted small",
      "在离线单文件里做的题先存在那台设备上。把导出的 JSON 在这里导入，就会写进 vault 的复习记录。"));
    const importButton = el("button", "btn btn-quiet btn-wide", "导入离线记录");
    importButton.type = "button";
    const picker = el("input", "") as HTMLInputElement;
    picker.type = "file";
    picker.accept = "application/json,.json";
    picker.hidden = true;
    importButton.addEventListener("click", () => picker.click());
    picker.addEventListener("change", () => {
      const file = picker.files && picker.files[0];
      if (!file) return;
      importButton.disabled = true;
      void file.text().then(async (text) => {
        try {
          const parsed = JSON.parse(text) as { reviews?: unknown; tasks?: unknown };
          const reviews = Array.isArray(parsed.reviews) ? parsed.reviews : [];
          const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
          let applied = 0;
          if (reviews.length) applied += (await api.syncReviews(reviews as never)).applied;
          if (tasks.length) applied += (await api.syncTasks(tasks as never)).applied;
          toast("已导入 " + applied + " 条记录", "ok");
          context.rerender();
        } catch {
          toast("这个文件读不出来，确认是从离线页导出的 JSON", "warn");
        } finally {
          importButton.disabled = false;
          picker.value = "";
        }
      });
    });
    bridge.appendChild(importButton);
    bridge.appendChild(picker);
  }
  body.appendChild(bridge);

  // -- offline packs -------------------------------------------------------
  const pack = section("离线卡包", el("span", "section-count", String(packs.length)));
  if (packs.length) {
    pack.appendChild(el("p", "muted small",
      "这台设备上有 " + packs.length + " 个离线包，最近一次 " + ago(packs[0]!.savedAt) + "更新。"
      + "没网时用这些数据继续刷，评分会排队等联网。"));
  } else {
    pack.appendChild(el("p", "muted small", "还没有离线包。挑一批卡下载到这台设备，没网也能刷。"));
  }
  pack.appendChild(rowLink({
    title: packs.length ? "管理离线包" : "下载离线包",
    subtitle: "全部 / 按牌组 / 按列表 / 单张 / 当前筛选",
    iconName: "download",
    onClick: () => go("downloads"),
  }));
  pack.appendChild(rowLink({
    title: "离线单文件",
    subtitle: "一个 HTML 装下卡片和图片，关掉电脑也能打开",
    iconName: "download",
    onClick: () => go("downloads"),
  }));
  pack.appendChild(el("p", "muted small",
    "离线单文件里能：复习（本地排程）、勾任务、按卡列表复习、浏览卡片库和卡列表。"
    + "不能：用 AI、改卡列表、看整库统计 —— 这几件事要连上电脑。"));
  body.appendChild(pack);

  // -- tools ---------------------------------------------------------------
  const tools = section("工具");
  tools.appendChild(rowLink({
    title: "卡片库",
    subtitle: "搜题、答案、标签，看每一张卡",
    iconName: "cards",
    onClick: () => go("cards"),
  }));
  tools.appendChild(rowLink({
    title: "卡列表",
    subtitle: "Obsidian 里建的挑选集合",
    iconName: "book",
    onClick: () => go("lists"),
  }));
  tools.appendChild(rowLink({
    title: "AI 助手",
    subtitle: "解释这道题、复盘今天、拆解任务",
    iconName: "spark",
    onClick: () => go("ai"),
  }));
  tools.appendChild(rowLink({
    title: "运行日志",
    subtitle: "配对、评分、同步和报错的时间线",
    iconName: "alert",
    onClick: () => go("logs"),
  }));
  body.appendChild(tools);

  // -- theme ---------------------------------------------------------------
  const look = section("外观");
  const themes: { value: Theme; label: string }[] = [
    { value: "auto", label: "跟随系统" },
    { value: "light", label: "浅色" },
    { value: "dark", label: "深色" },
  ];
  for (const option of themes) {
    look.appendChild(themeRow(option, currentTheme, (value) => {
      currentTheme = value;
      void setTheme(value).then(() => context.rerender());
    }));
  }
  body.appendChild(look);

  // -- about ---------------------------------------------------------------
  const about = section("关于");
  about.appendChild(rowLink({
    title: "闪卡与任务，在同一个 Wi-Fi 里",
    subtitle: "评分直接写进 Obsidian 的 reviews.jsonl，任务直接写回 Markdown。",
    iconName: "book",
    onClick: () => toast("由 sfc-flashcards 提供"),
  }));
  about.appendChild(el("p", "muted small", "这台设备通过 HttpOnly cookie 认证；配对码一次有效，重置后所有设备都需要重新配对。"));
  body.appendChild(about);

  return host;
}

function infoRow(label: string, value: string, tone?: "ok" | "warn"): HTMLElement {
  const row = el("div", "info-row");
  row.appendChild(el("span", "info-label", label));
  row.appendChild(el("span", "info-value" + (tone ? " tone-" + tone : ""), value));
  return row;
}

function themeRow(option: { value: Theme; label: string }, current: Theme, onPick: (value: Theme) => void): HTMLElement {
  const button = el("button", "row row-choice" + (option.value === current ? " is-active" : ""));
  button.type = "button";
  button.setAttribute("role", "radio");
  button.setAttribute("aria-checked", option.value === current ? "true" : "false");
  button.appendChild(el("span", "row-title", option.label));
  if (option.value === current) {
    const mark = el("span", "row-mark");
    mark.appendChild(icon("check", 16));
    button.appendChild(mark);
  }
  button.addEventListener("click", () => onPick(option.value));
  return button;
}