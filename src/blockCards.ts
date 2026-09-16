/**
 * What is attached to this passage?
 *
 * A marker links *a block* to *a set of cards*, and the count is the only thing
 * the note itself shows. This modal answers the question behind the badge --
 * "which cards are these, and what do they ask?" -- without leaving the note or
 * hunting through the library for a passage whose id the user cannot see.
 *
 * It has two modes, and they differ by one argument:
 *
 * * given a block id, it lists that passage's cards (`store.cardsForBlock`);
 * * given nothing, it lists the passages of the note that have cards at all,
 *   which is what "show me this note's cards" means from the command palette.
 *
 * Everything is read from the store, never from the note's text: the modal is
 * about cards, and a card whose passage was edited still has to be listed by the
 * id it is filed under.
 */

import { App, Menu, Modal, TFile } from "obsidian";
import type SfcFlashcards from "./main";
import { KIND_LABEL } from "./studio";
import { dayOfInstant } from "../sdk/src/clock";
import { menuFor } from "./contextMenus";
import type { Card } from "../sdk/src/types";
import { confirmAction } from "../sdk/src/uiDialogs";

export class BlockCardsModal extends Modal {
  constructor(
    app: App,
    private plugin: SfcFlashcards,
    private file: TFile,
    /** The passage to open on; null means "the whole note". */
    private blockId: string | null,
  ) {
    super(app);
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
    contentEl.addClass("sfc-block-cards");
    const blockId = this.blockId;

    if (blockId) {
      const cards = this.plugin.store.cardsForBlock(this.file.path, blockId);
      contentEl.createEl("h4", { text: `这一段关联了 ${cards.length} 张卡片` });
      contentEl.createDiv({ cls: "sfc-muted sfc-small", text: `${this.file.path} · ^${blockId}` });
      if (!cards.length) {
        contentEl.createDiv({
          cls: "sfc-muted",
          text: "这个标记下已经没有卡片了。它可能是在卡片库或别处被删掉的，标记本身可以留下。",
        });
        this.renderBackToNote(contentEl);
        return;
      }
      this.renderRows(contentEl, cards);
      this.renderBackToNote(contentEl);
      return;
    }

    // Note mode: every passage of this note that has cards. The list comes from
    // the note's own text rather than from the store's block index, so a marker
    // that was deleted from the note stops being listed here immediately --
    // which is the honest answer, because there is nothing left to click.
    this.renderNoteMode(contentEl);
  }

