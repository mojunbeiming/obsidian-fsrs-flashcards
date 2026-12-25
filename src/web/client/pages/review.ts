/**
 * The review screen: one card, one answer, four buttons.
 *
 * Two states matter here and the code is organised around them. **Asking** --
 * the answer is not on screen and nothing has been recorded. **Judged** -- the
 * answer is visible, the person has seen what was right or wrong, and the
 * rating is theirs to pick. Pressing a rating is the only thing that writes a
 * review, so an accidental tap on an option costs nothing.
 *
 * When the server cannot be reached the same screen runs against the pack the
 * phone downloaded: grading moves into this bundle (the same `judge` the server
 * uses), and the rating is queued instead of posted. The person should not have
 * to know which mode they are in; only the footer says so.
 */

import { api, actionId, ApiError, OfflineError } from "../api";
import type { WebCardView, WebGradeResult, WebPack, WebReveal } from "../../protocol";
import type { WebPackCard } from "../../pack";
import type { CardContent } from "../../../../sdk/src/types";
import type { Rating } from "../../../../sdk/src/fsrs";
import {
  DEFAULT_RATIO_RULE,
  judge,
  optionLetter,
  ratingForResult,
  ratioRuleFor,
  type Response as AnswerResponse,
} from "../../../question";
import { setCurrentCard } from "../lib/context";
import { enqueueReview, loadPack } from "../offline/db";
import { go, session, toast } from "../store";
import { el, raw } from "../ui/dom";
import { icon } from "../ui/icons";
import { num } from "../ui/format";
import { emptyState } from "../ui/page";
import { mountExplanation } from "../ui/explanation";
import { createActiveClock } from "../lib/activeClock";
import { focusFromParams, readFocus, restShowsBreak, writeFocus } from "../lib/focusMode";
import { pomodoro, startPomodoroHeartbeat } from "../lib/pomodoroSession";
import { clockText, type PomodoroMode } from "../ui/pomodoroState";

interface Source {
  id: string;
  deck: string;
  kind: string;
  tags: string[];
  promptHtml: string;
  bodyHtml: string;
  options: { text: string }[] | null;
  multi: boolean;
  blanks: { slot: number; cue: string }[] | null;
  inlineBlank: boolean;
  trueFalse: boolean;
  canAutoGrade: boolean;
  /** Only present offline; online grading happens on the server. */
  content: CardContent | null;
  /** Only present offline; online the reveal comes back with the grade. */
  reveal: WebReveal | null;
}

const RATING_DEFS: { rating: Rating; label: string; hint: string }[] = [
  { rating: 1, label: "忘记", hint: "完全想不起" },
  { rating: 2, label: "困难", hint: "想起但吃力" },
  { rating: 3, label: "良好", hint: "正常答对" },
  { rating: 4, label: "容易", hint: "毫不费力" },
];

const KIND_LABEL: Record<string, string> = {
  choice: "选择",
  truefalse: "判断",
  blank: "填空",
  short: "简答",
  recall: "自评",
  essay: "论述",
  custom: "自定义",
};

export interface ReviewOptions {
  deck: string;
  /** One saved card list, reviewed on its own. */
  list: string;
  /** Force the offline pack even when the server answers. */
  offline: boolean;
}

