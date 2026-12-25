/**
 * Confirm staged task plans. The agent writes only this private inbox; saving
 * calls the todo plugin's public addTask, exactly as if the user had typed the
 * task into the todo pane.
 */

import { App, Modal, Notice } from "obsidian";
import { getApi, PLUGIN_IDS, TODO_API_VERSION, type TodoApi, type TodoTaskSpec } from "../sdk/src/api";
import type SfcFlashcards from "./main";
import type { TaskDraftBatch } from "./taskDrafts";

export class TaskDraftInboxModal extends Modal {
  constructor(app: App, private readonly plugin: SfcFlashcards) {
    super(app);
    this.setTitle("AI 任务草稿");
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    this.contentEl.empty();
    this.contentEl.addClass("sfc-dsh-inbox");
    const batches = this.plugin.taskDrafts.list().filter((batch) => batch.status === "pending");
    if (!batches.length) {
      this.contentEl.createDiv({ cls: "sfc-muted", text: "没有待确认的任务草稿。" });
      return;
    }
    for (const batch of batches) this.renderBatch(batch);
  }

  private renderBatch(batch: TaskDraftBatch): void {
    const box = this.contentEl.createDiv({ cls: "sfc-dsh-inbox-batch" });
    box.createDiv({ cls: "sfc-task-section", text: batch.title || "任务计划" });
    if (batch.instruction) box.createDiv({ cls: "sfc-muted sfc-small", text: batch.instruction });
    for (const item of batch.items) {
      const row = box.createDiv({ cls: "sfc-task-row" });
      const main = row.createDiv({ cls: "sfc-task-main" });
      main.createDiv({ cls: "sfc-task-title", text: item.description });
      const bits = [item.due, item.scheduled, item.start, item.priority, item.recurrence, item.target ? "目标 " + String(item.target) : ""].filter(Boolean);
      main.createDiv({ cls: "sfc-muted sfc-small", text: bits.join(" · ") || item.kind });
    }
    const actions = box.createDiv({ cls: "sfc-actions" });
    const save = actions.createEl("button", { cls: "sfc-btn sfc-primary sfc-small", text: "保存任务", attr: { type: "button" } });
    save.onclick = () => void this.save(batch);
    const discard = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "丢弃", attr: { type: "button" } });
    discard.onclick = () => {
      this.plugin.taskDrafts.remove(batch.id);
      this.render();
    };
  }

  private async save(batch: TaskDraftBatch): Promise<void> {
    const api = getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api) {
      new Notice("需要启用并更新 Daily Todos（v3）才能保存任务。");
      return;
    }
    let saved = 0;
    const failures: string[] = [];
    for (const item of batch.items) {
      const spec: TodoTaskSpec = {
        description: item.description,
        due: item.due ?? undefined,
        scheduled: item.scheduled ?? undefined,
        start: item.start ?? undefined,
        priority: item.priority ?? undefined,
        recurrence: item.recurrence ?? undefined,
        target: item.target ?? undefined,
        tags: item.tags,
        note: item.note,
        linkedDeckId: item.linkedDeckId ?? undefined,
      };
      const result = await api.addTask(spec);
      if (result.id) saved += 1;
      else failures.push(item.description);
    }
    this.plugin.taskDrafts.remove(batch.id);
    if (saved) new Notice("已保存 " + saved + " 个任务。");
    if (failures.length) new Notice("未保存：" + failures.slice(0, 4).join("、"));
    this.render();
  }
}
