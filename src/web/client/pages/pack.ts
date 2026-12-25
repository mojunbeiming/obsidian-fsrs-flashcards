/**
 * One offline pack, opened: what is inside it, and the ability to edit it.
 *
 * The pack list used to be a black box — a name, a size, a delete button. That
 * is not management, it is bookkeeping: the questions people actually ask are
 * "which cards are in here", "drop this one", "add that one", "rename it". They
 * are all local edits to this device's IndexedDB; nothing here touches the
 * vault, which is why they work with the computer switched off.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebCardListItem, WebPackCard } from "../../protocol";
import { go, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { emptyState, pageHeader, section } from "../ui/page";
import { viewSwitch } from "../ui/viewSwitch";
import { readView, saveView, viewClass, type ViewMode } from "../lib/viewMode";
import { ago } from "../ui/format";
import { addPackCards, findPackCard, listPacks, loadPack, removePackCards, updatePackLabel, type StoredPack } from "../offline/db";

const KIND_LABEL: Record<string, string> = {
  choice: "选择",
  blank: "填空",
  recall: "自评",
  truefalse: "判断",
  short: "简答",
  essay: "论述",
  custom: "自定义",
};

export async function packPage(context: { params: URLSearchParams; rerender: () => void }): Promise<HTMLElement> {
  const packId = context.params.get("pack") ?? "";
  const host = el("div", "page page-pack");
  host.appendChild(skeleton(3));

  if (!packId) {
    host.replaceChildren(emptyState("download", "没有指定离线包", "回到下载中心选一个。"));
    return host;
  }
  let stored = await loadPack(packId);
  if (!stored) {
    host.replaceChildren(emptyState("download", "这个离线包不在了", "可能已经在别的页面删掉了。"));
    return host;
  }

  host.replaceChildren();
  let filter = "";
  let view: ViewMode = readView("pack");

  // The header carries the pack's size and age, and pageHeader drops an empty
  // subtitle entirely -- so the first value is computed here, not painted in.
  const subtitleOf = (pack: StoredPack): string =>
    pack.pack.cards.length + " 张 · " + ago(pack.savedAt) + " · 约 "
    + Math.max(1, Math.round(pack.pack.estimatedBytes / 1024 / 1024)) + " MB";
  const head = pageHeader({
    eyebrow: "离线包",
    title: stored.label || stored.pack.scopeLabel || "全部卡片",
    subtitle: subtitleOf(stored),
  });
  head.appendChild(viewSwitch(view, setView));
  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => go("downloads"));
  head.appendChild(back);
  host.appendChild(head);

  const subtitle = head.querySelector(".page-sub");
  function paintSubtitle(): void {
    if (subtitle) subtitle.textContent = subtitleOf(stored as StoredPack);
  }

  // Rename: the label is the only field a person can reasonably change without
  // re-cutting the pack, and it is what makes three packs distinguishable.
  const renameRow = el("div", "pack-rename");
  const nameInput = el("input", "input");
  nameInput.type = "text";
  nameInput.placeholder = "给这个包起个名字";
  nameInput.value = stored.label ?? "";
  nameInput.setAttribute("aria-label", "离线包名字");
  const saveName = el("button", "btn btn-quiet btn-sm", "保存名字");
  saveName.type = "button";
  saveName.addEventListener("click", () => {
    void updatePackLabel(packId, nameInput.value).then((next) => {
      if (!next) {
        toast("改名没有成功", "warn");
        return;
      }
      stored = next;
      if (head.querySelector(".page-title")) head.querySelector(".page-title")!.textContent = nameInput.value.trim() || next.label || "离线包";
      toast("名字已保存", "ok");
    });
  });
  renameRow.appendChild(nameInput);
  renameRow.appendChild(saveName);
  host.appendChild(renameRow);

  const search = el("input", "input");
  search.type = "search";
  search.placeholder = "在这个包里搜题面、牌组、标签";
  search.setAttribute("aria-label", "搜索包内卡片");
  search.addEventListener("input", () => {
    filter = search.value.trim().toLowerCase();
    renderCards();
  });
  host.appendChild(search);

  const cardsHost = el("div", "");
  host.appendChild(cardsHost);
  const addHost = el("div", "");
  host.appendChild(addHost);

  /** The card's question as plain text: the pack carries rendered HTML only. */
  function plain(card: WebPackCard): string {
    return (card.promptHtml || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || card.id;
  }

  function matches(card: WebPackCard): boolean {
    if (!filter) return true;
    return [card.id, card.deck, plain(card), (card.tags ?? []).join(" ")].join(" ").toLowerCase().includes(filter);
  }

  function renderCards(): void {
    const pack = stored as StoredPack;
    const cards = (pack.pack.cards ?? []).filter(matches);
    cardsHost.replaceChildren();
    const block = section("包里的卡", el("span", "section-count", cards.length + " / " + pack.pack.cards.length));
    if (!cards.length) {
      block.appendChild(emptyState("cards", filter ? "没有匹配的卡" : "这个包是空的", filter ? "换个关键词试试。" : "在下面加一张卡。"));
      cardsHost.appendChild(block);
      return;
    }
    const list = el("div", "card-list " + viewClass(view));
    for (const card of cards) {
      const row = el("div", "pack-card-row");
      const open = el("button", "pack-card-open");
      open.type = "button";
      const head = el("div", "card-row-head");
      head.appendChild(el("span", "card-row-preview", plain(card)));
      head.appendChild(el("span", "card-row-kind", KIND_LABEL[card.kind] ?? card.kind));
      open.appendChild(head);
      const meta = el("div", "card-row-meta");
      meta.appendChild(el("span", "card-row-deck", card.deck));
      if (card.tags?.length) meta.appendChild(el("span", "", "#" + card.tags.slice(0, 3).join(" #")));
      open.appendChild(meta);
      open.addEventListener("click", () => go("card", { id: card.id }));
      row.appendChild(open);

      const drop = el("button", "btn btn-quiet btn-sm icon-btn");
      drop.type = "button";
      drop.setAttribute("aria-label", "从这个离线包删掉");
      drop.appendChild(icon("trash", 16));
      drop.addEventListener("click", () => {
        void removePackCards(packId, [card.id]).then((next) => {
          if (!next) {
            toast("删除没有成功", "warn");
            return;
          }
          stored = next;
          paintSubtitle();
          renderCards();
          toast("已从这个包删掉 1 张", "info");
        });
      });
      row.appendChild(drop);
      list.appendChild(row);
    }
    block.appendChild(list);
    cardsHost.appendChild(block);
  }

  // Adding a card: search the vault while it is reachable, then cut a one-card
  // pack for it. The server already knows how to render a card for the phone,
  // so a single-card pack is the same code path as a whole-vault download.
  const adder = section("加一张卡");
  const searchVault = el("div", "pack-add-row");
  const query = el("input", "input");
  query.type = "search";
  query.placeholder = "搜题面、牌组、标签，或直接填卡号";
  query.setAttribute("aria-label", "搜索要加入的卡片");
  const searchButton = el("button", "btn btn-quiet btn-sm", "搜索");
  searchButton.type = "button";
  const results = el("div", "pack-add-results");
  searchVault.appendChild(query);
  searchVault.appendChild(searchButton);
  adder.appendChild(searchVault);
  adder.appendChild(results);
  addHost.appendChild(adder);

  async function runSearch(): Promise<void> {
    const text = query.value.trim();
    if (!text) {
      results.replaceChildren(el("p", "muted small", "输入关键词再搜。"));
      return;
    }
    results.replaceChildren(el("p", "muted small", "搜索中…"));
    try {
      const page = await api.cards({ q: text, limit: 20 });
      if (!page.cards.length) {
        results.replaceChildren(el("p", "muted small", "没有匹配的卡片。"));
        return;
      }
      results.replaceChildren();
      const already = new Set((stored as StoredPack).pack.cards.map((card) => card.id));
      for (const item of page.cards) renderCandidate(item, already.has(item.id));
    } catch (caught) {
      const message = caught instanceof OfflineError
        ? "加卡需要连上电脑：卡片要先从 vault 渲染出来。"
        : caught instanceof ApiError ? caught.message : "搜索失败。";
      results.replaceChildren(el("p", "muted small", message));
    }
  }

  function renderCandidate(item: WebCardListItem, present: boolean): void {
    const row = el("div", "pack-add-row");
    const text = el("div", "pack-text");
    text.appendChild(el("p", "pack-title", item.preview || item.id));
    text.appendChild(el("p", "pack-sub", item.deck + " · " + (KIND_LABEL[item.kind] ?? item.kind)));
    row.appendChild(text);
    const add = el("button", "btn btn-quiet btn-sm", present ? "已在包里" : "加进去");
    add.type = "button";
    add.disabled = present;
    add.addEventListener("click", () => {
      add.disabled = true;
      add.textContent = "加入中…";
      void (async () => {
        try {
          const single = await api.pack({ scope: "card", deck: "", cardId: item.id });
          const card = single.cards[0];
          if (!card) throw new Error("服务器没有返回这张卡");
          const next = await addPackCards(packId, [card]);
          if (!next) throw new Error("写入离线包失败");
          stored = next;
          paintSubtitle();
          renderCards();
          add.textContent = "已在包里";
          toast("已加入 1 张卡", "ok");
        } catch (caught) {
          add.disabled = false;
          add.textContent = "加进去";
          toast(caught instanceof Error ? caught.message : "加入失败", "warn");
        }
      })();
    });
    row.appendChild(add);
    results.appendChild(row);
  }

  searchButton.addEventListener("click", () => void runSearch());
  query.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void runSearch();
  });

  /** The wall/rows choice only changes how the same rows are laid out. */
  function setView(mode: ViewMode): void {
    if (mode === view) return;
    view = mode;
    saveView("pack", mode);
    renderCards();
  }

  paintSubtitle();
  renderCards();
  void listPacks(); // touch the store so a second tab's edits are not stale on next open
  return host;
}

export { findPackCard };
