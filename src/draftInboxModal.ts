/**
 * The review surface for cards the DSH agent staged.
 *
 * Agent output is never written to the card store directly. A batch stays here
 * until the user saves it; saving goes through the same `createFromDraft` path
 * the studio uses, so a staged card and a hand-written card cannot diverge.
 */

import { App, Modal, Notice } from "obsidian";
import type SfcFlashcards from "./main";
import { previewOf, KIND_LABEL, type StudioDraft } from "./studio";

export class DraftInboxModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: SfcFlashcards,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("sfc-dsh-inbox");
    contentEl.createEl("h2", { text: "AI 草稿收件箱" });
    const batches = this.plugin.agentDrafts.list().filter((batch) => batch.status === "pending");
    if (!batches.length) {
      contentEl.createDiv({ cls: "sfc-muted", text: "没有待确认的草稿。让 DSH Agent 制卡后会出现在这里。" });
      return;
    }
    for (const batch of batches) {
      const panel = contentEl.createDiv({ cls: "sfc-panel sfc-dsh-inbox-batch" });
      const head = panel.createDiv({ cls: "sfc-panel-head" });
      head.createSpan({ cls: "sfc-panel-title", text: batch.deck || "未指定牌组" });
      head.createSpan({ cls: "sfc-muted sfc-small", text: batch.cards.length + " 张 · " + new Date(batch.createdAt).toLocaleString() });
      if (batch.instruction) panel.createDiv({ cls: "sfc-muted sfc-small", text: batch.instruction });
      for (const card of batch.cards) this.renderCard(panel, card);
      const actions = panel.createDiv({ cls: "sfc-actions" });
      const save = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "全部保存", attr: { type: "button" } });
      save.onclick = () => void this.save(batch.id, batch.cards);
      const discard = actions.createEl("button", { cls: "sfc-btn", text: "丢弃", attr: { type: "button" } });
      discard.onclick = () => {
        this.plugin.agentDrafts.setStatus(batch.id, "discarded");
        this.render();
      };
      const edit = actions.createEl("button", { cls: "sfc-btn", text: "编辑第一张", attr: { type: "button" } });
      edit.onclick = () => {
        this.close();
        this.plugin.openDraftInStudio(batch.cards[0]);
      };
    }
  }

  private renderCard(parent: HTMLElement, draft: StudioDraft): void {
    const row = parent.createDiv({ cls: "sfc-dsh-inbox-row" });
    row.createSpan({ cls: "sfc-dsh-inbox-kind", text: KIND_LABEL[draft.kind] });
    row.createSpan({ cls: "sfc-dsh-inbox-preview", text: previewOf(draft) || "（空）" });
  }

  private async save(batchId: string, cards: StudioDraft[]): Promise<void> {
    const failures: string[] = [];
    let saved = 0;
    for (const draft of cards) {
      try {
        await this.plugin.createFromDraft({ draft, file: null });
        saved += 1;
      } catch (error) {
        failures.push((error instanceof Error ? error.message : String(error)).slice(0, 200));
      }
    }
    if (saved) {
      new Notice("已保存 " + saved + " 张卡。" + (failures.length ? " " + failures.length + " 张失败。" : ""));
    }
    if (failures.length) {
      new Notice("有 " + failures.length + " 张没保存成功：" + failures.slice(0, 3).join("；"), 10000);
      return;
    }
    this.plugin.agentDrafts.setStatus(batchId, "applied");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
