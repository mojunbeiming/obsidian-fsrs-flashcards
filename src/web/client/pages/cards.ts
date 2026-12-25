/**
 * The card library: every card in the vault, found without scrolling the vault.
 *
 * The server does the filtering and the paging; this screen owns only the
 * question "which filter is on" and the debounce in front of the text field.
 * Each row carries a preview for hover/long-press and opens the detail page on
 * tap, so the list never has to render a whole card.
 *
 * Filters are reversible: tapping the chip that is already on turns it off,
 * and the summary row above the results removes one dimension at a time. The
 * saved card lists live in this module too, as a second view plus a filter --
 * "the lists are not in the card module" was a navigation gap, not a data one.
 */

import { api, type ApiError, OfflineError } from "../api";
import type { WebCardListItem, WebDashboard, WebListSummary } from "../../protocol";
import { go, skeleton } from "../store";
import { el } from "../ui/dom";
import { attachPreview } from "../ui/preview";
import { attachTip } from "../ui/tip";
import { emptyState, pageHeader, segmented } from "../ui/page";
import { moduleTabs } from "../ui/tabs";
import { viewSwitch } from "../ui/viewSwitch";
import { readView, saveView, viewClass, type ViewMode } from "../lib/viewMode";
import { dayLabel, num } from "../ui/format";
import { activeFilterCount, cardsQueryHash, clearFilter, EMPTY_CARDS_QUERY, readCardsQuery, toggleChoice, type CardsQueryState } from "../lib/cardsQuery";
import { logEvent } from "../lib/log";

type SortKey = "" | "reps" | "lapses" | "difficulty" | "deck";

const STATE_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "全部" },
  { value: "due", label: "到期" },
  { value: "new", label: "新卡" },
  { value: "learning", label: "学习中" },
  { value: "review", label: "复习" },
  { value: "wrong", label: "错题" },
];

const SORTS: { value: SortKey; label: string }[] = [
  { value: "", label: "按到期" },
  { value: "reps", label: "复习最多" },
  { value: "lapses", label: "遗忘最多" },
  { value: "difficulty", label: "最难" },
  { value: "deck", label: "按牌组" },
];

const PAGE_SIZE = 50;

export interface PageContext {
  params: URLSearchParams;
  rerender: () => void;
}

