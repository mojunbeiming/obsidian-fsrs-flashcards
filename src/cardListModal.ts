/** Modals for card lists and the today queue. Obsidian-bound by design. */
import { App, Modal, Setting, setIcon } from "obsidian";
import type SfcFlashcards from "./main";
import { addToToday, applyQueueEdits, normalizeEdits, removeFromToday, resetToday, setTodayOrder } from "./queueEdits";
import { dayOfInstant } from "../sdk/src/clock";
import { confirmAction } from "../sdk/src/uiDialogs";
import { KIND_LABEL } from "./studio";
import type { Card, CardList, QueueEdits } from "../sdk/src/types";
import { cardStatus, deckOptions, filterCards, STATUS_KEYS, STATUS_LABEL, tagOptions, type CardStatusKey } from "./cardQuery";
import { makeSortable } from "./sortable";

function cardTitle(card: Card): string {
  return card.preview || card.content?.promptInline || card.id;
}

/** Pick cards by deck, tag and status, with a search and a bulk select. */
export class CardPickerModal extends Modal {
  private chosen = new Set<string>();
  private deck = "";
  private tag = "";
  private status: CardStatusKey | "all" = "all";
  private query = "";
  private readonly day = dayOfInstant(Date.now());
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private confirmEl: HTMLButtonElement | null = null;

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
    contentEl.addClass("sfc-card-picker");
    contentEl.createEl("h4", { text: this.options.title });