export async function reviewPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const options: ReviewOptions = {
    deck: context.params.get("deck") ?? "",
    list: context.params.get("list") ?? "",
    offline: context.params.get("offline") === "1",
  };
  const host = el("div", "page page-review");
  document.body.classList.add("is-reviewing");

  const explicitFocus = focusFromParams(context.params);
  if (explicitFocus !== null) writeFocus(explicitFocus);
  let focus = explicitFocus ?? readFocus();
  let pack: WebPack | null = null;
  let mode: "online" | "offline" = options.offline ? "offline" : "online";
  let remaining: Source[] = [];
  let total = 0;
  let done = 0;
  let correct = 0;
  let active = true;

  const header = el("header", "review-head");
  const back = el("button", "icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "退出复习");
  back.appendChild(icon("back", 20));
  back.addEventListener("click", () => leave());
  header.appendChild(back);
  const headText = el("div", "review-head-text");
  const deckLabel = el("p", "review-deck", options.deck || "全部牌组");
  // The name is a nicety: the queue is already loaded by the time this lands,
  // and a list deleted on the desktop just keeps the generic label.
  if (options.list) {
    void api.lists().then((data) => {
      const list = data.lists.find((entry) => entry.id === options.list);
      if (list) deckLabel.textContent = "卡列表 · " + list.name;
    }).catch(() => undefined);
  }
  const progressLabel = el("p", "review-progress", "准备中…");
  headText.appendChild(deckLabel);
  headText.appendChild(progressLabel);
  header.appendChild(headText);
  const timer = el("span", "review-timer", "0:00");
  header.appendChild(timer);
  const focusButton = el("button", "btn btn-quiet review-focus-enter");
  focusButton.type = "button";
  focusButton.setAttribute("aria-pressed", "false");
  focusButton.setAttribute("aria-label", "进入专注模式，快捷键 F");
  focusButton.title = "专注模式 (F)";
  focusButton.appendChild(icon("focus", 16));
  focusButton.appendChild(el("span", "review-focus-enter-label", "专注"));
  header.appendChild(focusButton);

  // The focus bar is the only chrome in focus mode: one timer, one deck, one
  // way out. It subscribes to the same pomodoro session as the floating bubble,
  // so there is never a second countdown running beside the first.
  const focusbar = el("header", "review-focusbar");
  focusbar.hidden = !focus;
  const focusLeft = el("div", "focus-left");
  const focusPomo = el("button", "focus-pomo");
  focusPomo.type = "button";
  focusPomo.setAttribute("aria-label", "番茄钟：开始或暂停当前一轮");
  const focusPomoRing = el("span", "focus-pomo-ring");
  const focusPomoTime = el("span", "focus-pomo-time", "25:00");
  const focusPomoLabel = el("span", "focus-pomo-label", "番茄钟");
  focusPomo.append(focusPomoRing, focusPomoTime, focusPomoLabel);
  const focusModeButton = el("button", "focus-mode-btn");
  focusModeButton.type = "button";
  focusModeButton.setAttribute("aria-haspopup", "menu");
  focusModeButton.setAttribute("aria-expanded", "false");
  focusModeButton.appendChild(el("span", "focus-mode-text", "专注 25 分"));
  focusModeButton.appendChild(icon("chevron", 13));
  const focusMenu = el("div", "focus-menu");
  focusMenu.hidden = true;
  focusMenu.setAttribute("role", "menu");
  const FOCUS_MODES: { id: PomodoroMode; label: string }[] = [
    { id: "focus", label: "专注" },
    { id: "short", label: "短休" },
    { id: "long", label: "长休" },
  ];
  for (const mode of FOCUS_MODES) {
    const item = el("button", "focus-menu-item");
    item.type = "button";
    item.dataset.mode = mode.id;
    item.setAttribute("role", "menuitem");
    focusMenu.appendChild(item);
  }
  const focusReset = el("button", "focus-menu-item is-reset", "重置本轮");
  focusReset.type = "button";
  focusReset.setAttribute("role", "menuitem");
  focusMenu.appendChild(focusReset);
  focusLeft.append(focusPomo, focusModeButton, focusMenu);

  const focusCenter = el("div", "focus-center");
  const focusDeck = el("span", "focus-deck", options.deck || "全部牌组");
  const focusCount = el("span", "focus-count", "准备中");
  focusCenter.append(focusDeck, el("span", "focus-sep", "·"), focusCount);

  const focusRight = el("div", "focus-right");
  const focusElapsed = el("span", "focus-elapsed", "专注 00:00");
  const fullscreen = el("button", "focus-btn focus-fullscreen");
  fullscreen.type = "button";
  fullscreen.setAttribute("aria-label", "全屏");
  fullscreen.appendChild(icon("expand", 16));
  const focusExit = el("button", "focus-btn focus-exit");
  focusExit.type = "button";
  focusExit.appendChild(el("span", "", "退出专注"));
  focusExit.appendChild(el("kbd", "", "Esc"));
  focusRight.append(focusElapsed, fullscreen, focusExit);
  focusbar.append(focusLeft, focusCenter, focusRight);

  const focusEcho = el("p", "review-focus-echo");
  focusEcho.setAttribute("role", "status");
  focusEcho.hidden = true;

  const track = el("div", "review-track");
  const fill = el("span", "review-fill");
  track.appendChild(fill);

  const body = el("div", "review-body");
  const breakPanel = el("section", "focus-break");
  breakPanel.hidden = true;
  const breakKicker = el("p", "focus-break-kicker", "REST · 休息");
  const breakTime = el("p", "focus-break-time", "05:00");
  const breakTitle = el("h2", "focus-break-title", "短休");
  const breakBody = el("p", "focus-break-body", "站起来，看看远处。让刚才的组块沉下去。");
  const breakSkip = el("button", "btn btn-quiet focus-break-skip", "跳过休息，回到专注");
  breakSkip.type = "button";
  const breakExit = el("button", "focus-break-exit", "退出专注");
  breakExit.type = "button";
  const breakActions = el("div", "focus-break-actions");
  breakActions.append(breakSkip, breakExit);
  breakPanel.append(breakKicker, breakTime, breakTitle, breakBody, breakActions);

  host.append(focusbar, focusEcho, header, track, body, breakPanel);

  const cardClock = createActiveClock();
  const focusClock = createActiveClock();
  let tick: number | null = null;
  let timingCard = false;
  let nudgeTimer: number | null = null;
  let echoTimer: number | null = null;

  const MODE_LABEL: Record<PomodoroMode, string> = { focus: "专注", short: "短休", long: "长休" };
  const RATING_ECHO: Record<Rating, string> = {
    1: "下次更早再见 · 大约 10 分钟后",
    2: "明天再确认一次，会记得更牢",
    3: "按节奏推进 · 大约 3 天后",
    4: "已经稳住 · 大约 7 天后",
  };

  function formatSeconds(total: number): string {
    const seconds = Math.max(0, Math.floor(total));
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  function say(text: string, ms = 2800): void {
    if (!focus) return;
    if (echoTimer !== null) window.clearTimeout(echoTimer);
    focusEcho.textContent = text;
    focusEcho.hidden = false;
    focusEcho.classList.remove("is-on");
    // Restart the CSS entrance without forcing a layout read on every rating.
    void focusEcho.offsetWidth;
    focusEcho.classList.add("is-on");
    echoTimer = window.setTimeout(() => {
      focusEcho.classList.remove("is-on");
      focusEcho.hidden = true;
      echoTimer = null;
    }, ms);
  }

  function hideEcho(): void {
    if (echoTimer !== null) window.clearTimeout(echoTimer);
    echoTimer = null;
    focusEcho.classList.remove("is-on");
    focusEcho.hidden = true;
  }

  function paintMenu(snap: ReturnType<typeof pomodoro.snapshot>): void {
    const items = focusMenu.querySelectorAll<HTMLButtonElement>(".focus-menu-item[data-mode]");
    items.forEach((item) => {
      const mode = item.dataset.mode as PomodoroMode;
      item.textContent = MODE_LABEL[mode] + " · " + snap.settings[mode] + " 分";
      item.classList.toggle("is-current", mode === snap.state.mode);
      item.setAttribute("aria-checked", mode === snap.state.mode ? "true" : "false");
    });
    const modeText = focusModeButton.querySelector<HTMLElement>(".focus-mode-text");
    if (modeText) modeText.textContent = MODE_LABEL[snap.state.mode] + " " + snap.settings[snap.state.mode] + " 分";
  }

  function paintPomodoro(full = false): void {
    const snap = pomodoro.snapshot();
    const mode = snap.state.mode;
    focusPomoTime.textContent = clockText(snap.left);
    focusPomoLabel.textContent = mode === "focus" ? "番茄钟" : "休息中";
    focusPomoRing.style.setProperty("--pomo", (snap.ratio * 100).toFixed(2) + "%");
    focusPomo.classList.toggle("is-running", snap.state.running);
    focusPomo.setAttribute("aria-pressed", snap.state.running ? "true" : "false");
    if (full) paintMenu(snap);

    // A break held the screen only while it is actually running. A paused or
    // stale break from an earlier visit must not swallow the review page on
    // load; the focus bar can still show and resume it.
    const resting = restShowsBreak(focus, mode, snap.state.running);
    breakPanel.hidden = !resting;
    host.classList.toggle("is-break", resting);
    if (resting) {
      breakKicker.textContent = mode === "long" ? "REST · 长休" : "REST · 短休";
      breakTime.textContent = clockText(snap.left);
      breakTitle.textContent = MODE_LABEL[mode];
      breakBody.textContent = mode === "long"
        ? "这一轮结束了。离开屏幕，让注意力松开。"
        : "站起来，看看远处。让组块沉下去。";
    }
    focusbar.hidden = !focus || resting;
    document.body.classList.toggle("is-break", resting);
  }

  function syncFocus(): void {
    document.body.classList.toggle("is-focus", focus);
    host.classList.toggle("is-focus", focus);
    focusButton.classList.toggle("is-on", focus);
    focusButton.setAttribute("aria-pressed", focus ? "true" : "false");
    focusbar.hidden = !focus;
    paintPomodoro(true);
  }

  function setFocus(on: boolean, persist = true): void {
    if (focus === on) {
      syncFocus();
      return;
    }
    focus = on;
    if (persist) writeFocus(on);
    if (on) {
      focusClock.start();
      syncFocus();
      say("只看这一张卡。慢一点也没关系。", 2200);
      scheduleNudge();
    } else {
      focusClock.pause();
      hideEcho();
      clearNudge();
      syncFocus();
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    }
  }

  function clearNudge(): void {
    if (nudgeTimer !== null) window.clearTimeout(nudgeTimer);
    nudgeTimer = null;
    const nudge = body.querySelector<HTMLElement>(".review-nudge");
    document.body.classList.remove("is-nudging");
    if (nudge) {
      nudge.hidden = true;
      nudge.classList.remove("is-on");
    }
  }

  function scheduleNudge(): void {
    clearNudge();
    if (!focus || !active) return;
    nudgeTimer = window.setTimeout(() => {
      nudgeTimer = null;
      if (!active || !focus || host.classList.contains("is-break")) return;
      if (host.querySelector(".rating")) return;
      const nudge = body.querySelector<HTMLElement>(".review-nudge");
      if (!nudge) return;
      nudge.hidden = false;
      nudge.classList.add("is-on");
      // The quiet reveal hint sits in the same place and would repeat this
      // sentence; while the nudge is up, it takes the hint's slot.
      document.body.classList.add("is-nudging");
    }, 90000);
  }

  function startTimer(): void {
    cardClock.start();
    timingCard = true;
    timer.textContent = "0:00";
    scheduleNudge();
  }

  function stopTimer(): void {
    cardClock.pause();
    timingCard = false;
    clearNudge();
  }

  tick = window.setInterval(() => {
    if (!active) return;
    timer.textContent = formatSeconds(cardClock.elapsed() / 1000);
    focusElapsed.textContent = "专注 " + formatSeconds(focusClock.elapsed() / 1000);
    paintPomodoro(false);
  }, 1000);

  function closeMenu(): void {
    focusMenu.hidden = true;
    focusModeButton.setAttribute("aria-expanded", "false");
  }

  function toggleMenu(): void {
    focusMenu.hidden = !focusMenu.hidden;
    focusModeButton.setAttribute("aria-expanded", focusMenu.hidden ? "false" : "true");
  }

  function chooseMode(mode: PomodoroMode): void {
    pomodoro.switchMode(mode);
    closeMenu();
    if (focus) {
      if (mode === "focus") focusClock.resume();
      else focusClock.pause();
    }
    paintPomodoro(true);
  }

  focusPomo.addEventListener("click", () => {
    pomodoro.toggle();
    if (focus) {
      const mode = pomodoro.snapshot().state.mode;
      if (mode === "focus") focusClock.resume();
    }
    paintPomodoro(true);
  });
  focusModeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleMenu();
  });
  focusMenu.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>(".focus-menu-item");
    if (!item) return;
    if (item.classList.contains("is-reset")) {
      pomodoro.reset();
      closeMenu();
      paintPomodoro(true);
      return;
    }
    const mode = item.dataset.mode as PomodoroMode | undefined;
    if (mode) chooseMode(mode);
  });
  breakSkip.addEventListener("click", () => {
    pomodoro.switchMode("focus");
    pomodoro.toggle();
    focusClock.resume();
    paintPomodoro(true);
    say("回到这一张卡。", 1800);
  });
  breakExit.addEventListener("click", () => setFocus(false));
  focusButton.addEventListener("click", () => setFocus(!focus));
  focusExit.addEventListener("click", () => setFocus(false));
  fullscreen.addEventListener("click", () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (!document.documentElement.requestFullscreen) {
      toast("这个浏览器不支持全屏", "warn");
      return;
    }
    void document.documentElement.requestFullscreen().catch(() => toast("这个页面现在不能全屏", "warn"));
  });

  const syncFullscreen = (): void => {
    const on = Boolean(document.fullscreenElement);
    fullscreen.replaceChildren(icon(on ? "shrink" : "expand", 16));
    fullscreen.setAttribute("aria-label", on ? "退出全屏" : "全屏");
    fullscreen.classList.toggle("is-on", on);
  };
  document.addEventListener("fullscreenchange", syncFullscreen);

  const outsideMenu = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (!target || !focusLeft.contains(target)) closeMenu();
  };
  document.addEventListener("pointerdown", outsideMenu);

  // Any deliberate touch on the card dismisses the "answer silently" prompt; it
  // is scaffolding, not another thing to clear by hand.
  const dismissNudge = (): void => clearNudge();
  body.addEventListener("pointerdown", dismissNudge, true);

  const unsubscribe = pomodoro.subscribe((event) => {
    paintPomodoro(true);
    if (!focus) return;
    if (event?.kind === "focus-finished") {
      focusClock.pause();
      say(event.longBreak ? "一轮结束。这次休息长一点。" : "一轮结束。离开屏幕五分钟。", 3200);
    } else if (event?.kind === "break-finished") {
      say("休息结束。准备好再开始下一轮。", 3200);
    }
  });
  startPomodoroHeartbeat();

  const onVisibility = (): void => {
    if (!active) return;
    if (document.hidden) {
      if (timingCard) cardClock.pause();
      focusClock.pause();
      if (focus) pomodoro.pause();
      clearNudge();
      return;
    }
    if (timingCard) cardClock.resume();
    if (focus && !host.classList.contains("is-break")) focusClock.resume();
    if (timingCard && focus) say("欢迎回来，从这张卡继续。", 3200);
  };
  document.addEventListener("visibilitychange", onVisibility);

  function teardown(): void {
    if (!active) return;
    active = false;
    if (tick !== null) window.clearInterval(tick);
    tick = null;
    cardClock.pause();
    focusClock.pause();
    timingCard = false;
    clearNudge();
    hideEcho();
    closeMenu();
    unsubscribe();
    document.body.classList.remove("is-focus", "is-break", "is-reviewing", "is-judging");
    host.classList.remove("is-focus", "is-break");
    document.removeEventListener("fullscreenchange", syncFullscreen);
    document.removeEventListener("pointerdown", outsideMenu);
    document.removeEventListener("visibilitychange", onVisibility);
    body.removeEventListener("pointerdown", dismissNudge, true);
    window.removeEventListener("keydown", onKey);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }

  syncFullscreen();
  syncFocus();
  if (focus) focusClock.start();

  function leave(): void {
    teardown();
    // A list session belongs to the list: going "home" from it loses the thread
    // the person was pulling on.
    if (options.list) go("list", { id: options.list });
    else go("home");
    context.rerender();
  }

  function updateProgress(): void {
    progressLabel.textContent = num(done) + " / " + num(total) + " 已作答";
    focusCount.textContent = num(done) + " / " + num(total);
    // scaleX keeps the fill on the compositor: a width transition would relayout
    // the header on every one of the ~40 cards in a session.
    fill.style.transform = "scaleX(" + (total ? Math.min(1, done / total).toFixed(4) : "0") + ")";
  }

  // The queue is only a list of ids. Fetching 200 cards up front took seconds
  // on a phone and held the whole screen back, so the first card is fetched
  // before the screen appears and the next one is prefetched while the person
  // reads. A card that vanished between the queue and its turn is skipped.
  let queueIds: string[] = [];
  let cursor = 0;
  let queueLoaded = false;
  const loaded = new Map<string, Source>();

  async function fetchSource(id: string): Promise<Source | null> {
    const cached = loaded.get(id);
    if (cached) return cached;
    try {
      const source = fromView(await api.card(id));
      loaded.set(id, source);
      return source;
    } catch {
      return null;
    }
  }

  function prefetchNext(): void {
    const id = queueIds[cursor];
    if (id) void fetchSource(id);
  }

  async function loadOnline(): Promise<void> {
    const queue = await api.queue(options.deck, options.list);
    queueIds = queue.cards.map((summary) => summary.id);
    cursor = 0;
    queueLoaded = true;
    total = Math.max(total, done + queueIds.length);
    remaining = [];
    const first = queueIds.length ? await fetchSource(queueIds[0]) : null;
    if (first) {
      remaining.push(first);
      cursor = 1;
      prefetchNext();
    }
    if (!remaining.length) total = Math.max(total, done);
  }

  async function advance(): Promise<boolean> {
    while (cursor < queueIds.length) {
      const source = await fetchSource(queueIds[cursor]);
      cursor += 1;
      if (source) {
        remaining.push(source);
        prefetchNext();
        return true;
      }
    }
    return false;
  }

  function fromView(view: WebCardView): Source {
    return {
      id: view.id,
      deck: view.deck,
      kind: view.kind,
      tags: view.tags,
      promptHtml: view.promptHtml,
      bodyHtml: view.bodyHtml,
      options: view.options,
      multi: view.multi,
      blanks: view.blanks,
      inlineBlank: view.inlineBlank,
      trueFalse: view.trueFalse,
      canAutoGrade: view.canAutoGrade,
      content: null,
      reveal: null,
    };
  }

  function fromPack(card: WebPackCard): Source {
    return {
      id: card.id,
      deck: card.deck,
      kind: card.kind,
      tags: card.tags,
      promptHtml: card.promptHtml,
      bodyHtml: card.bodyHtml,
      options: card.options,
      multi: card.multi,
      blanks: card.blanks,
      inlineBlank: card.inlineBlank,
      trueFalse: card.trueFalse,
      canAutoGrade: card.canAutoGrade,
      content: card.content ?? null,
      reveal: card.reveal ?? null,
    };
  }

  async function ensureQueue(): Promise<boolean> {
    if (remaining.length) return true;
    if (mode === "offline") {
      if (!pack) return false;
      remaining = pack.cards.map(fromPack);
      if (!total) total = remaining.length;
      return remaining.length > 0;
    }
    try {
      if (!queueLoaded) await loadOnline();
      if (!remaining.length && queueLoaded) await advance();
      return remaining.length > 0;
    } catch (error) {
      if (error instanceof OfflineError) {
        const stored = await loadPack();
        if (stored) {
          pack = stored.pack;
          mode = "offline";
          session.online = false;
          toast("服务器连不上，改用离线卡包", "warn");
          remaining = pack.cards.map(fromPack);
          if (!total) total = remaining.length;
          return remaining.length > 0;
        }
      }
      if (error instanceof ApiError) toast(error.message, "warn");
      return false;
    }
  }

  async function next(): Promise<void> {
    if (!active) return;
    if (!(await ensureQueue())) {
      showSummary();
      return;
    }
    const card = remaining.shift();
    if (!card) {
      showSummary();
      return;
    }
    if (mode === "online") prefetchNext();
    renderCard(card);
    updateProgress();
  }

  function showSummary(): void {
    teardown();
    body.replaceChildren();
    const rate = done ? Math.round((correct / done) * 100) : 0;
    // Offline with nothing queued is not "no cards are due": the queue lives on
    // the computer. Saying the cards are done would be a plain lie.
    const stranded = !done && !session.online;
    body.appendChild(emptyState(
      stranded ? "download" : "check",
      stranded ? "离线，排不到新的卡" : done ? "这一轮完成了" : "现在没有到期的卡",
      stranded
        ? "复习要连上电脑。想离线刷，去「离线下载」生成一个离线单文件，装到这台设备上。"
        : done
          ? "共 " + done + " 张，答对 " + correct + " 张（" + rate + "%）。"
          : "可以去任务页，或者等下一批到期。",
      (() => {
        if (stranded) {
          const row = el("div", "empty-actions");
          const offline = el("button", "btn btn-primary", "去做离线单文件");
          offline.type = "button";
          offline.addEventListener("click", () => go("downloads"));
          const back = el("button", "btn btn-quiet", "回到今日");
          back.type = "button";
          back.addEventListener("click", () => leave());
          row.append(offline, back);
          return row;
        }
        const button = el("button", "btn btn-primary btn-wide", "回到今日");
        button.type = "button";
        button.addEventListener("click", () => leave());
        return button;
      })(),
    ));
    updateProgress();
  }

  /**
   * Card prompts often start with a production marker such as
   * "⏱15s｜图形1·案例1.1.2 非纯中心对称｜" on the same line as the picture.
   * Lift the title out of the paragraph so it reads as a title, and keep the
   * suggested time as a quiet meta chip instead of raw separator bars.
   */
  function tidyPrompt(prompt: HTMLElement, meta: HTMLElement): void {
    const walker = document.createTreeWalker(prompt, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode();
    const text = first?.nodeValue ?? "";
    const match = text.match(/^\s*⏱\s*(\d+)\s*(?:s|秒)?\s*[｜|]\s*(.+?)\s*[｜|]\s*/);
    if (!first || !match) return;
    const title = match[2].trim();
    first.nodeValue = text.slice(match[0].length);
    if (!first.nodeValue.trim()) first.parentNode?.removeChild(first);
    prompt.insertBefore(el("h2", "review-title", title), prompt.firstChild);
    meta.appendChild(el("span", "review-seconds", "建议 " + match[1] + " 秒"));
  }

  function renderCard(card: Source): void {
    setCurrentCard(card.id, card.deck);
    body.replaceChildren();
    focusDeck.textContent = options.list ? "卡列表" : (card.deck || options.deck || "全部牌组");
    // Re-trigger the entrance for every card, not only the first: the element is
    // new each time, but the class alone would animate only once per page.
    body.classList.remove("is-entering");
    void body.offsetWidth;
    body.classList.add("is-entering");
    const article = el("article", "card review-card");
    const meta = el("div", "review-meta");
    meta.appendChild(el("span", "chip tone-accent", card.deck));
    meta.appendChild(el("span", "chip", KIND_LABEL[card.kind] ?? card.kind));
    for (const tag of card.tags.slice(0, 2)) meta.appendChild(el("span", "chip", "#" + tag));
    article.appendChild(meta);
    if (card.bodyHtml) article.appendChild(raw(card.bodyHtml, "card-body"));
    const prompt = raw(card.promptHtml, "card-prompt");
    article.appendChild(prompt);
    tidyPrompt(prompt, meta);
    body.appendChild(article);

    const nudge = el("p", "review-nudge", "这张卡已经看了 90 秒。先给一个答案，再打开。");
    nudge.hidden = true;
    body.appendChild(nudge);

    const answerHost = el("div", "answer-host");
    body.appendChild(answerHost);

    const ratingHost = el("div", "rating-host");
    body.appendChild(ratingHost);

    if (card.kind === "choice" && card.options) {
      renderChoice(card, answerHost, ratingHost);
    } else if (card.kind === "truefalse") {
      renderTrueFalse(card, answerHost, ratingHost);
    } else if (card.kind === "blank" && card.blanks && card.blanks.length) {
      renderBlanks(card, answerHost, ratingHost);
    } else if ((card.kind === "short" || card.kind === "custom" || card.kind === "essay") && card.content !== null) {
      renderText(card, answerHost, ratingHost);
    } else if (card.canAutoGrade && card.content === null) {
      renderText(card, answerHost, ratingHost);
    } else {
      renderSelf(card, answerHost, ratingHost);
    }
    startTimer();
  }

  // -- question types -------------------------------------------------------

  function renderChoice(card: Source, answerHost: HTMLElement, ratingHost: HTMLElement): void {
    const options = card.options ?? [];
    const selected = new Set<number>();
    const list = el("div", "options");
    const submit = el("button", "btn btn-primary btn-wide", "提交答案");
    submit.type = "button";
    submit.disabled = true;

    options.forEach((option, index) => {
      const button = el("button", "option");
      button.type = "button";
      button.style.setProperty("--i", String(index));
      const key = el("span", "option-key", optionLetter(index));
      button.appendChild(key);
      button.appendChild(raw(option.text, "option-text"));
      button.addEventListener("click", () => {
        if (!card.multi) {
          selected.clear();
          selected.add(index);
          gradeChoice(card, [...selected], answerHost, ratingHost);
          return;
        }
        if (selected.has(index)) selected.delete(index);
        else selected.add(index);
        button.classList.toggle("is-selected", selected.has(index));
        button.setAttribute("aria-pressed", selected.has(index) ? "true" : "false");
        submit.disabled = selected.size === 0;
      });
      list.appendChild(button);
    });
    answerHost.appendChild(list);
    if (card.multi) {
      submit.addEventListener("click", () => gradeChoice(card, [...selected], answerHost, ratingHost));
      answerHost.appendChild(submit);
    } else {
      const skip = el("button", "btn btn-quiet btn-wide", "想不起来，直接看答案");
      skip.type = "button";
      skip.addEventListener("click", () => gradeChoice(card, [], answerHost, ratingHost));
      answerHost.appendChild(skip);
    }
  }

  function renderTrueFalse(card: Source, answerHost: HTMLElement, ratingHost: HTMLElement): void {
    const row = el("div", "bool-row");
    for (const value of [true, false]) {
      const button = el("button", "btn btn-ghost bool", value ? "对" : "错");
      button.type = "button";
      button.addEventListener("click", () => gradeBoolean(card, value, answerHost, ratingHost));
      row.appendChild(button);
    }
    answerHost.appendChild(row);
  }

  function renderBlanks(card: Source, answerHost: HTMLElement, ratingHost: HTMLElement): void {
    const fields = card.blanks ?? [];
    const form = el("form", "blanks");
    const inputs: HTMLInputElement[] = [];
    for (const field of fields) {
      const line = el("label", "blank-row");
      line.appendChild(el("span", "blank-slot", String(field.slot + 1)));
      const input = el("input", "input");
      input.type = "text";
      input.autocomplete = "off";
      input.placeholder = field.cue || "第 " + (field.slot + 1) + " 空";
      input.enterKeyHint = "done";
      inputs.push(input);
      line.appendChild(input);
      form.appendChild(line);
    }
    const submit = el("button", "btn btn-primary btn-wide", "提交答案");
    submit.type = "submit";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = fields.map((field, index) => ({ slot: field.slot, text: inputs[index]?.value ?? "" }));
      gradeBlanks(card, values, answerHost, ratingHost);
    });
    answerHost.appendChild(form);
    answerHost.appendChild(submit);
    if (inputs[0]) window.setTimeout(() => inputs[0]?.focus(), 60);
  }

  function renderText(card: Source, answerHost: HTMLElement, ratingHost: HTMLElement): void {
    const form = el("form", "text-answer");
    const input = el("textarea", "input textarea");
    input.rows = 4;
    input.placeholder = card.kind === "essay" ? "写下你的论述要点…" : "写下你的答案…";
    input.autocomplete = "off";
    form.appendChild(input);
    const submit = el("button", "btn btn-primary btn-wide", "提交答案");
    submit.type = "submit";
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      gradeText(card, input.value, answerHost, ratingHost);
    });
    answerHost.appendChild(form);
    answerHost.appendChild(submit);
    if (card.canAutoGrade) {
      const hint = el("p", "muted small", "评分会先自动判断，你可以在答案页改判。");
      answerHost.appendChild(hint);
    }
  }

  function renderSelf(card: Source, answerHost: HTMLElement, ratingHost: HTMLElement): void {
    const button = el("button", "btn btn-primary btn-wide", "显示答案");
    button.type = "button";
    button.addEventListener("click", () => {
      void (async () => {
        block.remove();
        await revealOnly(card, answerHost, ratingHost, null);
      })();
    });
    const block = el("div", "reveal-block");
    block.appendChild(button);
    block.appendChild(el("p", "reveal-hint", "先在心里说出答案，再揭开。"));
    answerHost.appendChild(block);
    if (session.online || mode === "online") {
      /* nothing else: reveal comes from the server */
    }
  }

  // -- grading --------------------------------------------------------------

  async function gradeChoice(card: Source, selected: number[], answerHost: HTMLElement, ratingHost: HTMLElement): Promise<void> {
    const response: AnswerResponse = { kind: "choice", selected };
    await grade(card, response, selected.map(optionLetter).join("") || "未作答", answerHost, ratingHost);
  }

  async function gradeBoolean(card: Source, value: boolean, answerHost: HTMLElement, ratingHost: HTMLElement): Promise<void> {
    await grade(card, { kind: "boolean", value }, value ? "对" : "错", answerHost, ratingHost);
  }

  async function gradeBlanks(
    card: Source,
    values: { slot: number; text: string }[],
    answerHost: HTMLElement,
    ratingHost: HTMLElement,
  ): Promise<void> {
    const text = values.map((value) => (value.slot + 1) + ":" + value.text).join(" ");
    await grade(card, { kind: "blanks", values }, text, answerHost, ratingHost);
  }

  async function gradeText(card: Source, text: string, answerHost: HTMLElement, ratingHost: HTMLElement): Promise<void> {
    await grade(card, { kind: "text", text }, text, answerHost, ratingHost);
  }

  interface Verdict {
    correct: boolean | null;
    ratio: number | null;
    suggested: Rating;
    reveal: WebReveal;
    items: { label: string; correct: boolean; given: string; expected: string }[];
    auto: boolean;
  }

  function localVerdict(card: Source, response: AnswerResponse, packData: WebPack): Verdict | null {
    if (!card.content) return null;
    const result = judge(card.content, response, packData.rule);
    const ratios = card.kind === "blank" || card.kind === "short"
      ? ratioRuleFor(packData.rule, card.kind)
      : DEFAULT_RATIO_RULE;
    const suggested = ratingForResult(result, packData.ratings, ratios);
    return {
      correct: result.correct,
      ratio: result.ratio ?? null,
      suggested,
      reveal: card.reveal ?? { answerHtml: "", explanationHtml: "", extraHtml: "", answerText: "" },
      items: result.items ?? [],
      auto: result.correct !== null,
    };
  }

  function onlineVerdict(result: WebGradeResult): Verdict {
    return {
      correct: result.correct,
      ratio: result.ratio,
      suggested: result.suggestedRating,
      reveal: result,
      items: result.items,
      auto: result.auto,
    };
  }

  async function grade(
    card: Source,
    response: AnswerResponse,
    responseText: string,
    answerHost: HTMLElement,
    ratingHost: HTMLElement,
  ): Promise<void> {
    answerHost.replaceChildren(el("p", "muted", "判分中…"));
    let verdict: Verdict | null = null;
    let offline = mode === "offline";
    if (!offline) {
      try {
        verdict = onlineVerdict(await api.grade(card.id, response));
      } catch (error) {
        if (error instanceof OfflineError) {
          const stored = await loadPack();
          if (stored) {
            pack = stored.pack;
            mode = "offline";
            offline = true;
            session.online = false;
            toast("已转到离线模式", "warn");
            verdict = localVerdict(card, response, pack);
          }
        }
        if (!verdict && error instanceof ApiError) toast(error.message, "warn");
      }
    }
    if (!verdict && offline && pack) verdict = localVerdict(card, response, pack);
    if (!verdict) {
      answerHost.replaceChildren(el("p", "muted", "暂时无法判分，请返回重试。"));
      return;
    }
    showVerdict(card, verdict, responseText, answerHost, ratingHost, offline);
  }

  async function revealOnly(
    card: Source,
    answerHost: HTMLElement,
    ratingHost: HTMLElement,
    verdict: Verdict | null,
  ): Promise<void> {
    let reveal: WebReveal | null = mode === "offline" ? card.reveal : null;
    if (!reveal) {
      try {
        reveal = await api.reveal(card.id);
      } catch (error) {
        if (error instanceof OfflineError) {
          const stored = await loadPack();
          if (stored) {
            pack = stored.pack;
            mode = "offline";
            session.online = false;
            toast("已转到离线模式", "warn");
            reveal = card.reveal;
          }
        }
        if (!reveal && error instanceof ApiError) toast(error.message, "warn");
      }
    }
    if (!reveal && card.reveal) reveal = card.reveal;
    const self: Verdict = verdict ?? {
      correct: null,
      ratio: null,
      suggested: 3,
      reveal: reveal ?? { answerHtml: "", explanationHtml: "", extraHtml: "", answerText: "" },
      items: [],
      auto: false,
    };
    if (!reveal) {
      answerHost.replaceChildren(el("p", "muted", "答案暂时取不到，请返回重试。"));
      return;
    }
    self.reveal = reveal;
    showVerdict(card, self, "（自评）", answerHost, ratingHost, mode === "offline");
  }

  function showVerdict(
    card: Source,
    verdict: Verdict,
    responseText: string,
    answerHost: HTMLElement,
    ratingHost: HTMLElement,
    offline: boolean,
  ): void {
    answerHost.replaceChildren();
    if (verdict.correct !== null) {
      const banner = el("div", "verdict " + (verdict.correct ? "is-correct" : "is-wrong"));
      banner.appendChild(icon(verdict.correct ? "check" : "x", 20));
      banner.appendChild(el("span", "", verdict.correct ? "答对了" : "答错了"));
      if (verdict.ratio !== null && verdict.ratio > 0 && verdict.ratio < 1) {
        banner.appendChild(el("span", "verdict-ratio", Math.round(verdict.ratio * 100) + "%"));
      }
      answerHost.appendChild(banner);
    }

    // A choice card's judge items are one row per option, which on a phone is
    // six boxes saying "未选" under a question the person just answered. Show
    // the two facts that matter (what they picked, what was right) instead.
    const optionItems = verdict.items.length >= 2 && verdict.items.every((item) => /^[A-H]$/.test(item.label));
    if (optionItems) {
      // The server labels every option row with given "选中"/"未选" and expected
      // "正确选项"/"干扰项", so these are the two sets to show.
      const picked = verdict.items.filter((item) => item.given === "选中").map((item) => item.label);
      const right = verdict.items.filter((item) => item.expected === "正确选项").map((item) => item.label);
      const line = el("div", "judge-choice");
      line.appendChild(el("span", "judge-choice-pick", "你选 " + (picked.length ? picked.join("、") : "未作答")));
      line.appendChild(el("span", "judge-choice-right", "正确 " + (right.length ? right.join("、") : "—")));
      answerHost.appendChild(line);
    } else if (verdict.items.length) {
      const table = el("div", "judge-items");
      for (const item of verdict.items) {
        const line = el("div", "judge-item" + (item.correct ? " is-correct" : " is-wrong"));
        line.appendChild(el("span", "judge-label", item.label));
        line.appendChild(el("span", "judge-given", item.given || "（空）"));
        if (!item.correct) line.appendChild(el("span", "judge-expected", "应为 " + item.expected));
        table.appendChild(line);
      }
      answerHost.appendChild(table);
    }

    const answer = el("section", "card answer-card");
    answer.appendChild(el("p", "eyebrow", "答案"));
    if (verdict.reveal.answerHtml) answer.appendChild(raw(verdict.reveal.answerHtml, "answer-body"));
    else if (verdict.reveal.answerText) answer.appendChild(el("p", "answer-text", verdict.reveal.answerText));
    if (verdict.reveal.explanationHtml || verdict.reveal.explanationBlocks?.length) {
      answer.appendChild(el("p", "eyebrow", "解析"));
      mountExplanation(answer, verdict.reveal);
    }
    if (verdict.reveal.extraHtml) answer.appendChild(raw(verdict.reveal.extraHtml, "answer-body"));
    answerHost.appendChild(answer);

    renderRatings(card, verdict, responseText, ratingHost, offline);
  }

  function renderRatings(
    card: Source,
    verdict: Verdict,
    responseText: string,
    ratingHost: HTMLElement,
    offline: boolean,
  ): void {
    ratingHost.replaceChildren();
    // The rating bar sticks to the bottom, so the explanation needs room to end
    // above it instead of running underneath.
    document.body.classList.add("is-judging");
    const bar = el("div", "rating-bar");
    const hint = el("p", "rating-hint", offline ? "离线评分先记在本机，联网后自动同步。" : "这次回忆有多牢？它决定下次出现的时间。");
    ratingHost.appendChild(hint);
    for (const def of RATING_DEFS) {
      const button = el("button", "rating rating-" + def.rating);
      button.type = "button";
      if (def.rating === verdict.suggested) button.classList.add("is-suggested");
      button.appendChild(el("b", "rating-label", def.label));
      button.appendChild(el("span", "rating-hint-text", def.hint));
      button.addEventListener("click", () => {
        void commit(card, def.rating, verdict, responseText, offline);
      });
      bar.appendChild(button);
    }
    ratingHost.appendChild(bar);
  }

  async function commit(
    card: Source,
    rating: Rating,
    verdict: Verdict,
    responseText: string,
    offline: boolean,
  ): Promise<void> {
    cardClock.pause();
    const durationMs = Math.max(1000, Math.round(cardClock.elapsed()));
    const judgedBy: "auto" | "self" = verdict.auto ? "auto" : "self";
    const override = verdict.auto && rating !== verdict.suggested;
    if (offline) {
      await enqueueReview({
        eventId: actionId(),
        cardId: card.id,
        rating,
        durationMs,
        judgedBy,
        response: responseText || undefined,
        override,
        reviewedAt: Date.now(),
      });
    } else {
      try {
        await api.answer({
          cardId: card.id,
          rating,
          durationMs,
          judgedBy,
          response: responseText || undefined,
          override,
          listId: options.list || undefined,
          eventId: actionId(),
        });
      } catch (error) {
        if (error instanceof OfflineError) {
          await enqueueReview({
            eventId: actionId(),
            cardId: card.id,
            rating,
            durationMs,
            judgedBy,
            response: responseText || undefined,
            override,
            reviewedAt: Date.now(),
          });
          mode = "offline";
          session.online = false;
          toast("已记在本机，联网后同步", "warn");
        } else if (error instanceof ApiError) {
          toast(error.message, "warn");
          return;
        } else {
          return;
        }
      }
    }
    done += 1;
    if (verdict.correct === true) correct += 1;
    if (focus) say(RATING_ECHO[rating], 2600);
    stopTimer();
    updateProgress();
    void next();
  }

  // Keyboard: numbers rate, Enter submits, 1-4 also work while asking only as
  // ratings after the answer is visible. Desktop convenience, no mobile impact.
  const onKey = (event: KeyboardEvent): void => {
    if (!active) return;
    const target = event.target as HTMLElement | null;
    const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
    if (event.key === "Escape") {
      if (!focusMenu.hidden) {
        closeMenu();
        return;
      }
      if (focus) {
        event.preventDefault();
        setFocus(false);
        return;
      }
      leave();
      return;
    }
    if (typing) return;
    if ((event.key === "f" || event.key === "F") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      setFocus(!focus);
      return;
    }
    if (host.classList.contains("is-break")) return;
    // While the question is open there is no rating bar, so the same number keys
    // and A-D pick an option. After the answer appears 1-4 rate again.
    const asking = !host.querySelector(".rating");
    if (asking) {
      const options = host.querySelectorAll<HTMLButtonElement>(".option");
      const letter = event.key.toUpperCase();
      const byLetter = "ABCD".indexOf(letter);
      const index = byLetter >= 0 ? byLetter : Number(event.key) - 1;
      if (options.length && index >= 0 && index < options.length) {
        event.preventDefault();
        options[index].click();
        return;
      }
    }
    const rating = Number(event.key);
    if (rating >= 1 && rating <= 4) {
      const button = host.querySelector<HTMLButtonElement>(".rating-" + rating);
      if (button) {
        event.preventDefault();
        button.click();
      }
    }
  };
  window.addEventListener("keydown", onKey);

  // The page is replaced by the router without a teardown hook, so the timer is
  // stopped by an observer on the app container rather than left running.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(host)) {
      teardown();
      observer.disconnect();
      window.removeEventListener("keydown", onKey);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Pairing lapses are a normal event (the desktop can reset); the router shows
  // the pairing screen when the first request says 401.
  try {
    await next();
  } catch (error) {
    if (error instanceof ApiError) toast(error.message, "warn");
  }
  return host;
}