export async function cardsPage(context: PageContext): Promise<HTMLElement> {
  const query: CardsQueryState = readCardsQuery(context.params);

  const host = el("div", "page page-cards");
  host.appendChild(skeleton(4));

  let dashboard: WebDashboard | null = null;
  let lists: WebListSummary[] = [];
  let total = 0;
  let items: WebCardListItem[] = [];
  let view: ViewMode = readView("cards");
  // Every load is numbered, and only the newest one may paint. A filter row
  // invites fast taps, and the old guard (`if (loading) return`) simply dropped
  // the later taps: the chip lit up and the list kept the previous filter.
  let seq = 0;
  let error: string | null = null;
  // Distinguishes "the computer is off" from "this library is empty": only the
  // first one has a way out (a generated offline file).
  let offlineError = false;
  const previewCache = new Map<string, Awaited<ReturnType<typeof api.card>>>();

  const [loadedDashboard, loadedLists] = await Promise.allSettled([api.dashboard(), api.lists()]);
  if (loadedDashboard.status === "fulfilled") dashboard = loadedDashboard.value;
  else if (loadedDashboard.reason instanceof OfflineError) error = "连不上电脑，卡片库需要在线查看。";
  else error = "卡片库加载失败。";
  if (loadedLists.status === "fulfilled") lists = loadedLists.value.lists;

  const tabsHost = el("div", "page-module-host");
  const headHost = el("div", "page-head-host");
  const toolbarHost = el("div", "cards-toolbar");
  const summaryHost = el("div", "cards-summary");
  const listHost = el("div", "card-list " + viewClass(view));
  const footHost = el("div", "cards-foot");

  tabsHost.appendChild(moduleTabs([
    { route: "cards", label: "卡片库", iconName: "cards" },
    { route: "lists", label: "卡列表", iconName: "book", badge: lists.length ? String(lists.length) : "" },
  ], "cards"));

  host.replaceChildren(tabsHost, headHost, toolbarHost, summaryHost, listHost, footHost);

  function syncUrl(): void {
    history.replaceState(null, "", cardsQueryHash(query));
  }

  function apply(): void {
    syncUrl();
    renderToolbar();
    renderSummary();
    void load(true);
  }

  async function load(reset: boolean): Promise<void> {
    const mine = ++seq;
    error = null;
    offlineError = false;
    if (reset) {
      query.offset = 0;
      items = [];
      listHost.replaceChildren(skeleton(3));
    }
    footHost.replaceChildren();
    let failure: string | null = null;
    let page: Awaited<ReturnType<typeof api.cards>> | null = null;
    try {
      page = await api.cards({
        q: query.q,
        deck: query.deck,
        state: query.state,
        kind: query.kind,
        tag: query.tag,
        sort: query.sort,
        list: query.list,
        offset: query.offset,
        limit: PAGE_SIZE,
      });
    } catch (caught) {
      failure = caught instanceof OfflineError ? "连不上电脑。" : (caught as ApiError).message || "加载失败。";
      offlineError = caught instanceof OfflineError;
      logEvent("warn", "cards", "卡片库加载失败", { error: failure });
    }
    if (mine !== seq) return;
    if (page) {
      total = page.total;
      items = reset || query.offset === 0 ? page.cards : items.concat(page.cards);
    } else {
      error = failure;
    }
    renderList();
    renderFoot();
  }

  function headerText(): void {
    headHost.replaceChildren();
    const head = pageHeader({
      title: "卡片库",
      subtitle: "搜索题面、答案、解析和标签；点开看整张卡。",
      meta: num(total) + " 条匹配",
    });
    head.appendChild(viewSwitch(view, setView));
    headHost.appendChild(head);
  }

  /** The layout is this surface's own preference; the rows themselves stay. */
  function setView(mode: ViewMode): void {
    if (mode === view) return;
    view = mode;
    saveView("cards", mode);
    listHost.classList.remove("is-view-list", "is-view-grid", "is-view-compact");
    listHost.classList.add(viewClass(mode));
  }

  function renderToolbar(): void {
    toolbarHost.replaceChildren();

    const search = el("input", "input cards-search");
    search.type = "search";
    search.placeholder = "搜题、答案、标签…";
    search.value = query.q;
    search.setAttribute("aria-label", "搜索卡片");
    let timer: number | null = null;
    search.addEventListener("input", () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        query.q = search.value.trim();
        apply();
      }, 260);
    });
    toolbarHost.appendChild(search);

    // The state row is one-of-many with a real "全部" entry, so tapping the
    // active one is allowed to fall back to it (segmented handles that).
    const states = segmented<string>(STATE_OPTIONS, query.state, (value) => {
      query.state = value;
      apply();
    });
    toolbarHost.appendChild(states);

    const deckRow = filterRow("牌组");
    const deckChips: { value: string; button: HTMLButtonElement }[] = [];
    const decks = dashboard?.progress ?? [];
    const allDecks = chipButton("全部牌组");
    allDecks.addEventListener("click", () => {
      query.deck = "";
      apply();
    });
    deckRow.appendChild(allDecks);
    deckChips.push({ value: "", button: allDecks });
    for (const deck of decks.slice(0, 12)) {
      const button = chipButton(deck.name);
      // A hover explanation, not a native title: the numbers are the reason to
      // tap, so they should arrive with the pointer rather than a second later.
      attachTip(button, () => deck.name + " · " + deck.cards + " 张 · " + deck.due + " 张到期");
      button.addEventListener("click", () => {
        query.deck = toggleChoice(query.deck, deck.name);
        apply();
      });
      deckRow.appendChild(button);
      deckChips.push({ value: deck.name, button });
    }
    toolbarHost.appendChild(deckRow);

    const sortRow = filterRow("排序");
    const sortChips: { value: string; button: HTMLButtonElement }[] = [];
    for (const option of SORTS) {
      const button = chipButton(option.label);
      button.addEventListener("click", () => {
        query.sort = toggleChoice(query.sort, option.value);
        apply();
      });
      sortRow.appendChild(button);
      sortChips.push({ value: option.value, button });
    }
    toolbarHost.appendChild(sortRow);

    if (lists.length) {
      const listRow = filterRow("卡列表");
      const select = el("select", "input input-select cards-list-select");
      select.setAttribute("aria-label", "按卡列表筛选");
      const allOption = el("option", "", "全部卡列表");
      allOption.value = "";
      select.appendChild(allOption);
      for (const list of lists) {
        const option = el("option", "", list.name + " · " + list.count + " 张");
        option.value = list.id;
        select.appendChild(option);
      }
      select.value = query.list;
      select.addEventListener("change", () => {
        query.list = select.value;
        apply();
      });
      listRow.appendChild(select);
      toolbarHost.appendChild(listRow);
    }

    for (const chip of deckChips) chip.button.classList.toggle("is-active", chip.value === query.deck);
    for (const chip of sortChips) chip.button.classList.toggle("is-active", chip.value === query.sort);
  }

  function filterRow(label: string): HTMLElement {
    const row = el("div", "cards-filter-row");
    row.appendChild(el("span", "cards-filter-label", label));
    return row;
  }

  function chipButton(label: string): HTMLButtonElement {
    const button = el("button", "chip chip-button", label);
    button.type = "button";
    return button;
  }

  /** What is currently narrowing the library, removable one by one. */
  function renderSummary(): void {
    summaryHost.replaceChildren();
    const filters: { key: Exclude<keyof CardsQueryState, "offset">; label: string }[] = [];
    if (query.q) filters.push({ key: "q", label: "搜索「" + query.q + "」" });
    if (query.list) filters.push({ key: "list", label: "列表 · " + (lists.find((list) => list.id === query.list)?.name ?? "已删除") });
    if (query.deck) filters.push({ key: "deck", label: query.deck });
    if (query.state) filters.push({ key: "state", label: STATE_OPTIONS.find((option) => option.value === query.state)?.label ?? query.state });
    if (query.sort) filters.push({ key: "sort", label: SORTS.find((option) => option.value === query.sort)?.label ?? query.sort });
    if (!filters.length) return;

    const bar = el("div", "cards-filter-summary");
    for (const filter of filters) {
      const chip = el("button", "chip chip-removable");
      chip.type = "button";
      chip.setAttribute("aria-label", "清除筛选：" + filter.label);
      chip.appendChild(el("span", "", filter.label));
      chip.appendChild(el("span", "chip-x", "×"));
      chip.addEventListener("click", () => {
        Object.assign(query, clearFilter(query, filter.key));
        apply();
      });
      bar.appendChild(chip);
    }
    if (filters.length > 1) {
      const clear = el("button", "cards-clear-all", "全部清除");
      clear.type = "button";
      clear.addEventListener("click", () => {
        Object.assign(query, EMPTY_CARDS_QUERY);
        apply();
      });
      bar.appendChild(clear);
    }
    summaryHost.appendChild(bar);
  }

  function previewOf(id: string): Promise<Awaited<ReturnType<typeof api.card>>> {
    const cached = previewCache.get(id);
    if (cached) return Promise.resolve(cached);
    return api.card(id).then((card) => {
      previewCache.set(id, card);
      return card;
    });
  }

  function renderList(): void {
    headerText();
    if (error && !items.length) {
      const card = el("div", "card notice notice-warn");
      card.appendChild(el("p", "notice-text", error));
      if (offlineError) {
        card.appendChild(el("p", "notice-text muted", "卡片库要连上电脑。想离线看卡，去「离线下载」生成一个离线单文件。"));
        const goOffline = el("button", "btn btn-quiet", "去做离线单文件");
        goOffline.type = "button";
        goOffline.addEventListener("click", () => go("downloads"));
        card.appendChild(goOffline);
      }
      listHost.replaceChildren(card);
      return;
    }
    if (!items.length) {
      const filters = activeFilterCount(query);
      const action = el("button", "btn btn-quiet", "清除筛选");
      action.type = "button";
      action.addEventListener("click", () => {
        Object.assign(query, EMPTY_CARDS_QUERY);
        apply();
      });
      listHost.replaceChildren(emptyState(
        "cards",
        "没有匹配的卡片",
        filters ? "换个关键词，或者清掉几个筛选再看看。" : "这个库里还没有卡片。",
        filters ? action : undefined,
      ));
      return;
    }
    listHost.replaceChildren();
    for (const item of items) {
      const row = el("button", "card-row" + (item.suspended ? " is-suspended" : ""));
      row.type = "button";
      row.dataset.cardId = item.id;

      const head = el("div", "card-row-head");
      head.appendChild(el("span", "card-row-preview", item.preview || item.id));
      head.appendChild(el("span", "card-row-kind", KIND_LABEL[item.kind] ?? item.kind));
      head.appendChild(el("span", "card-row-go", "查看"));
      row.appendChild(head);

      const meta = el("div", "card-row-meta");
      meta.appendChild(el("span", "card-row-deck", item.deck));
      meta.appendChild(el("span", "", item.state === "new" ? "新卡" : STATE_LABEL[item.state] ?? item.state));
      if (item.reps) meta.appendChild(el("span", "", "复习 " + item.reps));
      if (item.lapses) meta.appendChild(el("span", "is-bad", "错 " + item.lapses));
      if (item.suspended) meta.appendChild(el("span", "is-bad", "已暂停"));
      else if (item.due) meta.appendChild(el("span", "", dayLabel(item.due.slice(0, 10), dashboard?.day ?? "")));
      row.appendChild(meta);

      if (item.tags.length) {
        const tags = el("div", "card-row-tags");
        for (const tag of item.tags.slice(0, 4)) tags.appendChild(el("span", "chip", "#" + tag));
        row.appendChild(tags);
      }

      attachPreview(row, () => {
        return previewOf(item.id).then((card) => ({
          title: card.preview || item.preview,
          eyebrow: card.deck + " · " + (KIND_LABEL[card.kind] ?? card.kind),
          tags: card.tags,
          hint: card.lists.length ? "在卡列表：" + card.lists.map((list) => list.name).join("、") : "点开看答案与解析",
        }));
      });

      row.addEventListener("click", () => go("card", { id: item.id }));
      listHost.appendChild(row);
    }
  }

  function renderFoot(): void {
    footHost.replaceChildren();
    if (query.list) {
      const list = lists.find((item) => item.id === query.list);
      if (list) {
        const bar = el("div", "cards-list-bar");
        bar.appendChild(el("span", "cards-list-name", "正在看「" + list.name + "」· " + list.count + " 张"));
        const review = el("button", "btn btn-primary", "复习这个列表");
        review.type = "button";
        review.addEventListener("click", () => go("review", { list: list.id }));
        bar.appendChild(review);
        const open = el("button", "btn btn-quiet", "打开列表");
        open.type = "button";
        open.addEventListener("click", () => go("list", { id: list.id }));
        bar.appendChild(open);
        footHost.appendChild(bar);
      }
    }
    footHost.appendChild(el("p", "muted small", "已显示 " + items.length + " / " + total + " 张"));
    if (items.length < total) {
      const button = el("button", "btn btn-quiet btn-wide", "加载更多");
      button.type = "button";
      button.addEventListener("click", () => {
        query.offset = items.length;
        void load(false);
      });
      footHost.appendChild(button);
    }
    const download = el("button", "btn btn-ghost btn-wide");
    download.type = "button";
    download.appendChild(el("span", "", "下载这批卡片到本机"));
    download.addEventListener("click", () => {
      go("downloads", {
        scope: "filter",
        q: query.q,
        deck: query.deck,
        state: query.state,
        sort: query.sort,
        list: query.list,
      });
    });
    footHost.appendChild(download);
  }

  if (error && !dashboard) {
    renderList();
    renderFoot();
    return host;
  }

  renderToolbar();
  renderSummary();
  void load(true);
  return host;
}

const KIND_LABEL: Record<string, string> = {
  choice: "选择",
  blank: "填空",
  recall: "自评",
  truefalse: "判断",
  short: "简答",
  essay: "论述",
  custom: "自定义",
};

const STATE_LABEL: Record<string, string> = {
  new: "新卡",
  learning: "学习中",
  review: "复习",
  relearning: "重学",
  suspended: "暂停",
};
