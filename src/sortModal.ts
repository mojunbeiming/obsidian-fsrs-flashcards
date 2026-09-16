/**
 * Choosing how the queue is ordered.
 *
 * The whole reason this is a modal rather than two dropdowns in the pane header
 * is the pair of buttons at the bottom. "Just for today" and "from now on" are
 * different requests, and a dropdown has nowhere to record which one the user
 * meant: changing a setting for an afternoon's experiment and finding it stuck
 * that way tomorrow is the kind of thing that makes people stop touching
 * settings at all.
 *
 * The same modal also offers the reshuffle, because that only means anything for
 * the random orders and putting it next to them is how it gets discovered.
 */

import { App, Modal } from "obsidian";
import {
  NEW_ORDERS,
  REVIEW_ORDERS,
  orderLabel,
  type NewOrder,
  type ReviewOrder,
} from "../sdk/src/sort";

export interface SortChoice {
  newOrder: NewOrder;
  reviewOrder: ReviewOrder;
}

export interface SortModalHost {
  /** Apply the choice. `persist` decides settings or session-only. */
  apply: (choice: SortChoice, persist: boolean) => void;
  /** Move the random salt, so a random order changes now. */
  reshuffle: () => void;
}

export class SortModal extends Modal {
  /** The pending choice, so both groups are decided before anything is applied. */
  private newOrder: NewOrder;
  private reviewOrder: ReviewOrder;

  constructor(
    app: App,
    current: SortChoice & { random: boolean },
    private host: SortModalHost,
  ) {
    super(app);
    this.newOrder = current.newOrder;
    this.reviewOrder = current.reviewOrder;
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: "排序" });
    contentEl.createDiv({
      cls: "sfc-muted sfc-small",
      text:
        "排序只决定同一批卡片里先出哪张，不会改变每天的数量，也不会把学习步骤排到后面——" +
        "学习步骤永远优先，它离遗忘只剩几分钟。",
    });

    this.renderGroup(
      "新卡顺序",
      NEW_ORDERS,
      this.newOrder,
      (order) => {
        this.newOrder = order as NewOrder;
      },
      "手动位置需要先在卡片库里安排过；没有位置的卡排在最后。",
    );
    this.renderGroup(
      "复习顺序",
      REVIEW_ORDERS,
      this.reviewOrder,
      (order) => {
        this.reviewOrder = order as ReviewOrder;
      },
      "复习卡的顺序由到期决定，所以没有「手动位置」这一项。",
    );

    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const today = actions.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "仅本次使用" });
    today.onclick = () => {
      this.close();
      this.host.apply({ newOrder: this.newOrder, reviewOrder: this.reviewOrder }, false);
    };

    const forever = actions.createEl("button", { cls: "sfc-btn", text: "设为默认" });
    forever.onclick = () => {
      this.close();
      this.host.apply({ newOrder: this.newOrder, reviewOrder: this.reviewOrder }, true);
    };

    const shuffled = this.newOrder === "random" || this.reviewOrder === "random";
    if (shuffled) {
      const row = contentEl.createDiv({ cls: "sfc-actions" });
      const again = row.createEl("button", { cls: "sfc-btn sfc-small", text: "换一个随机顺序" });
      again.onclick = () => {
        this.close();
        this.host.reshuffle();
      };
      row.createSpan({
        cls: "sfc-muted sfc-small",
        text: "随机顺序在同一天内稳定，刷新或重开不会变。",
      });
    }
  }

  /** One labelled group of radio-like choices. */
  private renderGroup(
    title: string,
    orders: readonly string[],
    current: string,
    pick: (order: string) => void,
    hint: string,
  ): void {
    const group = this.contentEl.createDiv({ cls: "sfc-sort-group" });
    group.createDiv({ cls: "sfc-field-label", text: title });
    for (const order of orders) {
      const row = group.createEl("label", { cls: "sfc-sort-option" });
      const radio = row.createEl("input", { attr: { type: "radio", name: title } });
      radio.checked = order === current;
      radio.onchange = () => {
        pick(order);
        // Redraw so the reshuffle button appears the moment a random order is
        // chosen, rather than only after the modal is reopened.
        this.render();
      };
      row.createSpan({ text: orderLabel(order as NewOrder | ReviewOrder) });
    }
    group.createDiv({ cls: "sfc-muted sfc-small", text: hint });
  }
}