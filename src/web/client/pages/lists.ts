/**
 * Card lists: the vault's own named selections, which are the unit a person
 * actually studies ("数学 30 张卡首轮" is a list, not a deck filter).
 *
 * Two screens in one file because they share the row shape and the empty
 * states; the index is cheap, the detail fetches its cards.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebCardListItem, WebListSummary } from "../../protocol";
import { go, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { attachPreview } from "../ui/preview";
import { emptyState, pageHeader, section } from "../ui/page";
import { moduleTabs } from "../ui/tabs";
import { makeSortable } from "../ui/sortable";
import { viewSwitch } from "../ui/viewSwitch";
import { readView, saveView, viewClass, type ViewMode } from "../lib/viewMode";
import { num } from "../ui/format";

const ORDER_LABEL: Record<string, string> = {
  manual: "手工顺序",
  due: "按到期",
  random: "随机顺序",
};

export async function listsPage(context: { params: URLSearchParams; rerender: () => void }): Promise<HTMLElement> {
  const host = el("div", "page page-lists");
  host.appendChild(skeleton(3));
  let lists: WebListSummary[] = [];
  let error: string | null = null;
  try {
    const data = await api.lists();
    lists = data.lists;
  } catch (caught) {
    error = caught instanceof OfflineError ? "连不上电脑，卡列表需要在线查看。" : message(caught);
  }

  host.replaceChildren();
  host.appendChild(moduleTabs([
    { route: "cards", label: "卡片库", iconName: "cards" },
    { route: "lists", label: "卡列表", iconName: "book", badge: lists.length ? String(lists.length) : "" },
  ], "lists"));
  const head = pageHeader({
    title: "卡列表",
    subtitle: "Obsidian 里建的卡列表，和电脑上是同一份。",
    meta: lists.length ? lists.length + " 个" : undefined,
  });
  let view: ViewMode = readView("lists");
  head.appendChild(viewSwitch(view, setView));
  host.appendChild(head);

  if (error) {
    const card = el("div", "card notice notice-warn");
    card.appendChild(el("p", "notice-text", error));
    host.appendChild(card);
    return host;
  }
  // Creating here rather than only on the desktop: a list is a selection you
  // make while looking at cards, and the phone is often where you notice one.
  const create = section("新建卡列表");
  const createRow = el("div", "list-create");
  const nameInput = el("input", "input") as HTMLInputElement;
  nameInput.type = "text";
  nameInput.placeholder = "例如：资料分析 30 张首轮";
  const createButton = el("button", "btn btn-primary btn-sm", "创建");
  createButton.type = "button";
  const createNow = (): void => {
    const name = nameInput.value.trim();
    if (!name) {
      toast("先给它起个名字", "warn");
      nameInput.focus();
      return;
    }
    createButton.disabled = true;
    void api.createList({ name }).then(
      (created) => {
        toast("已创建「" + created.name + "」", "ok");
        go("list", { id: created.id });
      },
      (caught) => {
        createButton.disabled = false;
        toast(message(caught), "warn");
      },
    );
  };
  createButton.addEventListener("click", createNow);
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") createNow();
  });
  createRow.appendChild(nameInput);
  createRow.appendChild(createButton);
  create.appendChild(createRow);
  host.appendChild(create);

  if (!lists.length) {
    host.appendChild(emptyState("book", "还没有卡列表", "上面起个名字就能建一个，之后往里加卡。"));
    return host;
  }

  // 108 lists do not fit on a phone; a name filter is cheaper than a scroll
  // and leaves the drag order alone.
  const search = el("input", "input list-search");
  search.type = "search";
  search.placeholder = "搜卡列表名字…";
  search.setAttribute("aria-label", "搜索卡列表");
  host.appendChild(search);

  const block = section(
    "全部卡列表",
    el("span", "section-count", ""),
  );
  const countNode = block.querySelector(".section-count") as HTMLElement | null;
  const list = el("div", "list-rows " + viewClass(view));
  const paintCount = (shown?: number): void => {
    const needle = search.value.trim();
    if (countNode) {
      countNode.textContent = needle && shown !== undefined
        ? shown + " / " + lists.length + " 个"
        : lists.length + " 个" + (view === "list" ? " · 按住可拖动排序" : " · 切回列表可拖动排序");
    }
  };
  paintCount();
  for (const item of lists) {
    const row = el("div", "list-row is-sortable");
    row.dataset.name = item.name.toLowerCase();
    row.setAttribute("data-sortable", "1");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    const grip = el("span", "drag-handle");
    grip.appendChild(icon("grip", 16));
    row.appendChild(grip);
    const main = el("div", "list-row-main");
    const title = el("div", "list-row-title");
    title.appendChild(el("span", "list-name", item.name));
    if (item.pinned) title.appendChild(el("span", "chip tone-accent", "置顶"));
    main.appendChild(title);
    const meta = el("div", "list-row-meta");
    meta.appendChild(el("span", "", num(item.count) + " 张"));
    meta.appendChild(el("span", "", ORDER_LABEL[item.order] ?? item.order));
    meta.appendChild(el("span", "", item.scope === "all" ? "整个卡池" : "到期卡"));
    main.appendChild(meta);
    row.appendChild(main);
    const chevron = el("span", "row-chevron");
    chevron.appendChild(icon("chevron", 16));
    row.appendChild(chevron);
    row.addEventListener("click", () => go("list", { id: item.id }));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        go("list", { id: item.id });
      }
    });
    list.appendChild(row);
  }
  search.addEventListener("input", () => {
    const needle = search.value.trim().toLowerCase();
    let shown = 0;
    for (const row of Array.from(list.querySelectorAll<HTMLElement>(".list-row"))) {
      const hit = !needle || (row.dataset.name ?? "").includes(needle);
      row.hidden = !hit;
      if (hit) shown += 1;
    }
    paintCount(shown);
    list.classList.toggle("is-filtered", !!needle);
  });
  block.appendChild(list);
  host.appendChild(block);

  // The order is the stored array order, so a drop is one request that rewrites
  // the array; the rows are already in their new order, and a failure reloads.
  //
  // Dragging exists only in the row layout: in a wall of cards the drop target is
  // a grid cell and a long press there fights the scroll, so the switch tears the
  // handlers down and says so in the count line.
  let teardown: (() => void) | null = null;
  const syncSortable = (): void => {
    if (view === "list" && !teardown) {
      teardown = makeSortable(list, {
        items: () => Array.from(list.querySelectorAll<HTMLElement>(".list-row")),
        onMove: (from, to) => {
          const order = lists.map((entry) => entry.id);
          const [moved] = order.splice(from, 1);
          if (!moved) return;
          order.splice(to, 0, moved);
          lists = order.map((id) => lists.find((entry) => entry.id === id)).filter((entry): entry is WebListSummary => !!entry);
          void api.reorderLists(order).catch(() => {
            toast("排序没有保存，正在重新载入。", "warn");
            context.rerender();
          });
        },
      });
    } else if (view !== "list" && teardown) {
      teardown();
      teardown = null;
    }
  };
  syncSortable();

  function setView(mode: ViewMode): void {
    if (mode === view) return;
    view = mode;
    saveView("lists", mode);
    list.classList.remove("is-view-list", "is-view-grid", "is-view-compact");
    list.classList.add(viewClass(mode));
    paintCount(Array.from(list.querySelectorAll<HTMLElement>(".list-row")).filter((row) => !row.hidden).length);
    syncSortable();
  }

  return host;
}

export async function listDetailPage(context: { params: URLSearchParams; rerender: () => void }): Promise<HTMLElement> {
  const id = context.params.get("id") ?? "";
  const host = el("div", "page page-list-detail");
  host.appendChild(skeleton(4));
  if (!id) {
    host.replaceChildren(emptyState("book", "没有指定卡列表", "回到列表页选一个。"));
    return host;
  }

  try {
    const detail = await api.list(id);
    host.replaceChildren();
    const head = pageHeader({
      eyebrow: "卡列表",
      title: detail.name,
      subtitle: (ORDER_LABEL[detail.order] ?? detail.order) + " · " + num(detail.count) + " 张"
        + (detail.practice ? " · 练习模式（不写 FSRS）" : ""),
    });
    let view: ViewMode = readView("list");
    head.appendChild(viewSwitch(view, setView));
    const back = el("button", "btn btn-quiet btn-sm icon-btn");
    back.type = "button";
    back.setAttribute("aria-label", "返回");
    back.appendChild(icon("back", 18));
    back.addEventListener("click", () => go("lists"));
    head.appendChild(back);
    host.appendChild(head);

    const actions = el("div", "list-actions");
    const review = el("button", "btn btn-primary btn-wide");
    review.type = "button";
    review.appendChild(icon("cards", 18));
    review.appendChild(el("span", "", "复习这个列表"));
    review.addEventListener("click", () => go("review", { list: id }));
    actions.appendChild(review);
    const inLibrary = el("button", "btn btn-quiet btn-wide");
    inLibrary.type = "button";
    inLibrary.appendChild(el("span", "", "在卡片库里看这个列表"));
    inLibrary.addEventListener("click", () => go("cards", { list: id }));
    actions.appendChild(inLibrary);
    const download = el("button", "btn btn-ghost btn-wide");
    download.type = "button";
    download.appendChild(icon("download", 18));
    download.appendChild(el("span", "", "下载整个列表"));
    download.addEventListener("click", () => go("downloads", { scope: "list", id }));
    actions.appendChild(download);
    host.appendChild(actions);

    // -- managing this list -------------------------------------------------
    // Everything the vault's own list panel can do, so a list made on the phone
    // is not a second-class one: name, pin, practice, order, scope, copy,
    // prune, delete, add and remove cards.
    const manage = section("管理这个列表");
    const nameRow = el("div", "list-create");
    const nameField = el("input", "input") as HTMLInputElement;
    nameField.type = "text";
    nameField.value = detail.name;
    const saveName = el("button", "btn btn-quiet btn-sm", "保存名字");
    saveName.type = "button";
    saveName.addEventListener("click", () => {
      const name = nameField.value.trim();
      if (!name) {
        toast("名字不能为空", "warn");
        return;
      }
      saveName.disabled = true;
      void api.updateList(id, { name }).then(
        () => {
          toast("名字已保存", "ok");
          context.rerender();
        },
        (caught) => {
          saveName.disabled = false;
          toast(message(caught), "warn");
        },
      );
    });
    nameRow.appendChild(nameField);
    nameRow.appendChild(saveName);
    manage.appendChild(nameRow);

    const orderRow = el("div", "list-create");
    const orderSelect = el("select", "input input-select") as HTMLSelectElement;
    for (const [value, label] of Object.entries(ORDER_LABEL)) {
      const option = el("option", "", label) as HTMLOptionElement;
      option.value = value;
      orderSelect.appendChild(option);
    }
    orderSelect.value = detail.order;
    orderSelect.addEventListener("change", () => {
      void api.updateList(id, { order: orderSelect.value as "manual" | "due" | "random" }).then(
        () => {
          toast("顺序已保存", "ok");
          context.rerender();
        },
        (caught) => toast(message(caught), "warn"),
      );
    });
    orderRow.appendChild(orderSelect);
    const scopeSelect = el("select", "input input-select") as HTMLSelectElement;
    for (const [value, label] of [["all", "整个卡池"], ["due", "只要到期的"]] as const) {
      const option = el("option", "", label) as HTMLOptionElement;
      option.value = value;
      scopeSelect.appendChild(option);
    }
    scopeSelect.value = detail.scope;
    scopeSelect.addEventListener("change", () => {
      void api.updateList(id, { scope: scopeSelect.value as "all" | "due" }).then(
        () => {
          toast("范围已保存", "ok");
          context.rerender();
        },
        (caught) => toast(message(caught), "warn"),
      );
    });
    orderRow.appendChild(scopeSelect);
    manage.appendChild(orderRow);

    const manageActions = el("div", "list-actions");
    const pin = el("button", "btn btn-quiet btn-sm", detail.pinned ? "取消置顶" : "置顶");
    pin.type = "button";
    pin.addEventListener("click", () => {
      void api.updateList(id, { pinned: !detail.pinned }).then(() => context.rerender(), (caught) => toast(message(caught), "warn"));
    });
    manageActions.appendChild(pin);

    const practice = el("button", "btn btn-quiet btn-sm", detail.practice ? "关闭练习模式" : "开练习模式");
    practice.type = "button";
    practice.addEventListener("click", () => {
      void api.updateList(id, { practice: !detail.practice }).then(() => context.rerender(), (caught) => toast(message(caught), "warn"));
    });
    manageActions.appendChild(practice);

    const copy = el("button", "btn btn-quiet btn-sm", "复制一份");
    copy.type = "button";
    copy.addEventListener("click", () => {
      copy.disabled = true;
      void api.duplicateList(id).then(
        (created) => {
          toast("已复制成「" + created.name + "」", "ok");
          go("list", { id: created.id });
        },
        (caught) => {
          copy.disabled = false;
          toast(message(caught), "warn");
        },
      );
    });
    manageActions.appendChild(copy);

    const prune = el("button", "btn btn-quiet btn-sm", "清理无效卡");
    prune.type = "button";
    prune.addEventListener("click", () => {
      prune.disabled = true;
      void api.pruneList(id).then(
        (result) => {
          prune.disabled = false;
          toast(result.removed ? "清掉了 " + result.removed + " 张已经不在的卡" : "没有无效卡", "ok");
          if (result.removed) context.rerender();
        },
        (caught) => {
          prune.disabled = false;
          toast(message(caught), "warn");
        },
      );
    });
    manageActions.appendChild(prune);

    const removeList = el("button", "btn btn-quiet btn-sm tone-danger", "删除列表");
    removeList.type = "button";
    removeList.addEventListener("click", () => {
      if (!window.confirm("删除「" + detail.name + "」？卡片本身不会删，只是这个挑选集合没了。")) return;
      void api.deleteList(id).then(
        () => {
          toast("已删除", "info");
          go("lists");
        },
        (caught) => toast(message(caught), "warn"),
      );
    });
    manageActions.appendChild(removeList);
    manage.appendChild(manageActions);

    // Adding cards: search the library, add one at a time. A multi-select would
    // be a desktop custom; here the search result is the picker.
    const addRow = el("div", "list-create");
    const addInput = el("input", "input") as HTMLInputElement;
    addInput.type = "search";
    addInput.placeholder = "搜题面或标签，把卡加进来";
    const addButton = el("button", "btn btn-quiet btn-sm", "搜索");
    addButton.type = "button";
    const addResults = el("div", "card-list");
    const search = (): void => {
      const q = addInput.value.trim();
      if (!q) return;
      addResults.replaceChildren(el("p", "muted small", "搜索中…"));
      void api.cards({ q, limit: 10 }).then(
        (page) => {
          addResults.replaceChildren();
          if (!page.cards.length) {
            addResults.appendChild(el("p", "muted small", "没搜到卡片。"));
            return;
          }
          const present = new Set(detail.cards.map((card) => card.id));
          for (const card of page.cards) {
            const row = el("div", "card-row");
            const head = el("div", "card-row-head");
            head.appendChild(el("span", "card-row-preview", card.preview || card.id));
            row.appendChild(head);
            const button = el("button", "btn btn-quiet btn-sm", present.has(card.id) ? "已在列表里" : "加进来");
            button.type = "button";
            button.disabled = present.has(card.id);
            button.addEventListener("click", () => {
              button.disabled = true;
              void api.addListCards(id, [card.id]).then(
                () => {
                  toast("已加入", "ok");
                  context.rerender();
                },
                (caught) => {
                  button.disabled = false;
                  toast(message(caught), "warn");
                },
              );
            });
            row.appendChild(button);
            addResults.appendChild(row);
          }
        },
        (caught) => addResults.replaceChildren(el("p", "muted small", message(caught))),
      );
    };
    addButton.addEventListener("click", search);
    addInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") search();
    });
    addRow.appendChild(addInput);
    addRow.appendChild(addButton);
    manage.appendChild(addRow);
    manage.appendChild(addResults);
    host.appendChild(manage);

    if (!detail.cards.length) {
      host.appendChild(emptyState("book", "这个列表还是空的", "在电脑上给它加几张卡。"));
      return host;
    }

    let cards = detail.cards;
    const orderText = el("span", "section-count", "");
    const paintOrder = (): void => {
      orderText.textContent = cards.length + " 张" + (view === "list" ? " · 按住可拖动排序" : " · 切回列表可拖动排序");
    };
    paintOrder();
    const block = section("列表里的卡", orderText);
    // "is-sortable-list" keeps the wide-screen two-column grid off this list:
    // a drag that lands between two columns has no obvious target row.
    const list = el("div", "card-list is-sortable-list " + viewClass(view));
    for (const card of cards) {
      list.appendChild(cardRow(card, true, () => {
        if (!window.confirm("把这张卡从这个列表里拿掉？卡片本身不会删。")) return;
        void api.removeListCards(id, [card.id]).then(
          () => {
            toast("已从列表里拿掉", "info");
            context.rerender();
          },
          (caught) => toast(message(caught), "warn"),
        );
      }));
    }
    block.appendChild(list);
    host.appendChild(block);

    // A drop moves one card by id, not by index: the phone's index can be stale
    // by the time the finger lands, the card's own id cannot.
    //
    // Like the index, dragging lives only in the row layout; a wall of cards has
    // no obvious drop line, so the switch turns the handlers off.
    let teardown: (() => void) | null = null;
    const syncSortable = (): void => {
      if (view === "list" && !teardown) {
        teardown = makeSortable(list, {
          items: () => Array.from(list.querySelectorAll<HTMLElement>(".card-row")),
          onMove: (from, to) => {
            const card = cards[from];
            if (!card) return;
            cards = [...cards.slice(0, from), ...cards.slice(from + 1)];
            cards.splice(to, 0, card);
            void api.moveListCard(id, card.id, to).then(
              () => toast("已保存新顺序。", "ok"),
              () => {
                toast("顺序没有保存，正在重新载入。", "warn");
                context.rerender();
              },
            );
          },
        });
      } else if (view !== "list" && teardown) {
        teardown();
        teardown = null;
      }
    };
    syncSortable();

    function setView(mode: ViewMode): void {
      if (mode === view) return;
      view = mode;
      saveView("list", mode);
      list.classList.remove("is-view-list", "is-view-grid", "is-view-compact");
      list.classList.add(viewClass(mode));
      paintOrder();
      syncSortable();
    }

    return host;
  } catch (caught) {
    host.replaceChildren();
    host.appendChild(pageHeader({ title: "卡列表" }));
    const card = el("div", "card notice notice-warn");
    card.appendChild(el("p", "notice-text", caught instanceof OfflineError ? "连不上电脑。" : message(caught)));
    host.appendChild(card);
    return host;
  }
}

function cardRow(card: WebCardListItem, sortable = false, onRemove?: () => void): HTMLElement {
  const row = el(sortable ? "div" : "button", "card-row" + (sortable ? " is-sortable" : ""));
  if (sortable) {
    row.setAttribute("data-sortable", "1");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    const grip = el("span", "drag-handle");
    grip.appendChild(icon("grip", 16));
    row.appendChild(grip);
  } else {
    (row as HTMLButtonElement).type = "button";
  }
  const head = el("div", "card-row-head");
  head.appendChild(el("span", "card-row-preview", card.preview || card.id));
  row.appendChild(head);
  const meta = el("div", "card-row-meta");
  meta.appendChild(el("span", "card-row-deck", card.deck));
  meta.appendChild(el("span", "", card.state === "new" ? "新卡" : card.state));
  row.appendChild(meta);
  if (onRemove) {
    const remove = el("button", "btn btn-quiet btn-sm icon-btn");
    remove.type = "button";
    remove.setAttribute("aria-label", "从列表里拿掉");
    remove.appendChild(icon("trash", 16));
    remove.addEventListener("click", (event) => {
      // The row itself opens the card; the trash must not.
      event.stopPropagation();
      onRemove();
    });
    row.appendChild(remove);
  }
  attachPreview(row, () =>
    api.card(card.id).then((full) => ({
      title: full.preview || card.preview,
      eyebrow: full.deck,
      tags: full.tags,
    })),
  );
  row.addEventListener("click", () => go("card", { id: card.id }));
  return row;
}

function message(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message;
  return "加载失败。";
}

export { toast };