/**
 * Today: the one screen that answers "what should I do right now".
 *
 * The order is the product decision. A person opening this on a phone at 7am has
 * one question, so the due count and the start button come first; the numbers
 * that explain the week come after; and the tasks are inline-checkable because
 * making them a link to another screen is how a to-do list stops being used.
 *
 * Three rules this file keeps:
 *
 *  - Every section is a number the person can act on, or a way into an action.
 *  - Comparison lives next to the value it qualifies ("比昨天 +4"), never in a
 *    legend or a tooltip: on a phone there is no hover.
 *  - The markup uses class names the stylesheet defines. A class invented here
 *    is a class nobody styled — that is how the first version of this page
 *    rendered as unstyled text.
 *
 * The recap is the only state that is cached (once per day on the desktop, and
 * once more in IndexedDB) so a reload with the laptop asleep still shows the
 * last copy instead of an error.
 */

import { actionId, api, ApiError, OfflineError } from "../api";
import { activityBars, forecastBars } from "../charts";
import type {
  WebDashboard,
  WebDeckProgress,
  WebDayPoint,
  WebRecap,
  WebRecentEntry,
  WebTask,
  WebTasks,
  WebWrongEntry,
} from "../../protocol";
import { go, session, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { dayLabel, num } from "../ui/format";
import { countUp, firstVisit, staggerIn } from "../ui/motion";
import { pageHeader, section, segmented } from "../ui/page";
import { taskRow } from "../ui/taskRow";
import { enqueueTask, getMeta, setMeta } from "../offline/db";

const STATUS_LABEL: Record<string, string> = {
  fog: "迷雾",
  exploring: "探索中",
  solid: "稳固",
  autonomous: "自主",
};

/** The status chip's tone: progress, not alarm. A solid deck is not a warning. */
const STATUS_TONE: Record<string, string> = {
  fog: "",
  exploring: "tone-accent",
  solid: "tone-ok",
  autonomous: "tone-ok",
};

const RATING_LABEL: Record<number, string> = { 1: "忘记", 2: "困难", 3: "良好", 4: "容易" };

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了";
  if (hour < 11) return "早上好";
  if (hour < 14) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

function dateLabel(): string {
  const now = new Date();
  return (now.getMonth() + 1) + " 月 " + now.getDate() + " 日 · 周" + "日一二三四五六"[now.getDay()];
}

export interface PageContext {
  params: URLSearchParams;
  rerender: () => void;
}

export async function homePage(context: PageContext): Promise<HTMLElement> {
  const host = el("div", "page page-home");
  host.appendChild(skeleton(3));
  const dashboard = await api.dashboard(context.params.get("deck") ?? "");
  // /api/dashboard carries the vault name; this is the first authenticated
  // call, so it is where the phone learns what to call this computer.
  if (dashboard.name) session.serverName = dashboard.name;

  const [tasks, recent, wrong, recap] = await Promise.all([
    api.tasks().catch((): WebTasks | null => null),
    api.recent(10).catch((): { entries: WebRecentEntry[] } | null => null),
    api.wrong(5).catch((): { entries: WebWrongEntry[] } | null => null),
    loadRecap(dashboard.day),
  ]);

  host.replaceChildren();
  render(host, context, dashboard, tasks, recent?.entries ?? null, wrong?.entries ?? null, recap);
  return host;
}

/**
 * Today's recap, cached per civil day.
 *
 * The desktop also caches it; this second layer is what makes the card survive a
 * reload on a phone whose laptop has since gone to sleep. A failed fetch falls
 * back to the stored copy and never blocks the rest of the page.
 */
async function loadRecap(day: string): Promise<{ recap: WebRecap | null; stale: boolean }> {
  const key = "sfc-recap:" + day;
  try {
    const recap = await api.recap(day);
    void setMeta(key, recap);
    return { recap, stale: false };
  } catch {
    const cached = await getMeta<WebRecap>(key);
    return { recap: cached, stale: Boolean(cached) };
  }
}

/** Yesterday's line in the series, or null when the series does not reach back that far. */
function previousDay(series: WebDayPoint[], today: string): WebDayPoint | null {
  const index = series.findIndex((point) => point.day === today);
  if (index > 0) return series[index - 1];
  if (index === -1 && series.length) return series[series.length - 1];
  return null;
}

/** "比昨天 +4" — the comparison is the sentence, not a second number to decode. */
function compareLabel(current: number, previous: number | null): string {
  if (previous === null) return "还没有昨天的记录";
  const delta = current - previous;
  if (delta === 0) return "和昨天一样";
  return "比昨天 " + (delta > 0 ? "+" : "−") + Math.abs(delta);
}

function hero(dashboard: WebDashboard, animate: boolean): HTMLElement {
  const card = el("section", "w-hero");

  const top = el("div", "w-hero-top");
  const main = el("div", "w-hero-main");
  main.appendChild(el("p", "w-hero-kicker", "TODAY · 今日节奏"));

  const goal = Math.max(1, dashboard.today.goal);
  const answered = Math.max(0, dashboard.today.answered);
  const line = el("div", "w-hero-goal");
  const number = el("span", "w-hero-number", num(answered));
  line.appendChild(number);
  line.appendChild(el("span", "w-hero-goal-total", "/ " + num(dashboard.today.goal)));
  line.appendChild(el("span", "w-hero-goal-unit", "张"));
  main.appendChild(line);

  const remaining = Math.max(0, dashboard.today.goal - answered);
  main.appendChild(el("p", "w-hero-advice",
    remaining > 0
      ? "再完成 " + remaining + " 张，今天的刻度就满了。"
      : answered > 0
        ? "今天的刻度已满。收手，明天再来。"
        : "先做一张，把今天的刻度点亮。"));

  // Thirty cells, not a ring: a row of marks is read as a count, and a count is
  // what "how much of today is left" actually is.
  const scale = el("div", "w-scale");
  scale.setAttribute("role", "img");
  scale.setAttribute("aria-label", "今日目标 " + answered + " / " + dashboard.today.goal);
  const cells = 30;
  const lit = dashboard.today.goal > 0 ? Math.min(cells, Math.round((answered / goal) * cells)) : 0;
  for (let index = 0; index < cells; index += 1) {
    const cell = el("span", "w-scale-cell" + (index < lit ? " is-on" : ""));
    if (index === lit && lit < cells) cell.classList.add("is-next");
    scale.appendChild(cell);
  }
  main.appendChild(scale);
  main.appendChild(el("p", "w-hero-scale-note", "每格 = 目标的 1/30。不是容量，是今天的收手线。"));
  top.appendChild(main);

  const aside = el("div", "w-hero-aside");
  aside.appendChild(el("p", "w-hero-aside-kicker", "BACKLOG · 到期池"));
  const backlog = el("div", "w-hero-backlog");
  backlog.appendChild(el("span", "w-hero-backlog-value", num(dashboard.today.due)));
  backlog.appendChild(el("span", "w-hero-backlog-unit", "张"));
  aside.appendChild(backlog);
  aside.appendChild(el("p", "w-hero-aside-note", "库存，不是今天必须清完的量。"));
  const split = el("p", "w-hero-split");
  split.appendChild(el("span", "", "新卡 " + num(dashboard.counts.new)));
  split.appendChild(el("span", "w-hero-split-dot", "·"));
  split.appendChild(el("span", "", "学习中 " + num(dashboard.counts.learning)));
  split.appendChild(el("span", "w-hero-split-dot", "·"));
  split.appendChild(el("span", "", "复习 " + num(dashboard.counts.review)));
  aside.appendChild(split);
  top.appendChild(aside);
  card.appendChild(top);

  const actions = el("div", "w-hero-actions");
  const start = el("button", "btn btn-primary w-hero-start");
  start.type = "button";
  start.appendChild(icon("cards", 18));
  start.appendChild(el("span", "", dashboard.today.due > 0 || dashboard.counts.new > 0 ? "继续复习" : "已清空，去任务"));
  start.addEventListener("click", () => {
    if (dashboard.today.due === 0 && dashboard.counts.new === 0) go("tasks");
    else go("review");
  });
  actions.appendChild(start);
  if (dashboard.wrongCount > 0) {
    const mistakes = el("button", "btn btn-quiet");
    mistakes.type = "button";
    mistakes.appendChild(el("span", "", "错题 " + dashboard.wrongCount));
    mistakes.addEventListener("click", () => go("wrong"));
    actions.appendChild(mistakes);
  }
  card.appendChild(actions);

  if (animate) countUp(number, answered);
  return card;
}

/**
 * Four numbers that describe today, each with the comparison that makes it mean
 * something. This replaces the old row of four raw card-state counts: those are
 * still on the page (in the hero's second line), but they are inventory, not a
 * reason to open the app.
 */
function kpiRow(dashboard: WebDashboard): HTMLElement {
  const yesterday = previousDay(dashboard.series, dashboard.day);
  const row = el("div", "kpi-row w-kpi-row");

  const answered = el("div", "kpi");
  answered.appendChild(el("span", "kpi-value", num(dashboard.today.answered)));
  answered.appendChild(el("span", "kpi-label", "今天已作答"));
  answered.appendChild(el("span", "kpi-hint", compareLabel(dashboard.today.answered, yesterday ? yesterday.reviews : null)));
  row.appendChild(answered);

  const accuracy = el("div", "kpi");
  accuracy.appendChild(el("span", "kpi-value",
    dashboard.accuracy50.count > 0 ? Math.round(dashboard.accuracy50.value * 100) + "%" : "—"));
  accuracy.appendChild(el("span", "kpi-label", "近 50 张正确率"));
  accuracy.appendChild(el("span", "kpi-hint",
    dashboard.accuracy50.count > 0
      ? "共 " + dashboard.accuracy50.count + " 张作数"
      : "做几张才看得准"));
  row.appendChild(accuracy);

  const streak = el("div", "kpi");
  streak.appendChild(el("span", "kpi-value", String(dashboard.streak.current)));
  streak.appendChild(el("span", "kpi-label", "天连续"));
  streak.appendChild(el("span", "kpi-hint", "最长 " + dashboard.streak.longest + " 天"));
  row.appendChild(streak);

  const wrong = el("button", "kpi kpi-link");
  wrong.type = "button";
  wrong.appendChild(el("span", "kpi-value", String(dashboard.wrongCount)));
  wrong.appendChild(el("span", "kpi-label", "错题"));
  wrong.appendChild(el("span", "kpi-hint", dashboard.wrongCount ? "去收拾它们" : "一张都没有"));
  wrong.addEventListener("click", () => go("wrong"));
  row.appendChild(wrong);
  return row;
}

/** The day in one paragraph, conclusion first, then the numbers behind it. */
function recapCard(recap: WebRecap | null, stale: boolean): HTMLElement {
  const extra = el("button", "link", "让 AI 复盘");
  extra.type = "button";
  extra.addEventListener("click", () => go("ai", { action: "recap" }));
  const card = section("今日复盘", extra, "section-recap");
  if (!recap) {
    card.appendChild(el("p", "muted", "今天还没有记录，复习几张就会出现复盘。"));
    return card;
  }
  const lead = recap.lines[0];
  if (lead) card.appendChild(el("p", "recap-lead", lead));

  const strip = el("div", "recap-strip");
  strip.appendChild(recapFact(num(recap.reviews), "次作答"));
  strip.appendChild(recapFact(recap.reviews ? Math.round(recap.accuracy * 100) + "%" : "—", "正确率"));
  strip.appendChild(recapFact(recap.uniqueCards ? String(recap.uniqueCards) : "0", "张卡"));
  strip.appendChild(recapFact(String(recap.minutes), "分钟"));
  card.appendChild(strip);

  if (recap.lines.length > 1) {
    const lines = el("div", "recap-lines");
    for (const line of recap.lines.slice(1)) lines.appendChild(el("p", "recap-line", line));
    card.appendChild(lines);
  }

  if (recap.weakestDeck) {
    const weakest = el("button", "recap-weakest");
    weakest.type = "button";
    weakest.appendChild(el("span", "", "最弱：" + recap.weakestDeck.name));
    weakest.appendChild(el("span", "", Math.round(recap.weakestDeck.accuracy * 100) + "% · " + recap.weakestDeck.count + " 次"));
    weakest.addEventListener("click", () => go("cards", { deck: recap.weakestDeck?.name ?? "" }));
    card.appendChild(weakest);
  }
  if (stale) card.appendChild(el("p", "muted small", "这是上次连上电脑时的复盘。"));
  return card;
}

function recapFact(value: string, label: string): HTMLElement {
  const cell = el("div", "recap-fact");
  cell.appendChild(el("span", "recap-fact-value", value));
  cell.appendChild(el("span", "recap-fact-label", label));
  return cell;
}

function tasksCard(tasks: WebTasks | null, dashboard: WebDashboard, context: PageContext): HTMLElement {
  const viewAll = el("button", "link", "查看全部");
  viewAll.type = "button";
  viewAll.addEventListener("click", () => go("tasks"));
  const card = section("今日任务", viewAll, "section-tasks");
  if (!tasks || !tasks.available) {
    card.appendChild(el("p", "muted", "任务插件当前不可用。"));
    return card;
  }
  const due = tasks.groups.overdue.length + tasks.groups.today.length;
  const doneToday = tasks.groups.done.filter((task) => task.doneToday).length;
  const plate = due + doneToday;
  if (plate > 0) {
    // A thin bar above the rows: the fraction done is the one thing a task list
    // on a home screen is actually reporting.
    const progress = el("div", "task-progress");
    const track = el("div", "task-progress-track");
    const fill = el("div", "task-progress-fill");
    // scaleX rather than width: a width transition relayouts the row on every
    // frame, and the rows below it move while the person is reading them.
    fill.style.transform = "scaleX(" + (doneToday / plate).toFixed(3) + ")";
    track.appendChild(fill);
    progress.appendChild(track);
    progress.appendChild(el("span", "task-progress-label", "今天 " + doneToday + " / " + plate + " 件"));
    card.appendChild(progress);
  }

  const items: WebTask[] = [...tasks.groups.overdue, ...tasks.groups.today].slice(0, 3);
  if (!items.length) {
    card.appendChild(el("p", "muted", doneToday > 0 ? "今天的任务已经做完，" + doneToday + " 件。" : "今天没有安排任务。"));
    return card;
  }
  for (const task of items) {
    const row = taskRow(task, {
      today: dashboard.day,
      compact: true,
      onToggle: (_target, next) => {
        void toggle(task, next, context);
      },
      onOpen: (target) => go("task", { id: target.id }),
    });
    card.appendChild(row);
  }
  if (due > items.length) card.appendChild(el("p", "muted small", "还有 " + (due - items.length) + " 件今天到期或已逾期。"));
  return card;
}

async function toggle(task: WebTask, targetDone: boolean, context: PageContext): Promise<void> {
  try {
    await api.toggleTask(task.id, targetDone, actionId());
    toast(targetDone ? "已标记完成" : "已取消完成", "ok");
    context.rerender();
  } catch (error) {
    if (error instanceof OfflineError) {
      await enqueueTask({
        eventId: actionId(),
        taskId: task.id,
        targetDone,
        at: Date.now(),
      });
      toast("已记下，联网后同步", "ok");
      context.rerender();
      return;
    }
    if (error instanceof ApiError) toast(error.message, "warn");
  }
}

/** "09:41" from the review's own instant, so a night owl sees night times. */
function clockOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
}