  private renderNoteMode(contentEl: HTMLElement): void {
    const title = contentEl.createEl("h4", { text: `${this.file.name} 的关联段落` });
    const list = contentEl.createDiv({ cls: "sfc-list" });
    list.createDiv({ cls: "sfc-muted", text: "正在读取笔记……" });
    void this.plugin.blocksWithCards(this.file).then((blocks) => {
      list.empty();
      title.setText(`${this.file.name} 关联了 ${blocks.length} 处段落`);
      if (!blocks.length) {
        list.createDiv({
          cls: "sfc-muted",
          text: "这篇笔记里还没有关联卡片的段落。在制卡页把卡片保存到选中的内容上，这里就会出现它。",
        });
        return;
      }
      for (const block of blocks) {
        const row = list.createDiv({ cls: "sfc-row" });
        const main = row.createDiv({ cls: "sfc-row-main" });
        main.createSpan({ cls: "sfc-chip", text: `^${block.blockId}` });
        main.createSpan({ cls: "sfc-muted sfc-small", text: `${block.cardIds.length} 张卡片` });
        const actions = row.createDiv({ cls: "sfc-row-actions" });
        const open = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "查看" });
        open.onclick = () => {
          this.blockId = block.blockId;
          this.render();
        };
      }
    });
  }

  /** One row per card: what it asks, what kind it is, and what can be done. */
  private renderRows(contentEl: HTMLElement, cards: Card[]): void {
    const list = contentEl.createDiv({ cls: "sfc-list" });
    for (const card of cards) {
      const row = list.createDiv({ cls: "sfc-row", attr: { "data-block-card-id": card.id } });
      row.oncontextmenu = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        // The action buttons keep the native menu; only the row itself opens
        // the plugin menu.
        if (!target || target.closest(".sfc-row-actions")) return;
        event.preventDefault();
        event.stopPropagation();
        this.openCardRowMenu(event, card);
      };
      const main = row.createDiv({ cls: "sfc-row-main" });
      main.createSpan({ cls: "sfc-chip", text: KIND_LABEL[card.questionKind ?? "recall"] });
      main.createSpan({ cls: "sfc-row-title", text: card.preview || "（没有题干预览）" });
      main.createSpan({ cls: `sfc-badge sfc-${card.state}`, text: card.state });
      if (card.linkState === "missing") {
        main.createSpan({ cls: "sfc-badge sfc-warn", text: "来源已失效" });
      }
      const actions = row.createDiv({ cls: "sfc-row-actions" });
      const more = actions.createEl("button", {
        cls: "sfc-btn sfc-small sfc-row-menu",
        text: "...",
        attr: { type: "button", "aria-label": "更多操作" },
      });
      more.onclick = (event) => {
        event.stopPropagation();
        this.openCardRowMenu(more, card);
      };
      const study = actions.createEl("button", { cls: "sfc-btn sfc-small sfc-primary", text: "复习这张" });
      study.onclick = () => {
        this.plugin.studyCardNow(card.id);
        this.close();
      };
      // Editing from here is the point of the badge: the user is looking at the
      // passage and the card made from it side by side, which is exactly when
      // "this question is wrong" occurs to them.
      const edit = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "编辑" });
      edit.onclick = () => {
        this.close();
        this.plugin.editCard(card.id);
      };
      const source = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "打开来源" });
      source.onclick = () => void this.plugin.openSource(card.file);
      if (card.links?.length) {
        const unlink = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "解除关联" });
        unlink.onclick = () => void this.runBlockAction("unlink-block", card);
      }
    }
  }

  /** The same menu as the row's right-click, also reachable from its "..." button. */
  private openCardRowMenu(anchor: MouseEvent | HTMLElement, card: Card): void {
    const menu = new Menu();
    for (const entry of menuFor("block-card", {
      card: {
        id: card.id,
        suspended: card.suspended,
        hasLinks: Boolean(card.links?.length),
        hasFile: Boolean(card.file),
      },
    })) {
      menu.addItem((item) => {
        item.setTitle(entry.title);
        if (entry.icon) item.setIcon(entry.icon);
        if (entry.disabled) item.setDisabled(true);
        item.onClick(() => void this.runBlockAction(entry.action, card));
      });
    }
    if (anchor instanceof MouseEvent) menu.showAtMouseEvent(anchor);
    else {
      const rect = anchor.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 2 });
    }
  }

  private async runBlockAction(action: string, card: Card): Promise<void> {
    switch (action) {
      case "study":
        this.plugin.studyCardNow(card.id);
        this.close();
        return;
      case "edit":
        this.close();
        this.plugin.editCard(card.id);
        return;
      case "source":
        void this.plugin.openSource(card.file);
        return;
      case "unlink-block":
        if (
          !(await confirmAction(this.app, {
            title: "解除这张卡与当前段落的关系？",
            message: "笔记里的 ^标记 会保留。",
            cta: "解除关联",
          }))
        ) {
          return;
        }
        this.plugin.store.setCardLinks(card.id, [], dayOfInstant(Date.now()));
        this.plugin.store.flush();
        void this.plugin.recheckLinksFor(this.file.path).then(() => this.render());
        return;
      default:
        this.plugin.notify("这个操作还没有接线。");
    }
  }

  private renderBackToNote(contentEl: HTMLElement): void {
    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const all = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "看本篇的全部段落" });
    all.onclick = () => {
      this.blockId = null;
      this.render();
    };
    const source = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "打开来源笔记" });
    source.onclick = () => void this.plugin.openSource(this.file.path);
  }
}
