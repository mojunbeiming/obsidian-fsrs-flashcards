/** Modals for card lists and the today queue. Obsidian-bound by design. */
import { App, Modal, Setting } from "obsidian";
import type SfcFlashcards from "./main";
import { addToToday, applyQueueEdits, normalizeEdits, removeFromToday, resetToday, setTodayOrder } from "./queueEdits";
import { dayOfInstant } from "../sdk/src/clock";
import { confirmAction } from "../sdk/src/uiDialogs";
import { KIND_LABEL } from "./studio";
import type { Card, CardList, QueueEdits } from "../sdk/src/types";

/** Native row drag for modal lists; reorders by index and leaves focus alone. */
function enableRowDrag(container: HTMLElement, onReorder: (from: number, to: number) => void): void {
  let from: number | null = null;
  const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-row-index]"));
  for (const row of rows) {
    row.draggable = true;
    row.ondragstart = (event) => {
      from = Number(row.dataset.rowIndex);
      row.addClass("sfc-row-dragging");
      event.dataTransfer?.setData("text/plain", "row");
    };
    row.ondragend = () => {
      row.removeClass("sfc-row-dragging");
      from = null;
    };
    row.ondragover = (event) => {
      event.preventDefault();
      row.addClass("sfc-row-drop");
    };
    row.ondragleave = () => row.removeClass("sfc-row-drop");
    row.ondrop = (event) => {
      event.preventDefault();
      row.removeClass("sfc-row-drop");
      const to = Number(row.dataset.rowIndex);
      if (from !== null && Number.isInteger(to) && to !== from) onReorder(from, to);
      from = null;
    };
  }
}
function cardTitle(card: Card): string {
  return card.preview || card.content?.promptInline || card.id;
}

/** Pick zero or more cards, with a quick filter. */
export class CardPickerModal extends Modal {
  private chosen = new Set<string>();
  constructor(
    app: App,
    private plugin: SfcFlashcards,
    private options: { title: string; exclude?: Set<string>; onPick: (ids: string[]) => void },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: this.options.title });
    const search = contentEl.createEl("input", { cls: "sfc-input", attr: { type: "text", placeholder: "搜索卡片" } });
    const list = contentEl.createDiv({ cls: "sfc-list sfc-picker-list" });
    const render = (): void => {
      const query = search.value.trim().toLowerCase();
      list.empty();
      const cards = this.plugin.store.allCards
        .filter((card) => !this.options.exclude?.has(card.id))
        .filter((card) => !query || cardTitle(card).toLowerCase().includes(query) || card.id.includes(query))
        .slice(0, 200);
      for (const card of cards) {
        const row = list.createDiv({ cls: "sfc-row" });
        const main = row.createDiv({ cls: "sfc-row-main" });
        const check = main.createEl("input", { attr: { type: "checkbox" } });
        check.checked = this.chosen.has(card.id);
        check.onchange = () => {
          if (check.checked) this.chosen.add(card.id);
          else this.chosen.delete(card.id);
        };
        main.createSpan({ cls: "sfc-chip", text: KIND_LABEL[card.questionKind ?? card.content?.kind ?? "recall"] });
        main.createSpan({ cls: "sfc-row-title", text: cardTitle(card) });
      }
      if (!cards.length) list.createDiv({ cls: "sfc-muted", text: "没有匹配的卡片。" });
    };
    search.oninput = render;
    render();
    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const confirm = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "加入" });
    confirm.onclick = () => {
      this.options.onPick([...this.chosen]);
      this.close();
    };
    const cancel = actions.createEl("button", { cls: "sfc-btn", text: "取消" });
    cancel.onclick = () => this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Choose one existing list, or signal "make a new one". */
