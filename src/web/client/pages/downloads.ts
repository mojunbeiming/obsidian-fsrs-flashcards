/**
 * The download centre: choose what a phone carries into the tunnel.
 *
 * The old mine page offered three numbers (60/120/200) and no idea what was in
 * them. Here the choice is a scope -- everything, one deck, one list, one card,
 * or whatever filter the library has on -- and what has already been downloaded
 * is listed and removable. One pack per download, keyed by packId, so a newer
 * download never silently replaces an older one.
 *
 * Size is checked before the pack is *stored*, not before it is fetched: the
 * server builds the JSON in one response, so the estimate arrives with it. The
 * confirmation exists to keep a 200 MB download out of a phone's storage, and
 * the asset prefetch is capped for the same reason.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebListSummary, WebPack } from "../../protocol";
import type { WebPackRequest, WebPackScope } from "../../pack";
import { go, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { emptyState, pageHeader, section } from "../ui/page";
import { ago } from "../ui/format";
import { deletePack, getMeta, listPacks, savePack, setMeta, type StoredPack } from "../offline/db";
import { logEvent } from "../lib/log";
import { MAX_OFFLINE_CARDS } from "../../offline";

const BIG_PACK_BYTES = 40 * 1024 * 1024;
const MAX_ASSET_WARM = 80;

const SCOPES: { value: WebPackScope; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "deck", label: "按牌组" },
  { value: "list", label: "按列表" },
  { value: "card", label: "单张" },
  { value: "filter", label: "当前筛选" },
];

export async function downloadsPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const host = el("div", "page page-downloads");
  host.appendChild(skeleton(3));

  let lists: WebListSummary[] = [];
  let packs: StoredPack[] = [];
  let dashboardDecks: { name: string; cards: number }[] = [];
  try {
    const [listData, stored, dashboard] = await Promise.all([api.lists(), listPacks(), api.dashboard()]);
    lists = listData.lists;
    packs = stored;
    dashboardDecks = (dashboard.progress.length ? dashboard.progress : dashboard.decks).map((deck) => ({
      name: deck.name,
      cards: deck.cards,
    }));
  } catch (caught) {
    if (!(caught instanceof OfflineError)) logEvent("warn", "downloads", "下载中心加载失败");
  }

  const scope = (context.params.get("scope") as WebPackScope) ?? "all";
  const deck = context.params.get("deck") ?? "";
  const listId = context.params.get("id") ?? "";
  const cardId = context.params.get("card") ?? "";
  const q = context.params.get("q") ?? "";
  const state = context.params.get("state") ?? "";
  const sort = context.params.get("sort") ?? "";

  let chosenScope: WebPackScope = SCOPES.some((item) => item.value === scope) ? scope : "all";
  let chosenDeck = deck;
  let chosenList = listId || lists[0]?.id || "";
  let chosenCard = cardId;
  let busy = false;

  host.replaceChildren();
  const head = pageHeader({
    title: "离线下载",
    subtitle: "选一批卡存到这台设备，没网也能刷。",
  });
  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => go("mine"));
  head.appendChild(back);
  host.appendChild(head);

  const chooser = section("下载什么");
  // Five scopes do not fit a 390px segmented control, so this is the same
  // scrolling chip row the library uses for its filters.
  const scopeRow = el("div", "cards-filter-row");
  const scopeButtons: { button: HTMLButtonElement; value: WebPackScope }[] = [];
  for (const item of SCOPES) {
    const button = el("button", "chip chip-button" + (item.value === chosenScope ? " is-active" : ""), item.label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(item.value === chosenScope));
    button.addEventListener("click", () => {
      if (chosenScope === item.value) return;
      chosenScope = item.value;
      for (const other of scopeButtons) {
        const on = other.value === item.value;
        other.button.classList.toggle("is-active", on);
        other.button.setAttribute("aria-pressed", String(on));
      }
      renderPickers();
    });
    scopeButtons.push({ button, value: item.value });
    scopeRow.appendChild(button);
  }
  chooser.appendChild(scopeRow);

  const pickerHost = el("div", "download-pickers");
  chooser.appendChild(pickerHost);

  const summary = el("p", "muted small", "");
  chooser.appendChild(summary);

  const start = el("button", "btn btn-primary btn-wide");
  start.type = "button";
  start.appendChild(icon("download", 18));
  start.appendChild(el("span", "", "下载到本机"));
  chooser.appendChild(start);

  // A second carrier next to the pack: one self-contained HTML file. The pack
  // lives in IndexedDB and needs the app shell loaded first, which is exactly
  // what a plane or a basement does not give you; the single file needs nothing
  // but a browser.
  const offlineCard = el("div", "card offline-file");
  const offlineHead = el("div", "offline-file-head");
  offlineHead.appendChild(el("p", "offline-file-title", "离线单文件"));
  offlineHead.appendChild(el("span", "offline-file-badge", "完全离线"));
  offlineCard.appendChild(offlineHead);
  offlineCard.appendChild(el(
    "p",
    "muted small",
    "整页、卡片和图片打成一个 HTML（最多 " + MAX_OFFLINE_CARDS + " 张、约 24 MB）。关掉电脑、手机开飞行模式也能打开。",
  ));
  const steps = el("ol", "offline-file-steps");
  for (const line of [
    "点下面的按钮，浏览器会下载一个 sfc-offline-*.html。",
    "在文件管理里找到它，用浏览器打开，加书签或放到主屏幕。",
    "电脑上的卡变了，回到这里重新生成一次，覆盖旧文件。",
  ]) {
    steps.appendChild(el("li", "", line));
  }
  offlineCard.appendChild(steps);
  const single = el("a", "btn btn-primary btn-wide");
  single.appendChild(icon("download", 18));
  single.appendChild(el("span", "", "生成并下载"));
  single.href = "/offline.html";
  const lastLine = el("p", "offline-file-last", "");
  const paintLast = async (): Promise<void> => {
    const last = await getMeta<number>("offline:last");
    lastLine.textContent = typeof last === "number" && last > 0 ? "上次生成：" + ago(last) : "还没有生成过。";
  };
  void paintLast();
  single.addEventListener("click", (event) => {
    // Record the generation before the browser starts the download: the file
    // itself cannot tell us afterwards, and "上次生成" is the only cue that the
    // copy on the phone is older than the vault.
    event.preventDefault();
    const href = single.href;
    void setMeta("offline:last", Date.now()).then(() => {
      void paintLast();
      location.href = href;
    }, () => {
      location.href = href;
    });
  });
  offlineCard.appendChild(single);
  offlineCard.appendChild(lastLine);
  chooser.appendChild(offlineCard);
  host.appendChild(chooser);

  const savedHost = el("div", "");
  host.appendChild(savedHost);

  function currentRequest(): WebPackRequest | null {
    if (chosenScope === "deck" && !chosenDeck) return null;
    if (chosenScope === "list" && !chosenList) return null;
    if (chosenScope === "card" && !chosenCard) return null;
    return {
      scope: chosenScope,
      // The deck selector's value, not the URL's: choosing 按牌组 and a deck
      // used to send an empty deck and quietly download everything instead.
      deck: chosenScope === "deck" ? chosenDeck : chosenScope === "filter" ? deck : "",
      listId: chosenScope === "list" ? chosenList : undefined,
      cardId: chosenScope === "card" ? chosenCard : undefined,
      q: chosenScope === "filter" ? q : undefined,
      state: chosenScope === "filter" ? state : undefined,
      sort: chosenScope === "filter" ? sort : undefined,
    };
  }

  function renderPickers(): void {
    pickerHost.replaceChildren();
    if (chosenScope === "deck") {
      const select = el("select", "input input-select");
      for (const item of dashboardDecks) {
        const option = el("option", "", item.name + "（" + item.cards + " 张）");
        option.value = item.name;
        if (!chosenDeck && item.name) chosenDeck = item.name;
        select.appendChild(option);
      }
      select.value = chosenDeck;
      select.addEventListener("change", () => {
        chosenDeck = select.value;
        updateSummary();
      });
      pickerHost.appendChild(select);
    } else if (chosenScope === "list") {
      if (!lists.length) {
        pickerHost.appendChild(el("p", "muted small", "还没有卡列表，先回卡片页面看看。"));
      } else {
        const select = el("select", "input input-select");
        for (const item of lists) {
          const option = el("option", "", item.name + "（" + item.count + " 张）");
          option.value = item.id;
          select.appendChild(option);
        }
        if (!chosenList) chosenList = lists[0]?.id ?? "";
        select.value = chosenList;
        select.addEventListener("change", () => {
          chosenList = select.value;
          updateSummary();
        });
        pickerHost.appendChild(select);
      }
    } else if (chosenScope === "card") {
      const input = el("input", "input");
      input.type = "text";
      input.placeholder = "卡片 id，例如 fr-001";
      input.value = chosenCard;
      input.addEventListener("input", () => {
        chosenCard = input.value.trim();
      });
      pickerHost.appendChild(input);
    } else if (chosenScope === "filter") {
      const text = el("p", "muted small", q || state || deck ? "筛选：" + [q && "搜索 " + q, deck, state].filter(Boolean).join(" · ") : "没有筛选条件，等同于全部卡片。");
      pickerHost.appendChild(text);
    }
    updateSummary();
  }

  function offlineHref(request: WebPackRequest): string {
    // The single file is the whole offline story, so it carries everything the
    // offline budget allows instead of the smaller pack default. Without this
    // the link promised "全部" and shipped 120 cards.
    const search = new URLSearchParams({ scope: request.scope, deck: request.deck, limit: String(MAX_OFFLINE_CARDS) });
    if (request.listId) search.set("id", request.listId);
    if (request.cardId) search.set("card", request.cardId);
    for (const key of ["q", "state", "kind", "tag", "sort"] as const) {
      const value = request[key];
      if (value) search.set(key, value);
    }
    return "/offline.html?" + search.toString();
  }

  function updateSummary(): void {
    const request = currentRequest();
    if (!request) {
      summary.textContent = "先选一个牌组、列表或卡片。";
      start.disabled = true;
      return;
    }
    start.disabled = false;
    // The file has no cookie and no script fetches, so it is built from the
    // same request the binary pack uses.
    single.href = offlineHref(request);
    const label = chosenScope === "all" ? "全部卡片" : chosenScope === "deck" ? chosenDeck : chosenScope === "list" ? (lists.find((item) => item.id === chosenList)?.name ?? "列表") : chosenScope === "card" ? chosenCard : "当前筛选";
    summary.textContent = "将下载：" + label + "。手机上最多存 5000 张，图片按需缓存。";
  }

  start.addEventListener("click", () => {
    const request = currentRequest();
    if (!request || busy) return;
    void download(request);
  });

  async function download(request: WebPackRequest): Promise<void> {
    busy = true;
    start.disabled = true;
    if (start.lastElementChild) start.lastElementChild.textContent = "下载中…";
    try {
      const pack = await api.pack(request);
      if (!pack.cards.length) {
        toast("这批里没有卡片", "warn");
        return;
      }
      if (pack.estimatedBytes > BIG_PACK_BYTES) {
        const ok = window.confirm(
          "这批约 " + Math.round(pack.estimatedBytes / 1024 / 1024) + " MB，手机存储可能吃紧。仍然下载？",
        );
        if (!ok) return;
      }
      const saved = await savePack({
        packId: pack.packId,
        deck: request.deck,
        savedAt: Date.now(),
        serverVersion: pack.serverVersion,
        pack,
        scope: request.scope,
        label: pack.scopeLabel,
        totalMatched: pack.totalMatched,
      });
      if (!saved) {
        toast("这台设备不能存离线包（浏览器隐私模式？）", "warn");
        return;
      }
      packs = await listPacks();
      renderSaved();
      toast("已保存 " + pack.cards.length + " 张卡、" + pack.tasks.groups.overdue.length + " 项待办", "ok");
      void warmAssets(pack);
    } catch (caught) {
      if (caught instanceof OfflineError) {
        toast("连不上电脑", "warn");
      } else if (caught instanceof ApiError) {
        toast(caught.message, "warn");
      } else if (caught instanceof DOMException && caught.name === "QuotaExceededError") {
        toast("存储空间不够了，先删掉一个旧的离线包", "warn");
      } else {
        toast("下载失败，稍后再试", "warn");
      }
      logEvent("warn", "downloads", "离线包下载失败", {
        error: caught instanceof Error ? caught.message : String(caught),
      });
    } finally {
      busy = false;
      start.disabled = false;
      if (start.lastElementChild) start.lastElementChild.textContent = "下载到本机";
    }
  }

  async function warmAssets(pack: WebPack): Promise<void> {
    for (const path of pack.assets.slice(0, MAX_ASSET_WARM)) {
      try {
        await fetch("/api/asset?path=" + encodeURIComponent(path), { cache: "force-cache" });
      } catch {
        return;
      }
    }
  }

  function renderSaved(): void {
    savedHost.replaceChildren();
    const block = section("已下载", el("span", "section-count", String(packs.length)));
    if (!packs.length) {
      block.appendChild(emptyState("download", "还没有离线包", "上面选一批卡下载，之后没网也能复习。"));
      savedHost.appendChild(block);
      return;
    }
    const list = el("div", "pack-rows");
    for (const item of packs) {
      const row = el("div", "pack-row");
      const text = el("div", "pack-text");
      text.appendChild(el("p", "pack-title", item.label || item.pack.scopeLabel || item.deck || "全部卡片"));
      const cards = item.pack.cards.length;
      const when = ago(item.savedAt);
      text.appendChild(el("p", "pack-sub", cards + " 张 · " + when + " · 约 " + Math.max(1, Math.round(item.pack.estimatedBytes / 1024 / 1024)) + " MB"));
      row.appendChild(text);
      const open = el("button", "btn btn-quiet btn-sm", "打开");
      open.type = "button";
      open.setAttribute("aria-label", "打开这个离线包");
      open.addEventListener("click", () => go("pack", { pack: item.packId }));
      row.appendChild(open);
      const remove = el("button", "btn btn-quiet btn-sm");
      remove.type = "button";
      remove.appendChild(icon("trash", 16));
      remove.setAttribute("aria-label", "删除这个离线包");
      remove.addEventListener("click", () => {
        void (async () => {
          if (!window.confirm("删除「" + (item.label || item.packId) + "」？已做的答案不受影响。")) return;
          await deletePack(item.packId);
          packs = await listPacks();
          renderSaved();
          toast("已删除", "info");
        })();
      });
      row.appendChild(remove);
      list.appendChild(row);
    }
    block.appendChild(list);
    savedHost.appendChild(block);
  }

  renderPickers();
  renderSaved();
  return host;
}