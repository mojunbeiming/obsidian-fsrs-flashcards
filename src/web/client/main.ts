/**
 * The client's entry point: one shell, five screens, a hash router.
 *
 * The shell is built once and only the view inside it is replaced. That is what
 * keeps the tab bar from flickering on every navigation, and it is why the
 * review screen manages its own timer instead of relying on a teardown hook the
 * router does not have.
 *
 * Hash routing rather than the History API: the page is served from a LAN
 * address with no server-side route for every screen, so a path change would
 * 404 on reload. `#/review?deck=...` survives a refresh for free.
 */

import { api, OfflineError, UnpairedError, ApiError, useLocalBackend } from "./api";

/** Two different promises, so two different sentences. */
const OFFLINE_TEXT = "离线：正在用本机记录，联网后自动同步";
const STALE_TEXT = "离线 · 显示的是上次同步的数据，评分和勾选会排到联网后";
import { applyTheme, go, onSessionChange, parseRoute, session, toast, updateSession } from "./store";
import { flush, pendingCount } from "./offline/sync";
import { el } from "./ui/dom";
import { icon } from "./ui/icons";
import { homePage } from "./pages/home";
import { reviewPage } from "./pages/review";
import { tasksPage } from "./pages/tasks";
import { statsPage } from "./pages/stats";
import { wrongPage } from "./pages/wrong";
import { minePage, theme as readTheme } from "./pages/mine";
import { pairPage } from "./pages/pair";
import { cardsPage } from "./pages/cards";
import { cardDetailPage } from "./pages/cardDetail";
import { listsPage, listDetailPage } from "./pages/lists";
import { taskDetailPage } from "./pages/taskDetail";
import { downloadsPage } from "./pages/downloads";
import { packPage } from "./pages/pack";
import { aiPage } from "./pages/ai";
import { logsPage } from "./pages/logs";
import { installLogHooks, logEvent } from "./lib/log";
import { OFFLINE_PAYLOAD_ID, offlineBannerLine, parseOfflinePayload } from "../offline";
import type { OfflineSnapshot } from "../protocol";
import { createStandaloneBackend } from "./offline/standalone";
import { mountPomodoro } from "./ui/pomodoro";
import { routeDepth, routeKey, runSwap, startProgress } from "./lib/navMotion";

/**
 * The five places a thumb can reach, and the two rows they appear in.
 *
 * The bottom bar is capped at five slots because a sixth makes each target
 * narrower than 44px; everything else lives in the "more" sheet. A tablet and a
 * desktop have room for the full list, so they show it as one row instead.
 */
const NAV = [
  { name: "home", label: "今日", iconName: "home" },
  { name: "cards", label: "卡片", iconName: "book" },
  { name: "review", label: "复习", iconName: "cards" },
  { name: "tasks", label: "任务", iconName: "tasks" },
  { name: "stats", label: "统计", iconName: "stats" },
  { name: "mine", label: "我的", iconName: "mine" },
];

const TABS = NAV.filter((item) => item.name !== "stats");

/** Everything that is one tap away behind "更多" on a phone. */
const MORE = [
  { name: "stats", label: "统计", iconName: "stats" },
  { name: "downloads", label: "离线下载", iconName: "download" },
  { name: "ai", label: "AI 助手", iconName: "spark" },
  { name: "logs", label: "运行日志", iconName: "clock" },
  { name: "mine", label: "设置与设备", iconName: "mine" },
];

/** Screens that live under a tab: the tab stays lit while you are inside one. */
const TAB_OF: Record<string, string> = {
  card: "cards",
  lists: "cards",
  list: "cards",
  task: "tasks",
  stats: "stats",
  wrong: "home",
  downloads: "mine",
  pack: "mine",
  ai: "mine",
  logs: "mine",
};

interface Shell {
  view: HTMLElement;
  tabbar: HTMLElement;
  rail: HTMLElement;
  topbar: HTMLElement;
  banner: HTMLElement;
}

let shell: Shell | null = null;

