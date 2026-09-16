/**
 * The tab (and popout) shell for the AI card workspace.
 *
 * The workspace itself is `AiStudioPane`. This file exists for the two entry
 * points that genuinely need a leaf -- "open in a new window", and the layout
 * Obsidian restores on restart -- so removing the view type would turn an
 * already-open studio into an error pane on the next launch. Everything else
 * opens the floating panel, because a workspace that takes over a tab competes
 * with the note the cards are being made from.
 */

import { ItemView, type WorkspaceLeaf } from "obsidian";
import type SfcFlashcards from "./main";
import { AiStudioPane } from "./aiStudioPane";

export const VIEW_TYPE_AI_STUDIO = "sfc-ai-studio";

export class AiStudioView extends ItemView {
  private pane: AiStudioPane | null = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: SfcFlashcards) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_AI_STUDIO;
  }

  getDisplayText(): string {
    return "AI 制卡";
  }

  getIcon(): string {
    return "sparkles";
  }

  async onOpen(): Promise<void> {
    this.pane = new AiStudioPane(this.plugin, this.contentEl);
    this.pane.open();
  }

  /** Pick up a selection stored after this view was already open. */
  refreshFromPending(): void {
    this.pane?.refreshFromPending();
  }
}