    const pool = this.plugin.store.allCards;
    const filters = contentEl.createDiv({ cls: "sfc-picker-filters" });
    const deckSelect = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "按牌组筛选" } });
    deckSelect.createEl("option", { text: "全部牌组", value: "" });
    for (const deck of deckOptions(pool)) deckSelect.createEl("option", { text: deck, value: deck });
    deckSelect.onchange = () => {
      this.deck = deckSelect.value;
      this.renderList();
    };

    const tagSelect = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "按标签筛选" } });
    tagSelect.createEl("option", { text: "全部标签", value: "" });
    for (const tag of tagOptions(pool)) tagSelect.createEl("option", { text: "#" + tag, value: tag });
    tagSelect.onchange = () => {
      this.tag = tagSelect.value;
      this.renderList();
    };

    const statusSelect = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "按状态筛选" } });
    statusSelect.createEl("option", { text: "全部状态", value: "all" });
    for (const key of STATUS_KEYS) statusSelect.createEl("option", { text: STATUS_LABEL[key], value: key });
    statusSelect.onchange = () => {
      this.status = statusSelect.value as CardStatusKey | "all";
      this.renderList();
    };

    const search = contentEl.createEl("input", {
      cls: "sfc-input",
      attr: { type: "text", placeholder: "搜索题目、答案、牌组、标签或 id" },
    });
    search.oninput = () => {
      this.query = search.value;
      this.renderList();
    };

    const bulk = contentEl.createDiv({ cls: "sfc-actions sfc-picker-bulk" });
    const selectAll = bulk.createEl("button", { cls: "sfc-btn sfc-small", text: "全选当前筛选" });
    selectAll.onclick = () => {
      for (const card of this.filtered().slice(0, 5000)) this.chosen.add(card.id);
      this.renderList();
    };
    const clear = bulk.createEl("button", { cls: "sfc-btn sfc-small", text: "清空选择" });
    clear.onclick = () => {
      this.chosen.clear();
      this.renderList();
    };
    this.countEl = bulk.createSpan({ cls: "sfc-muted sfc-small sfc-picker-count" });

    this.listEl = contentEl.createDiv({ cls: "sfc-list sfc-picker-list" });

    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    this.confirmEl = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "加入" });
    this.confirmEl.onclick = () => {
      this.options.onPick([...this.chosen]);
      this.close();
    };
    const cancel = actions.createEl("button", { cls: "sfc-btn", text: "取消" });
    cancel.onclick = () => this.close();
    this.renderList();
  }

  private filtered(): Card[] {
    return filterCards(
      this.plugin.store.allCards,
      {
        deck: this.deck || undefined,
        tag: this.tag || undefined,
        status: this.status,
        query: this.query,
        exclude: this.options.exclude,
      },
      this.day,
    );
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    const matches = this.filtered();
    list.empty();
    const shown = matches.slice(0, 300);
    for (const card of shown) {
      const status = cardStatus(card, this.day);
      const row = list.createDiv({ cls: "sfc-row sfc-row-clickable" });
      const check = row.createEl("input", { attr: { type: "checkbox" } });
      check.checked = this.chosen.has(card.id);
      check.onclick = (event) => event.stopPropagation();
      check.onchange = () => {
        if (check.checked) this.chosen.add(card.id);
        else this.chosen.delete(card.id);
        this.updateCount(matches.length);
      };
      const main = row.createDiv({ cls: "sfc-row-main" });
      const titleLine = main.createDiv({ cls: "sfc-row-line" });
      titleLine.createSpan({ cls: "sfc-chip", text: KIND_LABEL[card.questionKind ?? card.content?.kind ?? "recall"] });
      titleLine.createSpan({ cls: "sfc-row-title", text: card.preview || card.content?.promptInline || card.id });
      const meta = main.createDiv({ cls: "sfc-muted sfc-small sfc-row-meta" });
      meta.createSpan({ text: card.deck });
      for (const tag of (card.tags ?? []).slice(0, 3)) meta.createSpan({ cls: "sfc-tag", text: "#" + tag });
      meta.createSpan({ cls: "sfc-status-pill is-" + status.tone, text: status.label });
      meta.createSpan({ text: status.due });
      row.onclick = () => {
        if (this.chosen.has(card.id)) this.chosen.delete(card.id);
        else this.chosen.add(card.id);
        check.checked = this.chosen.has(card.id);
        this.updateCount(matches.length);
      };
    }
    if (!matches.length) list.createDiv({ cls: "sfc-muted", text: "没有匹配的卡片。换一个牌组、标签或状态试试。" });
    else if (matches.length > shown.length) {
      list.createDiv({ cls: "sfc-muted sfc-small", text: "还有 " + (matches.length - shown.length) + " 张未显示；可以先用筛选缩小范围。" });
    }
    this.updateCount(matches.length);
  }

  private updateCount(matches: number): void {
    if (this.countEl) this.countEl.setText("已选 " + this.chosen.size + " 张 · 筛选结果 " + matches + " 张");
    if (this.confirmEl) {
      this.confirmEl.setText(this.chosen.size ? "加入 " + this.chosen.size + " 张" : "加入");
      this.confirmEl.disabled = this.chosen.size === 0;
    }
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
      const row = body.createDiv({ cls: "sfc-row", attr: { "data-sort-id": id, "data-row-index": String(index) } });
      const handle = row.createEl("button", { cls: "sfc-drag-handle", attr: { type: "button", "aria-label": "拖动排序" } });
      setIcon(handle, "grip-vertical");
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-row-title", text: card ? cardTitle(card) : id + "（已失效）" });
      if (card) {
        const day = dayOfInstant(Date.now());
        const status = cardStatus(card, day);
        const meta = main.createDiv({ cls: "sfc-muted sfc-small sfc-row-meta" });
        meta.createSpan({ text: card.deck });
        meta.createSpan({ cls: "sfc-status-pill is-" + status.tone, text: status.label });
        meta.createSpan({ text: status.due });
      }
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
    makeSortable(body, {
      rowSelector: ".sfc-row[data-sort-id]",
      handleSelector: ".sfc-drag-handle",
      onReorder: (id, to) => {
        const current = this.plugin.store.cardLists.find((entry) => entry.id === list.id);
        if (!current) return;
        const from = current.cardIds.indexOf(id);
        if (from < 0) return;
        const day = dayOfInstant(Date.now());
        if (current.order !== "manual") this.plugin.store.updateCardList(list.id, { order: "manual" }, day);
        this.plugin.store.moveCardInList(list.id, from, to, day);
        this.plugin.store.flush();
        this.render();
        this.onChange();
      },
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
      text: "拖动左侧把手排序，或用上移/下移微调；移除只影响今天。",
    });
    const list = contentEl.createDiv({ cls: "sfc-list sfc-picker-list" });
    ids.forEach((id, index) => {
      const card = this.plugin.store.card(id);
      if (!card) return;
      const row = list.createDiv({ cls: "sfc-row", attr: { "data-sort-id": id, "data-row-index": String(index) } });
      const handle = row.createEl("button", { cls: "sfc-drag-handle", attr: { type: "button", "aria-label": "拖动排序" } });
      setIcon(handle, "grip-vertical");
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
    makeSortable(list, {
      rowSelector: ".sfc-row[data-sort-id]",
      handleSelector: ".sfc-drag-handle",
      onReorder: (id, to) => {
        const next = [...ids];
        const from = next.indexOf(id);
        if (from < 0) return;
        const [moved] = next.splice(from, 1);
        if (moved === undefined) return;
        next.splice(Math.max(0, Math.min(next.length, to)), 0, moved);
        this.save(setTodayOrder(edits, next));
      },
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