function buildShell(): Shell {
  const root = document.getElementById("app");
  if (!root) throw new Error("no #app");
  root.className = "app";
  root.replaceChildren();

  const banner = el("div", "net-banner", OFFLINE_TEXT);
  banner.hidden = true;

  const rail = el("nav", "rail");
  rail.setAttribute("aria-label", "主导航");
  const railBrand = el("div", "rail-brand");
  railBrand.appendChild(icon("cards", 24));
  const brandText = el("div", "rail-brand-text");
  brandText.appendChild(el("span", "rail-brand-name", session.serverName || "闪卡"));
  brandText.appendChild(el("span", "rail-brand-sub", "sfc-flashcards"));
  railBrand.appendChild(brandText);
  rail.appendChild(railBrand);
  const railList = el("div", "rail-list");
  rail.appendChild(railList);

  const topbar = el("header", "topbar");
  const topBrand = el("div", "topbar-brand");
  topBrand.appendChild(icon("cards", 20));
  topBrand.appendChild(el("span", "topbar-brand-name", session.serverName || "闪卡"));
  topbar.appendChild(topBrand);
  const topTabs = el("nav", "topbar-tabs");
  topTabs.setAttribute("aria-label", "主导航");
  topbar.appendChild(topTabs);

  const view = el("main", "view");
  view.id = "view";

  const tabbar = el("nav", "tabbar");
  tabbar.setAttribute("aria-label", "主导航");
  const toastHost = el("div", "toast");
  toastHost.id = "toast";
  toastHost.setAttribute("role", "status");

  root.appendChild(banner);
  root.appendChild(rail);
  root.appendChild(topbar);
  root.appendChild(view);
  root.appendChild(tabbar);
  root.appendChild(toastHost);
  mountPomodoro(root);

  for (const item of NAV) {
    railList.appendChild(navButton(item, "rail-item"));
    topTabs.appendChild(navButton(item, "top-tab"));
  }
  for (const item of TABS) tabbar.appendChild(navButton(item, "tab"));

  const moreButton = el("button", "tab tab-more");
  moreButton.type = "button";
  moreButton.appendChild(icon("more", 22));
  moreButton.appendChild(el("span", "tab-label", "更多"));
  moreButton.setAttribute("aria-haspopup", "dialog");
  moreButton.setAttribute("aria-expanded", "false");
  tabbar.appendChild(moreButton);

  const moreScrim = el("div", "more-scrim");
  moreScrim.hidden = true;
  const moreSheet = el("div", "more-sheet");
  moreSheet.setAttribute("role", "dialog");
  moreSheet.setAttribute("aria-modal", "true");
  moreSheet.setAttribute("aria-label", "更多");
  moreSheet.hidden = true;
  moreSheet.appendChild(el("div", "more-title", "更多"));
  for (const item of MORE) {
    const row = el("button", "more-item");
    row.type = "button";
    row.appendChild(icon(item.iconName, 20));
    row.appendChild(el("span", "", item.label));
    row.addEventListener("click", () => {
      closeMore();
      go(item.name);
    });
    moreSheet.appendChild(row);
  }
  root.appendChild(moreScrim);
  root.appendChild(moreSheet);

  const closeMore = (): void => {
    moreSheet.hidden = true;
    moreScrim.hidden = true;
    moreButton.setAttribute("aria-expanded", "false");
    moreButton.focus();
  };
  const openMore = (): void => {
    moreSheet.hidden = false;
    moreScrim.hidden = false;
    moreButton.setAttribute("aria-expanded", "true");
    (moreSheet.querySelector("button") as HTMLElement | null)?.focus();
  };
  moreButton.addEventListener("click", () => (moreSheet.hidden ? openMore() : closeMore()));
  moreScrim.addEventListener("click", closeMore);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !moreSheet.hidden) closeMore();
  });

  const current: Shell = { view, tabbar, rail, topbar, banner };
  // A cached snapshot answering the request is a different promise from "the
  // network is down": the numbers on screen are from the last time the laptop
  // was awake. Say that, so nobody reads yesterday's due count as today's.
  window.addEventListener("sfc-offline", () => {
    banner.textContent = STALE_TEXT;
    updateSession({ online: false });
  });
  window.addEventListener("online", () => {
    banner.textContent = OFFLINE_TEXT;
    banner.hidden = true;
    updateSession({ online: true });
    void autoFlush();
  });
  window.addEventListener("offline", () => {
    banner.textContent = OFFLINE_TEXT;
    banner.hidden = false;
    updateSession({ online: false });
  });
  if (!navigator.onLine) banner.hidden = false;
  return current;
}

