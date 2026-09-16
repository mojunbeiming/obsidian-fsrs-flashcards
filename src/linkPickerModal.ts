/**
 * Choose what a card is linked to.
 *
 * Deliberately a modal rather than a dropdown in the library row: the choice is
 * between *passages*, and each option needs a line of its own text to be
 * recognisable. The free-text field accepts the same `[[note#^block]]` form the
 * rest of Obsidian uses, so a passage that is not in the current note is still
 * reachable.
 *
 * The return value is a `CardLink` (or null for "no link"); the caller does the
 * store write and the single-file link re-check, because only the caller knows
 * whether it is editing an existing card or building a new one.
 */

import { App, Modal } from "obsidian";
import type { CardLink } from "../sdk/src/types";

export interface LinkChoice {
  label: string;
  link: CardLink | null;
  /**
   * What the choice means when `link` alone cannot say it.
   *
   * `selection` is the live editor selection, which the caller turns into a
   * marker; `none` is "detach"; `block` means `link` is the answer.
   */
  kind?: "block" | "selection" | "none";
}

export class LinkPickerModal extends Modal {
  constructor(
    app: App,
    private options: {
      title: string;
      choices: LinkChoice[];
      onChoose: (choice: LinkChoice) => void;
    },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h4", { text: this.options.title });

    if (!this.options.choices.length) {
      contentEl.createDiv({ cls: "sfc-muted sfc-small", text: "这个笔记里还没有带 ^标记 的段落。" });
    }
    for (const choice of this.options.choices) {
      const button = contentEl.createEl("button", {
        cls: "sfc-btn sfc-link-choice",
        text: choice.label,
        attr: { type: "button" },
      });
      button.onclick = () => {
        this.close();
        this.options.onChoose(choice);
      };
    }

    const input = contentEl.createEl("input", {
      cls: "sfc-input",
      attr: { type: "text", placeholder: "[[笔记#^blockId]]" },
    });
    const error = contentEl.createDiv({ cls: "sfc-muted sfc-small" });
    const use = contentEl.createEl("button", { cls: "sfc-btn sfc-primary", text: "按这个引用关联", attr: { type: "button" } });
    use.onclick = () => {
      const parsed = parseReference(input.value);
      if (!parsed) {
        error.setText("写成 [[笔记#^blockId]] 的形式，笔记名可以带路径。");
        return;
      }
      this.close();
      this.options.onChoose({ label: input.value.trim(), link: parsed, kind: "block" });
    };

    const none = contentEl.createEl("button", { cls: "sfc-btn", text: "不关联（独立卡片）", attr: { type: "button" } });
    none.onclick = () => {
      this.close();
      this.options.onChoose({ label: "不关联", link: null, kind: "none" });
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Parse `[[note#^block]]`; null when the text is not that shape. */
export function parseReference(value: string): CardLink | null {
  const match = /^\[\[([^#\]]+)#\^([^\]\s]+)\]\]$/.exec(value.trim());
  if (!match) return null;
  const file = match[1].trim();
  const blockId = match[2].trim();
  if (!file || !blockId) return null;
  return { file, blockId, quote: "", role: "primary" };
}