/**
 * Recent answers and outstanding mistakes, behind one segmented switch.
 *
 * They answer the same question ("what have I been getting wrong") and used to
 * sit in two stacked cards, which on a phone meant scrolling past ten answered
 * rows to find the one subject worth re-reading.
 */
function activityCard(recent: WebRecentEntry[] | null, wrong: WebWrongEntry[] | null): HTMLElement {
  const host = el("section", "section section-activity");
  const head = el("div", "section-head");
  head.appendChild(el("h2", "section-title", "学习动态"));
  const count = el("span", "section-count", "");
  const tools = el("div", "activity-tools");
  host.appendChild(head);

  const body = el("div", "activity-body");
  const renderRecent = () => {
    count.textContent = recent && recent.length ? recent.length + " 条" : "";
    body.replaceChildren();
    if (!recent || !recent.length) {
      body.appendChild(el("p", "muted", "还没有复习记录。"));
      return;
    }
    const list = el("div", "recent-rows");
    for (const entry of recent.slice(0, 8)) {
      const row = el("button", "recent-row");
      row.type = "button";
      const dot = el("span", "recent-dot " + (entry.correct === false ? "is-bad" : entry.correct ? "is-ok" : ""));
      dot.textContent = entry.correct === false ? "×" : entry.correct ? "√" : "·";
      row.appendChild(dot);
      const text = el("div", "recent-text");
      text.appendChild(el("p", "recent-title", entry.preview));
      const meta = el("p", "recent-meta");
      meta.textContent = entry.deck + " · " + RATING_LABEL[entry.rating] + " · " + Math.round(entry.durationMs / 1000) + " 秒";
      text.appendChild(meta);
      row.appendChild(text);
      const when = el("span", "recent-when", clockOf(entry.reviewedAt));
      row.appendChild(when);
      row.addEventListener("click", () => go("card", { id: entry.cardId }));
      list.appendChild(row);
    }
    body.appendChild(list);
  };

  const renderWrong = () => {
    count.textContent = wrong && wrong.length ? wrong.length + " 张" : "";
    body.replaceChildren();
    if (!wrong || !wrong.length) {
      body.appendChild(el("p", "muted", "还没有错题，保持住。"));
      return;
    }
    const list = el("div", "wrong-rows");
    for (const entry of wrong) {
      const row = el("button", "wrong-row");
      row.type = "button";
      const text = el("div", "wrong-text");
      text.appendChild(el("p", "wrong-title", entry.preview));
      text.appendChild(el("p", "wrong-meta",
        entry.deck + " · 错 " + entry.wrongCount + " 次" + (entry.lastDay ? " · 上次 " + entry.lastDay.slice(5) : "")));
      if (entry.lastResponse) text.appendChild(el("p", "wrong-response", "上次答：" + entry.lastResponse));
      row.appendChild(text);
      row.addEventListener("click", () => go("card", { id: entry.cardId }));
      list.appendChild(row);
    }
    body.appendChild(list);
    const all = el("button", "link activity-more", "全部错题");
    all.type = "button";
    all.addEventListener("click", () => go("wrong"));
    body.appendChild(all);
  };

  renderRecent();
  const switch_ = segmented(
    [{ value: "recent", label: "最近" }, { value: "wrong", label: "错题" }],
    "recent",
    (value) => {
      if (value === "wrong") renderWrong();
      else renderRecent();
    },
  );
  tools.appendChild(count);
  tools.appendChild(switch_);
  head.appendChild(tools);
  host.appendChild(body);
  return host;
}

