/**
 * "Why was this one wrong?" -- one click, immediately after a wrong answer.
 *
 * The five codes are the ones the training notes already use (K/M/C/R/T), so a
 * label written here means the same thing as one written by hand in 04_错因台账.
 * A second level is offered but never required: an answer that is obviously a
 * knowledge hole should cost one click, not three.
 */
import { Modal, type App } from "obsidian";
import {
  REASON_ADVICE,
  REASON_CODES,
  REASON_LABEL,
  REASON_SUBS,
  REASON_SUB_LABEL,
  type ReasonCode,
  type ReasonSub,
} from "../sdk/src/reasons";

export interface ReasonChoice {
  code: ReasonCode;
  sub?: ReasonSub;
}

class ReasonModal extends Modal {
  private picked: ReasonCode | null = null;
  private settled = false;

  constructor(
    app: App,
    private readonly resolve: (choice: ReasonChoice | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("sfc-reason-modal");
    const { contentEl } = this;
    contentEl.createEl("h4", { text: "这题错在哪？" });
    const hint = contentEl.createDiv({ cls: "sfc-muted sfc-small" });
    hint.setText("选一个主要原因；再点一次同一项表示只记大类。Esc 跳过。");

    const grid = contentEl.createDiv({ cls: "sfc-reason-grid" });
    const subRow = contentEl.createDiv({ cls: "sfc-reason-subs" });
    subRow.hide();

    const buttons = new Map<ReasonCode, HTMLButtonElement>();
    const drawSubs = (code: ReasonCode): void => {
      subRow.empty();
      subRow.show();
      subRow.createSpan({ cls: "sfc-muted sfc-small", text: "更具体一点（可不选）：" });
      for (const sub of REASON_SUBS[code]) {
        const chip = subRow.createEl("button", { cls: "sfc-chip", text: REASON_SUB_LABEL[sub] });
        chip.addEventListener("click", () => this.finish({ code, sub }));
      }
      const skip = subRow.createEl("button", { cls: "sfc-chip sfc-chip-quiet", text: "就记大类" });
      skip.addEventListener("click", () => this.finish({ code }));
    };

    for (const code of REASON_CODES) {
      const button = grid.createEl("button", { cls: "sfc-reason-code" });
      button.createSpan({ cls: "sfc-reason-code-label", text: REASON_LABEL[code] });
      button.createSpan({ cls: "sfc-reason-code-key", text: code });
      button.createSpan({ cls: "sfc-reason-code-advice sfc-muted sfc-small", text: REASON_ADVICE[code] });
      button.addEventListener("click", () => {
        if (this.picked === code) {
          this.finish({ code });
          return;
        }
        this.picked = code;
        for (const [key, element] of buttons) element.toggleClass("is-active", key === code);
        drawSubs(code);
      });
      buttons.set(code, button);
    }

    const footer = contentEl.createDiv({ cls: "sfc-reason-footer" });
    const skip = footer.createEl("button", { cls: "sfc-btn sfc-small", text: "跳过" });
    skip.addEventListener("click", () => this.finish(null));
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolve(null);
    }
  }

  private finish(choice: ReasonChoice | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(choice);
    this.close();
  }
}

/** Ask for a reason; resolves null when the user skips or closes the dialog. */
export function chooseReason(app: App): Promise<ReasonChoice | null> {
  return new Promise((resolve) => {
    new ReasonModal(app, resolve).open();
  });
}
