/**
 * Arranging the order new cards will be studied in.
 *
 * This is Anki's "reposition", with the parts that matter kept and the parts that
 * do not left out. What is kept:
 *
 * * **A list in the order it will be studied**, one row per card, editable.
 * * **A step**, so the numbers can be spread out again. The gaps are the point:
 *   with a step of 10 a card can be slipped in at 15 later without renumbering
 *   everything, which is why renumbering to 1..n is fine for one tidy-up and
 *   useless as a working arrangement.
 * * **Up/down buttons next to drag**, because drag alone leaves a keyboard user
 *   unable to move anything.
 *
 * What is left out: review cards. Anki does the same -- repositioning is a
 * new-card operation -- and not arbitrarily. A review card's place in the queue
 * is decided by when it is due, so a manual order for one would be overwritten by
 * the scheduler on the next answer, and the user would have spent effort on an
 * arrangement that silently stopped applying.
 *
 * Nothing is written until Save, so trying an order costs nothing.
 */

import { App, Modal } from "obsidian";
import { normalizeDeckPath } from "./deckTree";
import type { Card } from "../sdk/src/types";

export interface ReorderHost {
  /** The deck being arranged; others are offered in a picker. */
  deck: string;
  decks: string[];
  allCards: Card[];
  onSave: (entries: { id: string; position: number }[]) => void;
}

export class ReorderModal extends Modal {
  /** The working order, as ids so a re-render cannot lose track of a row. */
  private order: string[];
  /**
   * The gap between numbers.
   *
   * Kept as state rather than only as an input value: every operation -- a move,
   * a typed index, a deck switch -- re-derives the numbers from the order and
   * this step, so the list never shows numbers that contradict the arrangement
   * beside them.
   */
  private step = 1;
  private dragging: string | null = null;

  constructor(app: App, private host: ReorderHost) {
    super(app);
    this.order = this.freshCards().map((card) => card.id);
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /** The new cards of the current deck, in their stored order. */
  private freshCards(): Card[] {
    const deck = normalizeDeckPath(this.host.deck);
    return this.host.allCards
      .filter((card) => card.state === "new" && normalizeDeckPath(card.deck) === deck)
      .sort((a, b) => {
        const left = typeof a.position === "number" ? a.position : Number.POSITIVE_INFINITY;
        const right = typeof b.position === "number" ? b.position : Number.POSITIVE_INFINITY;
        if (left !== right) return left - right;
        return a.id.localeCompare(b.id);
      });
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: `安排「${this.host.deck}」的学习顺序` });
    contentEl.createDiv({
      cls: "sfc-muted sfc-small",
      text:
        "号小的先学。只有新卡能手动排序——复习卡的顺序由到期日决定，" +
        "手动排了也会在下次作答后被调度器覆盖。保存后到复习页把「新卡顺序」设为「按手动位置」。",
    });

    if (this.host.decks.length > 1) {
      const picker = contentEl.createDiv({ cls: "sfc-actions" });
      picker.createSpan({ cls: "sfc-muted sfc-small", text: "牌组" });
      const select = picker.createEl("select", { cls: "dropdown" });
      for (const path of this.host.decks) {
        const option = select.createEl("option", { text: path, value: path });
        if (path === normalizeDeckPath(this.host.deck)) option.selected = true;
      }
      select.onchange = () => {
        this.host.deck = select.value;
        this.order = this.freshCards().map((card) => card.id);
        this.render();
      };
    }

    if (!this.order.length) {
      contentEl.createDiv({ cls: "sfc-muted", text: "这个牌组里没有新卡。" });
      return;
    }

    const byId = new Map(this.host.allCards.map((card) => [card.id, card]));
    const list = contentEl.createDiv({ cls: "sfc-reorder-list" });
    this.order.forEach((id, index) => {
      const card = byId.get(id);
      if (!card) return;
      const row = list.createDiv({ cls: "sfc-reorder-row" });
      row.draggable = true;
      row.ondragstart = (event) => {
        this.dragging = id;
        row.addClass("sfc-reorder-dragging");
        event.dataTransfer?.setData("text/plain", id);
      };
      row.ondragend = () => {
        this.dragging = null;
        row.removeClass("sfc-reorder-dragging");
      };
      row.ondragover = (event) => {
        if (!this.dragging || this.dragging === id) return;
        event.preventDefault();
        row.addClass("sfc-reorder-over");
      };
      row.ondragleave = () => row.removeClass("sfc-reorder-over");
      row.ondrop = (event) => {
        event.preventDefault();
        row.removeClass("sfc-reorder-over");
        if (this.dragging) this.moveTo(this.dragging, index);
      };

      const input = row.createEl("input", {
        cls: "sfc-reorder-index",
        attr: { type: "number", min: "1", step: String(this.step) },
      });
      input.value = String((index + 1) * this.step);
      input.onchange = () => {
        const target = Number.parseInt(input.value, 10);
        if (!Number.isFinite(target)) {
          this.render();
          return;
        }
        // Clamped rather than refused: typing 999 means "put it last", and a
        // dialog that rejects that is making the user count rows instead.
        this.moveTo(id, Math.round(target / this.step) - 1);
      };

      row.createSpan({ cls: "sfc-reorder-text", text: card.preview || card.id });

      const moves = row.createDiv({ cls: "sfc-reorder-move" });
      const up = moves.createEl("button", { cls: "sfc-btn sfc-small", text: "↑" });
      up.disabled = index === 0;
      up.onclick = () => this.moveTo(id, index - 1);
      const down = moves.createEl("button", { cls: "sfc-btn sfc-small", text: "↓" });
      down.disabled = index === this.order.length - 1;
      down.onclick = () => this.moveTo(id, index + 1);
    });

    const spread = contentEl.createDiv({ cls: "sfc-actions" });
    spread.createSpan({ cls: "sfc-muted sfc-small", text: "步长" });
    const stepInput = spread.createEl("input", {
      cls: "sfc-input sfc-reorder-step",
      attr: { type: "number", min: "1" },
    });
    stepInput.value = String(this.step);
    stepInput.onchange = () => {
      const parsed = Number.parseInt(stepInput.value, 10);
      this.step = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
      // Applied immediately and visibly: a step that only took effect on save
      // would leave the numbers on screen describing an arrangement that is not
      // the one being saved.
      this.render();
    };
    spread.createSpan({
      cls: "sfc-muted sfc-small",
      text: "留出间隔，以后可以在两张之间插入新卡而不用整体重排。",
    });

    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const save = actions.createEl("button", { cls: "sfc-btn sfc-primary mod-cta", text: "保存" });
    save.onclick = () => {
      const entries = this.order.map((id, index) => ({ id, position: (index + 1) * this.step }));
      this.close();
      this.host.onSave(entries);
    };
    const cancel = actions.createEl("button", { cls: "sfc-btn", text: "取消" });
    cancel.onclick = () => this.close();
  }

  /** Move one card to an index, keeping the rest in order. */
  private moveTo(id: string, index: number): void {
    const from = this.order.indexOf(id);
    if (from < 0) return;
    const target = Math.max(0, Math.min(this.order.length - 1, index));
    if (from === target) return;
    this.order.splice(from, 1);
    this.order.splice(target, 0, id);
    this.render();
  }
}