/**
 * One deck, as a row you can tap.
 *
 * The bar is due-vs-total: that is the pair that decides whether a deck is
 * keeping up, and due is the only part that asks for something today.
 */
function deckRow(deck: WebDeckProgress): HTMLElement {
  const button = el("button", "deck-row");
  button.type = "button";
  const head = el("div", "deck-head");
  head.appendChild(el("span", "deck-name", deck.name));
  if (deck.due > 0) head.appendChild(el("span", "deck-due has-due", deck.due + " 到期"));
  button.appendChild(head);

  const ratio = deck.cards ? deck.due / deck.cards : 0;
  const track = el("div", "deck-track");
  const fill = el("div", "deck-fill");
  fill.style.width = (deck.due > 0 ? Math.max(3, Math.round(ratio * 100)) : 0) + "%";
  track.appendChild(fill);
  button.appendChild(track);
  button.title = deck.name + "：" + deck.cards + " 张，今天到期 " + deck.due + " 张";

  const meta = el("div", "deck-meta");
  meta.appendChild(el("span", "deck-sub", deck.cards + " 张 · 已安排 " + Math.max(0, deck.cards - deck.due)));
  if (deck.status && STATUS_LABEL[deck.status]) {
    meta.appendChild(el("span", "chip " + (STATUS_TONE[deck.status] ?? ""), STATUS_LABEL[deck.status]));
  }
  button.appendChild(meta);
  button.addEventListener("click", () => go("cards", { deck: deck.name }));
  return button;
}