function navButton(tab: { name: string; label: string; iconName: string }, className: string): HTMLElement {
  const button = el("button", className);
  button.type = "button";
  button.dataset.route = tab.name;
  button.appendChild(icon(tab.iconName, 22));
  button.appendChild(el("span", className + "-label", tab.label));
  button.addEventListener("click", () => {
    if (location.hash.startsWith("#/" + tab.name)) return;
    go(tab.name);
  });
  return button;
}

function setActive(name: string): void {
  if (!shell) return;
  for (const node of Array.from(shell.rail.querySelectorAll<HTMLElement>("[data-route]"))) {
    node.classList.toggle("is-active", node.dataset.route === name);
    if (node.dataset.route === name) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  for (const node of Array.from(shell.topbar.querySelectorAll<HTMLElement>("[data-route]"))) {
    const active = node.dataset.route === name;
    node.classList.toggle("is-active", active);
    if (active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  for (const node of Array.from(shell.tabbar.querySelectorAll<HTMLElement>("[data-route]"))) {
    const active = node.dataset.route === name;
    node.classList.toggle("is-active", active);
    if (active) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  }
  document.body.classList.toggle("is-review", name === "review");
}

async function autoFlush(): Promise<void> {
  if (!session.online) return;
  if ((await pendingCount()) === 0) return;
  const result = await flush();
  if (result.applied > 0) toast("已同步 " + result.applied + " 条离线记录", "ok");
  else if (result.failed) toast("同步失败，稍后再试", "warn");
}

// Where each page was scrolled to, so going back to a list of 50 cards does not
// start at its top. In memory: a reload is a fresh visit, not a back gesture.
const scrollPositions = new Map<string, number>();
let lastKey = "";
let lastDepth = 0;
// Each restore takes a ticket; a newer route or the reader scrolling cancels it.
let scrollTicket = 0;

async function renderRoute(): Promise<void> {
  if (!shell) return;
  const route = parseRoute();
  const context = { params: route.params, rerender: () => void renderRoute() };
  const stopProgress = startProgress();

  if (route.name !== "pair") {
    document.getElementById("app")?.classList.remove("is-paired");
  }

  let page: HTMLElement;
  try {
    switch (route.name) {
      case "review":
        page = await reviewPage(context);
        break;
      case "tasks":
        page = await tasksPage(context);
        break;
      case "cards":
        page = await cardsPage(context);
        break;
      case "card":
        page = await cardDetailPage(context);
        break;
      case "lists":
        page = await listsPage(context);
        break;
      case "list":
        page = await listDetailPage(context);
        break;
      case "task":
        page = await taskDetailPage(context);
        break;
      case "downloads":
        page = await downloadsPage(context);
        break;
      case "pack":
        page = await packPage(context);
        break;
      case "ai":
        page = await aiPage(context);
        break;
      case "logs":
        page = await logsPage(context);
        break;
      case "stats":
        page = await statsPage(context);
        break;
      case "wrong":
        page = await wrongPage(context);
        break;
      case "mine":
        page = await minePage(context);
        break;
      case "pair":
        page = pairPage(context);
        break;
      case "home":
      case "":
        page = await homePage(context);
        break;
      default:
        // An unknown hash is a hand-edited URL or a stale bookmark; send it home
        // rather than showing an empty view under a working tab bar.
        location.replace("#/home");
        return;
    }
  } catch (error) {
    if (error instanceof UnpairedError) {
      go("pair");
      return;
    }
    logEvent("error", "route", "页面渲染失败", {
      route: route.name,
      error: error instanceof Error ? error.message : String(error),
    });
    page = errorPage(error);
  }

  const isPair = route.name === "pair";
  shell.rail.hidden = isPair;
  shell.tabbar.hidden = isPair;

  const nextKey = routeKey(route.name, route.params);
  const nextDepth = routeDepth(route.name);
  // Same page (a toggle re-rendered it): keep the scroll. Deeper: start at the
  // top of the new page. Shallower: go back to where that page was left.
  const samePage = nextKey === lastKey;
  const keepScroll = samePage ? window.scrollY : 0;
  const backScroll = nextDepth < lastDepth ? scrollPositions.get(nextKey) ?? 0 : 0;
  if (lastKey && !samePage) scrollPositions.set(lastKey, window.scrollY);

  runSwap(() => {
    shell!.view.replaceChildren(page);
    setActive(isPair ? "" : TAB_OF[route.name] ?? route.name);
    restoreScroll(samePage ? keepScroll : backScroll);
    anchorFloatingWidgets();
  }, lastDepth, nextDepth);
  lastKey = nextKey;
  lastDepth = nextDepth;
  if (!isPair) document.getElementById("app")?.classList.add("is-paired");
  stopProgress();
}

/**
 * Puts an old scroll offset back, retrying while the page is still growing.
 *
 * The swap happens before a page like the card library has fetched its rows, so
 * the document is shorter than the offset at that moment and the browser clamps
 * the first attempt to 0. Asking again on the next frames lands it once the rows
 * arrive. The reader wins: a wheel, touch or key cancels the retries, and so does
 * the next route.
 */
function restoreScroll(target: number): void {
  const ticket = ++scrollTicket;
  function cleanup(): void {
    window.removeEventListener("wheel", onUser);
    window.removeEventListener("touchstart", onUser);
    window.removeEventListener("keydown", onUser);
  }
  function onUser(): void {
    scrollTicket += 1;
    cleanup();
  }
  if (target <= 0) {
    window.scrollTo({ top: 0 });
    return;
  }
  window.addEventListener("wheel", onUser, { passive: true });
  window.addEventListener("touchstart", onUser, { passive: true });
  window.addEventListener("keydown", onUser);
  const started = performance.now();
  const step = (): void => {
    if (ticket !== scrollTicket) return;
    window.scrollTo({ top: target });
    if (Math.abs(window.scrollY - target) <= 2 || performance.now() - started > 1200) {
      cleanup();
      return;
    }
    requestAnimationFrame(step);
  };
  step();
}

/**
 * The pomodoro bubble and the floating action button are fixed to the viewport,
 * which leaves them drifting in the margin on a wide screen. They belong to the
 * reading column, so the column's own right edge is measured and published as a
 * custom property for CSS to use.
 */
function anchorFloatingWidgets(): void {
  if (!shell) return;
  const rect = shell.view.getBoundingClientRect();
  const gap = Math.max(16, Math.round(window.innerWidth - rect.right + 16));
  document.documentElement.style.setProperty("--fab-right", gap + "px");
}

function errorPage(error: unknown): HTMLElement {
  const host = el("div", "page page-error");
  const card = el("div", "card notice notice-warn");
  if (error instanceof OfflineError) {
    card.appendChild(el("p", "notice-text", "连不上电脑。检查手机是否和电脑在同一个 Wi-Fi，以及电脑上的 Obsidian 是否开着。"));
    const offline = el("button", "btn btn-primary btn-wide", "用离线卡包复习");
    offline.type = "button";
    offline.addEventListener("click", () => go("review", { offline: "1" }));
    card.appendChild(offline);
  } else if (error instanceof ApiError) {
    card.appendChild(el("p", "notice-text", error.message));
    const retry = el("button", "btn btn-primary btn-wide", "重试");
    retry.type = "button";
    retry.addEventListener("click", () => void renderRoute());
    card.appendChild(retry);
  } else {
    card.appendChild(el("p", "notice-text", "页面出错了。"));
    const retry = el("button", "btn btn-primary btn-wide", "重试");
    retry.type = "button";
    retry.addEventListener("click", () => void renderRoute());
    card.appendChild(retry);
  }
  host.appendChild(card);
  return host;
}

/**
 * Is this page the downloadable single file?
 *
 * The offline build inlines a JSON payload and no server; detecting it first
 * means none of the network-only steps below ever run, so the file opens in
 * aeroplane mode without a single failed request or a service worker that would
 * only be able to cache a page it is already inside.
 */
function startStandalone(): OfflineSnapshot | null {
  const node = document.getElementById(OFFLINE_PAYLOAD_ID);
  if (!node || !node.textContent) return null;
  const snapshot = parseOfflinePayload(node.textContent);
  if (!snapshot) return null;
  useLocalBackend(createStandaloneBackend(snapshot));
  updateSession({ version: snapshot.pack.serverVersion, hasClientAssets: true, online: true });
  return snapshot;
}

/**
 * The file's own provenance, pinned above the app.
 *
 * Not a toast and not a line on the home page: a copy opened weeks later still
 * looks authoritative, and the one fact worth keeping on screen is when it was
 * cut and how much it holds.
 */
function mountOfflineNote(snapshot: OfflineSnapshot): void {
  const app = document.getElementById("app") ?? document.body;
  const note = el("div", "offline-note");
  note.appendChild(icon("download", 16));
  note.appendChild(el("span", "offline-note-text", offlineBannerLine({
    generatedAt: snapshot.generatedAt,
    cards: snapshot.pack.cards.length,
    lists: snapshot.lists.length,
  })));
  app.insertBefore(note, app.firstChild);
}

async function boot(): Promise<void> {
  installLogHooks();
  await applySavedTheme();
  const snapshot = startStandalone();
  const standalone = snapshot !== null;
  if (!standalone) {
    try {
      const probe = await api.probe();
      // The vault name comes from /api/state, not from the probe: the probe is
      // public and deliberately says nothing about the vault. Until it arrives
      // the placeholders say 电脑 rather than inventing a name.
      updateSession({ version: probe.version, hasClientAssets: probe.hasClientAssets, online: true });
    } catch {
      // The probe is public, so failing it means the network, not the pairing.
      updateSession({ online: false });
    }
  }
  shell = buildShell();
  // After the shell, because building it owns #app's children: mounting first
  // would be wiped by replaceChildren and the strip would silently vanish.
  if (snapshot) mountOfflineNote(snapshot);
  if (!standalone) registerServiceWorker();

  onSessionChange(() => {
    if (!shell) return;
    shell.banner.hidden = session.online;
  });

  window.addEventListener("hashchange", () => void renderRoute());
  window.addEventListener("resize", anchorFloatingWidgets);
  if (!location.hash) location.replace("#/home");
  await renderRoute();
  if (!standalone) void autoFlush();
}

async function applySavedTheme(): Promise<void> {
  try {
    const saved = await readTheme();
    applyTheme(saved);
  } catch {
    applyTheme("auto");
  }
}

/**
 * The service worker is what makes the app openable with no server at all.
 *
 * Browsers only allow one on a secure origin. A LAN page is plain HTTP on a
 * private address, which most browsers refuse -- so registration is attempted
 * and its failure is not an error: the offline pack still works while the page
 * is open, it just cannot survive a reload with no network.
 */
function registerServiceWorker(): void {
  // A service worker needs a secure context. On the plain HTTP port that is
  // false and registration is refused; the TLS port with the plugin CA
  // installed turns it on, which is the only way the shell can survive the
  // computer being closed.
  if (!window.isSecureContext) return;
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    // The version rides in the query so an update installs a new worker with a
    // new cache bucket; registering the bare path can leave the old shell
    // answering forever.
    const version = encodeURIComponent(session.version || "1");
    navigator.serviceWorker.register("/sw.js?v=" + version, { scope: "/" }).catch(() => {
      /* Not a secure origin, or the browser refuses. The mine page explains. */
    });
  });
}

void boot();