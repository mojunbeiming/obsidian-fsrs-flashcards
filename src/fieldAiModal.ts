/**
 * The dialog behind "在此部分生成内容".
 *
 * A right-click names a part of the card; this dialog collects one instruction
 * and shows the result before it is written. Two decisions are load-bearing:
 *
 * * **Nothing is applied until 填入.** The modal holds the generated value in
 *   memory; the studio form is only touched by the button, so closing the dialog
 *   cannot half-write a card.
 * * **The explanation gate lives here too.** The studio disables the button, but
 *   a card can reach this dialog from the library menu, and a request built for
 *   an unconfirmed answer is a request about a guess -- refused before it is paid
 *   for, not after.
 */
import { App, Modal, Notice } from "obsidian";
import type { ChoiceOption, KeyPoint } from "../sdk/src/types";
import { aiBackendFor, hostGate } from "./aiBridge";
import { createDomainRun } from "./aiRun";
import {
  AI_FIELD_LABEL,
  answerReady,
  buildFieldPrompts,
  parseFieldReply,
  type AiFieldTarget,
} from "./aiFields";
import { previewOf, type StudioDraft } from "./studio";

export interface FieldAiModalOptions {
  target: AiFieldTarget;
  draft: StudioDraft;
  /** Prefilled instruction, used by the library menu's quick actions. */
  instruction?: string;
  sourceExcerpt?: string;
  onApply: (value: unknown) => void;
}

/** One-click instructions, because an empty box is the hardest prompt to fill. */
const QUICK_INSTRUCTIONS: { label: string; instruction: string }[] = [
  { label: "解释这个概念", instruction: "解释这个概念，用初学者能听懂的话，并说清它和相近概念的区别。" },
  { label: "给记忆口诀", instruction: "给一个顺口、好记的口诀或谐音，并在后面解释它对应什么。" },
  { label: "列成分条要点", instruction: "把这一段整理成短条要点，每条只说一件事。" },
  { label: "写得更简洁", instruction: "在不丢信息的前提下写得更简洁，删掉重复和空话。" },
  { label: "补一个对比例子", instruction: "补一个容易混淆的对比例子，帮助区分它和相近的东西。" },
];

export class FieldAiModal extends Modal {
  private instruction: string;
  private value: string | ChoiceOption[] | KeyPoint[] | null = null;
  private busy = false;
  private error = "";

  constructor(
    app: App,
    private readonly options: FieldAiModalOptions,
  ) {
    super(app);
    this.instruction = options.instruction ?? "";
  }

  onOpen(): void {
    this.modalEl.addClass("sfc-modal");
    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: `AI 生成：${AI_FIELD_LABEL[this.options.target]}` });
    contentEl.createDiv({ cls: "sfc-muted sfc-small", text: `基于：${previewOf(this.options.draft) || "当前草稿"}` });

    if (this.options.target === "explanation" && !answerReady(this.options.draft)) {
      const box = contentEl.createDiv({ cls: "sfc-ai-problem" });
      box.createDiv({
        cls: "sfc-small",
        text: "这张卡还没有确认答案。先在制卡页填好答案（选择题勾正确项），再生成解析。",
      });
      const row = box.createDiv({ cls: "sfc-actions" });
      const close = row.createEl("button", { cls: "sfc-btn", text: "关闭", attr: { type: "button" } });
      close.onclick = () => this.close();
      return;
    }

    const area = contentEl.createEl("textarea", { cls: "sfc-ai-text" });
    area.value = this.instruction;
    area.rows = 3;
    area.placeholder = "你想让 AI 在这一部分做什么？例如：用口诀帮我记住，或解释为什么其它选项不对。";
    area.oninput = () => {
      this.instruction = area.value;
    };

    const chips = contentEl.createDiv({ cls: "sfc-actions sfc-seg" });
    for (const quick of QUICK_INSTRUCTIONS) {
      const button = chips.createEl("button", { cls: "sfc-btn sfc-small", text: quick.label, attr: { type: "button" } });
      button.onclick = () => {
        this.instruction = quick.instruction;
        this.render();
      };
    }

    if (this.error) contentEl.createDiv({ cls: "sfc-ai-problem", text: this.error });

    if (this.value !== null) {
      const preview = contentEl.createEl("textarea", { cls: "sfc-ai-text" });
      preview.readOnly = true;
      preview.rows = 8;
      preview.value =
        typeof this.value === "string"
          ? this.value
          : this.value.map((entry) => JSON.stringify(entry, null, 2)).join("\n");
    }

    const actions = contentEl.createDiv({ cls: "sfc-actions" });
    if (this.value !== null) {
      const apply = actions.createEl("button", {
        cls: "sfc-btn sfc-primary",
        text: "填入表单",
        attr: { type: "button" },
      });
      apply.onclick = () => {
        this.options.onApply(this.value);
        new Notice("已填入制卡表单；不会写笔记，改完点「保存」。", 8000);
        this.close();
      };
    }
    const generate = actions.createEl("button", {
      cls: this.value === null ? "sfc-btn sfc-primary" : "sfc-btn",
      text: this.busy ? "正在生成" : this.value === null ? "生成" : "重新生成",
      attr: { type: "button" },
    });
    generate.disabled = this.busy;
    generate.onclick = () => void this.generate();
    const cancel = actions.createEl("button", { cls: "sfc-btn", text: "取消", attr: { type: "button" } });
    cancel.onclick = () => this.close();
  }

  private async generate(): Promise<void> {
    if (this.busy) return;
    const gate = hostGate(this.app);
    if (!gate.ok) {
      this.error = gate.message;
      this.render();
      return;
    }
    this.busy = true;
    this.error = "";
    this.render();
    const run = createDomainRun(this.app, { kind: "skill", title: `AI 生成字段：${this.options.target}`, skillId: "flashcards.makeCards" });
    try {
      const prompts = buildFieldPrompts({
        target: this.options.target,
        instruction: this.instruction,
        draft: this.options.draft,
        sourceExcerpt: this.options.sourceExcerpt,
      });
      const backend = aiBackendFor(this.app);
      const reply = await backend.complete({
        messages: [
          { role: "system", text: prompts.system },
          { role: "user", text: prompts.user },
        ],
        ...(run.runId ? { runId: run.runId } : {}),
      });
      const parsed = parseFieldReply(reply.text, this.options.target);
      if (!parsed.ok) throw new Error(parsed.reason);
      this.value = parsed.value;
      run.finish("ok", "字段已生成");
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      run.fail(this.error);
    } finally {
      this.busy = false;
      this.render();
    }
  }
}