function deckList(dashboard: WebDashboard): HTMLElement {
  const card = section("牌组进度", dashboard.decks.length ? el("span", "section-count", dashboard.decks.length + " 个") : null);
  const progress = dashboard.progress.length ? dashboard.progress : dashboard.decks.map((deck) => ({ ...deck, status: null }));
  if (!progress.length) {
    card.appendChild(el("p", "muted", "还没有牌组。"));
    return card;
  }
  const list = el("div", "deck-grid");
  for (const deck of progress) list.appendChild(deckRow(deck));
  card.appendChild(list);
  return card;
}

function render(
  host: HTMLElement,
  context: PageContext,
  dashboard: WebDashboard,
  tasks: WebTasks | null,
  recent: WebRecentEntry[] | null,
  wrong: WebWrongEntry[] | null,
  recap: { recap: WebRecap | null; stale: boolean },
): void {
  const animate = firstVisit("sfc-home-seen");
  host.appendChild(pageHeader({
    eyebrow: greeting(),
    title: "今天要复习的",
    subtitle: "数据在 " + (session.serverName || "电脑") + " 上的 Obsidian，评分会立即写回。",
    meta: dateLabel(),
  }));

  host.appendChild(hero(dashboard, animate));
  host.appendChild(kpiRow(dashboard));

  const columns = el("div", "home-cols");
  const main = el("div", "home-main");
  main.appendChild(recapCard(recap.recap, recap.stale));
  main.appendChild(tasksCard(tasks, dashboard, context));
  main.appendChild(activityCard(recent, wrong));

  const aside = el("div", "home-aside");
  if (dashboard.series.length) {
    const total = dashboard.series.reduce((sum, point) => sum + point.reviews, 0);
    const card = section("近两周", el("span", "section-count", "日均 " + Math.round(
      total / Math.max(1, dashboard.series.length),
    ) + " 张"));
    card.appendChild(activityBars(dashboard.series));
    card.appendChild(el("p", "muted small", "共 " + total + " 张 · 今天 " + dashboard.today.answered + " 张"));
    aside.appendChild(card);
  }
  if (dashboard.forecast.length) {
    const card = section("未来 7 天到期", el("span", "section-count", "张"));
    card.appendChild(forecastBars(dashboard.forecast, dashboard.day));
    const first = dashboard.forecast[0];
    if (first) card.appendChild(el("p", "muted small", dayLabel(first.day, dashboard.day) + " 有 " + first.count + " 张到期"));
    aside.appendChild(card);
  }
  columns.appendChild(main);
  if (aside.childElementCount) columns.appendChild(aside);
  host.appendChild(columns);

  host.appendChild(deckList(dashboard));

  if (animate) staggerIn([
    host.querySelector<HTMLElement>(".kpi-row"),
    host.querySelector<HTMLElement>(".section-recap"),
    host.querySelector<HTMLElement>(".section-tasks"),
  ].filter((node): node is HTMLElement => Boolean(node)));
  void context;
}