export class ListChooserModal extends Modal {
  constructor(
    app: App,
    private lists: CardList[],
    private onChoose: (listId: string | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: "加入卡列表" });
    for (const list of this.lists) {
      const button = contentEl.createEl("button", {
        cls: "sfc-btn sfc-link-choice",
        text: `${list.name}（${list.cardIds.length} 张）`,
        attr: { type: "button" },
      });
      button.onclick = () => {
        this.close();
        this.onChoose(list.id);
      };
    }
    const create = contentEl.createEl("button", { cls: "sfc-btn sfc-primary", text: "新建卡列表", attr: { type: "button" } });
    create.onclick = () => {
      this.close();
      this.onChoose(null);
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Edit one self-made list: name, order, scope, practice and its cards. */
export class CardListEditorModal extends Modal {
  constructor(
    app: App,
    private plugin: SfcFlashcards,
    private listId: string,
    private onChange: () => void,
  ) {
    super(app);
  }

  private get list(): CardList | null {
    return this.plugin.store.cardLists.find((entry) => entry.id === this.listId) ?? null;
  }

  onOpen(): void {
    this.render();
  }

  private render(): void {
    const list = this.list;
    const { contentEl } = this;
    contentEl.empty();
    if (!list) {
      contentEl.createDiv({ cls: "sfc-muted", text: "这个卡列表已经不存在了。" });
      return;
    }
    contentEl.createEl("h4", { text: list.name });

    new Setting(contentEl).setName("名称").addText((text) =>
      text.setValue(list.name).onChange((value) => this.update({ name: value })),
    );
    new Setting(contentEl)
      .setName("顺序")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("manual", "手动")
          .addOption("due", "按到期")
          .addOption("random", "随机")
          .setValue(list.order)
          .onChange((value) => this.update({ order: value as CardList["order"] })),
      );
    new Setting(contentEl)
      .setName("范围")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("all", "全部卡片")
          .addOption("due", "只取到期")
          .setValue(list.scope)
          .onChange((value) => this.update({ scope: value as CardList["scope"] })),
      );
    new Setting(contentEl).setName("练习模式").setDesc("作答写入历史，但不改变复习间隔。").addToggle((toggle) =>
      toggle.setValue(list.practice).onChange((value) => this.update({ practice: value })),
    );

    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "添加卡片" });
    add.onclick = () => {
      new CardPickerModal(this.app, this.plugin, {
        title: `添加到「${list.name}」`,
        exclude: new Set(list.cardIds),
        onPick: (ids) => {
          this.plugin.store.addCardsToCardList(list.id, ids, dayOfInstant(Date.now()));
          this.plugin.store.flush();
          this.render();
          this.onChange();
        },
      }).open();
    };
    const removeAll = actions.createEl("button", { cls: "sfc-btn", text: "移出全部" });
    removeAll.onclick = () => {
      this.plugin.store.removeCardsFromCardList(list.id, list.cardIds, dayOfInstant(Date.now()));
      this.plugin.store.flush();
      this.render();
      this.onChange();
    };
    const remove = actions.createEl("button", { cls: "sfc-btn sfc-warn", text: "删除卡列表" });
    remove.onclick = () => {
      void (async () => {
        const confirmed = await confirmAction(this.app, {
          title: `删除卡列表「${list.name}」？`,
          message: "卡片本身和复习进度都不会被删除。",
          cta: "删除",
          warning: true,
        });
        if (!confirmed) return;
        this.plugin.store.deleteCardList(list.id);
        this.plugin.store.flush();
        this.close();
        this.onChange();
      })();
    };

    const body = contentEl.createDiv({ cls: "sfc-list sfc-picker-list" });
    list.cardIds.forEach((id, index) => {
      const card = this.plugin.store.card(id);
      const row = body.createDiv({ cls: "sfc-row", attr: { "data-list-card-id": id, "data-row-index": String(index) } });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: card ? cardTitle(card) : `${id}（已失效）` });
      const rowActions = row.createDiv({ cls: "sfc-row-actions" });
      const up = rowActions.createEl("button", { cls: "sfc-btn sfc-small", text: "上移" });
      up.disabled = index === 0;
      up.onclick = () => {
        this.plugin.store.moveCardInList(list.id, index, index - 1, dayOfInstant(Date.now()));
        this.render();
        this.onChange();
      };
      const down = rowActions.createEl("button", { cls: "sfc-btn sfc-small", text: "下移" });
      down.disabled = index === list.cardIds.length - 1;
      down.onclick = () => {
        this.plugin.store.moveCardInList(list.id, index, index + 1, dayOfInstant(Date.now()));
        this.render();
        this.onChange();
      };
      const removeOne = rowActions.createEl("button", { cls: "sfc-btn sfc-small", text: "移出" });
      removeOne.onclick = () => {
        this.plugin.store.removeCardsFromCardList(list.id, [id], dayOfInstant(Date.now()));
        this.plugin.store.flush();
        this.render();
        this.onChange();
      };
    });
    if (!list.cardIds.length) body.createDiv({ cls: "sfc-muted", text: "还没有卡片。用「添加卡片」从卡片库选择。" });
    enableRowDrag(body, (from, to) => {
      this.plugin.store.moveCardInList(list.id, from, to, dayOfInstant(Date.now()));
      this.plugin.store.flush();
      this.render();
      this.onChange();
    });
  }

  private update(patch: Partial<Pick<CardList, "name" | "order" | "scope" | "practice">>): void {
    this.plugin.store.updateCardList(this.listId, patch, dayOfInstant(Date.now()));
    this.plugin.store.flush();
    this.onChange();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Edit today's queue: current order, remove and add. */
export class TodayListEditorModal extends Modal {
  constructor(
    app: App,
    private plugin: SfcFlashcards,
    private baseIds: string[],
    private onChange: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const day = dayOfInstant(Date.now());
    const edits = normalizeEdits(this.plugin.store.queueEdits, day);
    const ids = applyQueueEdits(this.baseIds, edits, this.plugin.store.allCards, day);
    contentEl.createEl("h4", { text: "编辑今日列表" });
    contentEl.createDiv({
      cls: "sfc-muted sfc-small",
      text: "拖动顺序尚未开放；这里可以移除、上移、下移和添加。移除只影响今天。",
    });
    const list = contentEl.createDiv({ cls: "sfc-list sfc-picker-list" });
    ids.forEach((id, index) => {
      const card = this.plugin.store.card(id);
      if (!card) return;
      const row = list.createDiv({ cls: "sfc-row", attr: { "data-row-index": String(index) } });
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: cardTitle(card) });
      const actions = row.createDiv({ cls: "sfc-row-actions" });
      const up = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "上移" });
      up.disabled = index === 0;
      up.onclick = () => {
        const next = [...ids];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        this.save(setTodayOrder(edits, next));
      };
      const down = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "下移" });
      down.disabled = index === ids.length - 1;
      down.onclick = () => {
        const next = [...ids];
        [next[index + 1], next[index]] = [next[index], next[index + 1]];
        this.save(setTodayOrder(edits, next));
      };
      const remove = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "移除" });
      remove.onclick = () => this.save(removeFromToday(edits, id));
    });
    enableRowDrag(list, (from, to) => {
      const next = [...ids];
      const [moved] = next.splice(from, 1);
      if (moved === undefined) return;
      next.splice(to, 0, moved);
      this.save(setTodayOrder(edits, next));
    });
    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const add = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "添加卡片" });
    add.onclick = () => {
      new CardPickerModal(this.app, this.plugin, {
        title: "添加到今日列表",
        onPick: (picked) => {
          let next = edits;
          for (const id of picked) next = addToToday(next, id);
          this.save(next);
        },
      }).open();
    };
    const reset = actions.createEl("button", { cls: "sfc-btn", text: "恢复自动顺序" });
    reset.onclick = () => this.save(resetToday(edits));
    const close = actions.createEl("button", { cls: "sfc-btn", text: "关闭" });
    close.onclick = () => this.close();
  }

  private save(edits: QueueEdits): void {
    this.plugin.store.setQueueEdits(edits);
    this.plugin.store.flush();
    this.render();
    this.onChange();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}