/**
 * One day in the home calendar: tasks, due cards and plan milestones.
 *
 * The todo plugin owns tasks; the flashcard store owns due cards; the plan store
 * owns milestones. This modal only joins their already-computed values, so it
 * cannot invent a task or rewrite a schedule.
 */

import { App, Modal } from "obsidian";
import type { Card } from "../sdk/src/types";
import type { StudyPlanMilestone } from "../sdk/src/plan";
import type { TodoCalendarEntry, TodoTaskSummary } from "../sdk/src/api";

export interface CalendarDayData {
  day: string;
  tasks: TodoTaskSummary[];
  entries: TodoCalendarEntry[];
  cards: Card[];
  milestones: StudyPlanMilestone[];
}

export interface CalendarDayActions {
  toggleTask(id: string): void;
  openTask(task: TodoTaskSummary): void;
  openCalendar(): void;
  openStudy(): void;
  askAgent(day: string, data: CalendarDayData): void;
}

export class CalendarDayModal extends Modal {
  constructor(
    app: App,
    private readonly data: CalendarDayData,
    private readonly actions: CalendarDayActions,
  ) {
    super(app);
    this.setTitle(data.day);
  }

  onOpen(): void {    const { contentEl } = this;
    contentEl.addClass("sfc-calendar-day");
    contentEl.empty();
    this.titleEl.setText(this.data.day);
    const intro = contentEl.createDiv({ cls: "sfc-muted sfc-small" });
    intro.setText(
      this.data.tasks.length + " 个任务 · " + this.data.cards.length + " 张到期卡片 · " +
        this.data.milestones.length + " 个计划节点",
    );
    const taskBox = contentEl.createDiv({ cls: "sfc-panel" });
    taskBox.createDiv({ cls: "sfc-panel-head" }).createSpan({ cls: "sfc-panel-title", text: "任务" });
    const taskBody = taskBox.createDiv({ cls: "sfc-panel-body" });
    if (!this.data.tasks.length) taskBody.createDiv({ cls: "sfc-muted sfc-small", text: "这一天没有任务。" });
    for (const task of this.data.tasks) {
      const row = taskBody.createDiv({ cls: "sfc-task-row" });
      const box = row.createEl("button", {
        cls: "sfc-task-check" + (task.done ? " is-done" : ""),
        attr: { type: "button", "aria-label": task.done ? "取消完成" : "完成" },
        text: task.done ? "✓" : "",
      });
      box.onclick = () => this.actions.toggleTask(task.id);
      const main = row.createDiv({ cls: "sfc-task-main" });
      main.createDiv({ cls: "sfc-task-title", text: task.description });
      const meta = main.createDiv({ cls: "sfc-muted sfc-small" });
      const bits = [task.due ? "due " + task.due : "", task.priority ? "优先级 " + task.priority : "", task.recurrence ? "重复" : ""].filter(Boolean);
      meta.setText(bits.join(" · ") || "无日期");
      row.onclick = (event) => {
        if (event.target === box) return;
        this.actions.openTask(task);
      };
    }
    if (this.data.cards.length) {
      const cardBox = contentEl.createDiv({ cls: "sfc-panel" });
      cardBox.createDiv({ cls: "sfc-panel-head" }).createSpan({ cls: "sfc-panel-title", text: "到期卡片" });
      const body = cardBox.createDiv({ cls: "sfc-panel-body" });
      for (const card of this.data.cards.slice(0, 8)) {
        const row = body.createDiv({ cls: "sfc-task-row" });
        row.createDiv({ cls: "sfc-task-title", text: card.preview || card.content?.promptInline || card.id });
      }
      const open = body.createEl("button", { cls: "sfc-btn sfc-small", text: "打开卡片中心", attr: { type: "button" } });
      open.onclick = () => {
        this.close();
        this.actions.openStudy();
      };
    }
    if (this.data.milestones.length) {
      const planBox = contentEl.createDiv({ cls: "sfc-panel" });
      planBox.createDiv({ cls: "sfc-panel-head" }).createSpan({ cls: "sfc-panel-title", text: "计划节点" });
      const body = planBox.createDiv({ cls: "sfc-panel-body" });
      for (const milestone of this.data.milestones) {
        const row = body.createDiv({ cls: "sfc-task-row" });
        row.createDiv({ cls: "sfc-task-title", text: milestone.label });
        row.createDiv({ cls: "sfc-muted sfc-small", text: milestone.kind });
      }
    }
    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    const calendar = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "打开任务日历", attr: { type: "button" } });
    calendar.onclick = () => {
      this.close();
      this.actions.openCalendar();
    };
    const agent = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "让 Agent 安排这一天", attr: { type: "button" } });
    agent.onclick = () => {
      this.close();
      this.actions.askAgent(this.data.day, this.data);
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
