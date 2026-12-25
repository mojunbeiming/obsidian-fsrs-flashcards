/** Read one card without starting a review. */
import { Modal } from "obsidian";
import { dayOfInstant } from "../sdk/src/clock";
import type SfcFlashcards from "./main";
import { cardStatus } from "./cardQuery";
import { KIND_LABEL } from "./studio";

export class CardPreviewModal extends Modal {
  constructor(
    app: ConstructorParameters<typeof Modal>[0],
    private readonly plugin: SfcFlashcards,
    private readonly cardId: string,
    private readonly onStudy?: (id: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.render();
  }

  private render(): void {
    const card = this.plugin.store.card(this.cardId);
    const root = this.contentEl;
    root.empty();
    root.addClass("sfc-card-preview");
    if (!card) {
      root.createDiv({ cls: "sfc-muted", text: "这张卡片已经不存在了。" });
      return;
    }
    const day = dayOfInstant(Date.now());
    const status = cardStatus(card, day);
    const title = card.preview || card.content?.promptInline || card.id;
    root.createEl("h4", { text: title });

    const meta = root.createDiv({ cls: "sfc-preview-meta" });
    meta.createSpan({ cls: "sfc-chip", text: KIND_LABEL[card.questionKind ?? card.content?.kind ?? "recall"] });
    meta.createSpan({ cls: "sfc-chip", text: card.deck });
    meta.createSpan({ cls: "sfc-status-pill is-" + status.tone, text: status.label });
    meta.createSpan({ cls: "sfc-muted sfc-small", text: status.due });
    for (const tag of card.tags ?? []) meta.createSpan({ cls: "sfc-tag", text: "#" + tag });

    const question = root.createDiv({ cls: "sfc-preview-block" });
    question.createDiv({ cls: "sfc-preview-label", text: "题目" });
    question.createDiv({
      cls: "sfc-preview-text",
      text: card.content?.promptInline || card.content?.template || card.preview || "（没有题目文本）",
    });
    const options = card.content?.options ?? [];
    if (options.length) {
      const list = question.createDiv({ cls: "sfc-preview-options" });
      for (const option of options) {
        const row = list.createDiv({ cls: "sfc-card-option" + (option.correct ? " is-correct" : "") });
        row.createSpan({ cls: "sfc-card-option-mark", text: option.correct ? "✓" : "·" });
        row.createSpan({ text: option.text });
      }
    }

    const answer = root.createDiv({ cls: "sfc-preview-block" });
    answer.createDiv({ cls: "sfc-preview-label", text: "答案" });
    answer.createDiv({ cls: "sfc-preview-text", text: card.content?.answer || "（这张卡没有单独答案字段）" });
    if (card.content?.explanation) {
      answer.createDiv({ cls: "sfc-muted sfc-small", text: card.content.explanation });
    }

    const facts = root.createDiv({ cls: "sfc-muted sfc-small" });
    facts.setText(
      "来源 " + card.file +
        " · 稳定度 " + card.stability.toFixed(1) + " 天 · 复习 " + card.reps + " 次 · 遗忘 " + card.lapses + " 次" +
        (card.lastReview ? " · 上次 " + card.lastReview.slice(0, 10) : ""),
    );

    const actions = root.createDiv({ cls: "sfc-actions" });
    const study = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "开始复习这张" });
    study.onclick = () => {
      this.close();
      this.onStudy?.(card.id);
    };
    const close = actions.createEl("button", { cls: "sfc-btn", text: "关闭" });
    close.onclick = () => this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
