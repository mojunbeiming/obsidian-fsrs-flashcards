/**
 * The custom-achievement editor.
 *
 * One list on the left, one form on the right. The rule is a metric, a
 * comparison and a target; the live preview uses the same evaluator the board
 * uses, so what you see is what will unlock.
 */
import { Modal, Setting, setIcon } from "obsidian";
import { confirmAction } from "../sdk/src/uiDialogs";
import {
  CATEGORY_LABELS,
  ICON_CHOICES,
  METRIC_DEFS,
  METRIC_KEYS,
  TIER_LABELS,
  conditionText,
  customIdFrom,
  customMet,
  customProgress,
  metricValue,
  newCustomDraft,
  normalizeCustom,
  validateCustom,
  type CustomAchievement,
} from "../sdk/src/achievementMetrics";
import { MAX_CUSTOM_ACHIEVEMENTS } from "./achievementStore";
import type SfcFlashcards from "./main";

export class AchievementEditorModal extends Modal {
  private draft: CustomAchievement | null = null;
  private isNew = false;
  private problems: string[] = [];
  private previewEl: HTMLElement | null = null;

  constructor(
    private readonly plugin: SfcFlashcards,
    private readonly focusId?: string,
  ) {
    super(plugin.app);
  }

  onOpen(): void {
    this.titleEl.setText("自定义成就");
    const existing = this.plugin.game.customAchievements();
    const focus = this.focusId ? existing.find((item) => item.id === this.focusId) : null;
    if (focus) this.draft = { ...focus };
    this.render();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("sfc-ach-editor");
    const items = this.plugin.game.customAchievements();

    const layout = root.createDiv({ cls: "sfc-ach-editor-layout" });
    const aside = layout.createDiv({ cls: "sfc-ach-editor-aside" });
    const asideHead = aside.createDiv({ cls: "sfc-ach-editor-aside-head" });
    asideHead.createSpan({ cls: "sfc-ach-editor-title", text: "我的成就（" + items.length + "）" });
    for (const item of items) {
      const button = aside.createEl("button", {
        cls: "sfc-ach-editor-item" + (this.draft?.id === item.id ? " is-active" : "") + (item.enabled ? "" : " is-off"),
      });
      const glyph = button.createSpan({ cls: "sfc-ach-editor-item-icon" });
      setIcon(glyph, item.icon);
      button.createSpan({ cls: "sfc-ach-editor-item-name", text: item.name });
      if (!item.enabled) button.createSpan({ cls: "sfc-muted sfc-small", text: "停用" });
      button.onclick = () => {
        this.draft = { ...item };
        this.isNew = false;
        this.problems = [];
        this.render();
      };
    }
    const add = aside.createEl("button", { cls: "sfc-btn sfc-primary", text: "新建成就" });
    add.onclick = () => {
      if (items.length >= MAX_CUSTOM_ACHIEVEMENTS) {
        this.problems = [`最多只能有 ${MAX_CUSTOM_ACHIEVEMENTS} 个自定义成就`];
        this.render();
        return;
      }
      const base = newCustomDraft();
      this.draft = normalizeCustom({
        ...base,
        id: customIdFrom(base.name, items),
        createdAt: new Date().toISOString(),
      });
      this.isNew = true;
      this.problems = [];
      this.render();
    };

    const form = layout.createDiv({ cls: "sfc-ach-editor-form" });
    if (!this.draft) {
      form.createDiv({ cls: "sfc-muted", text: items.length ? "从左侧选一个成就编辑，或新建一个。" : "还没有自定义成就。点左侧「新建成就」，把你想追的指标写成一条规则。" });
      return;
    }
    const draft = this.draft;
    const facts = this.plugin.game.facts();

    new Setting(form).setName("名称").addText((text) =>
      text.setValue(draft.name).onChange((value) => {
        draft.name = value;
        this.updatePreview(facts);
      }),
    );
    new Setting(form).setName("说明").setDesc("一句话解释为什么要追它。").addTextArea((text) =>
      text.setValue(draft.description).onChange((value) => {
        draft.description = value;
      }),
    );
    new Setting(form).setName("图标").addDropdown((dropdown) => {
      for (const icon of ICON_CHOICES) dropdown.addOption(icon, icon);
      dropdown.setValue(draft.icon).onChange((value) => {
        draft.icon = value;
        this.render();
      });
    });
    new Setting(form).setName("段位（决定成就点）").addDropdown((dropdown) => {
      for (const [tier, label] of Object.entries(TIER_LABELS)) dropdown.addOption(tier, label);
      dropdown.setValue(draft.tier).onChange((value) => {
        draft.tier = value as CustomAchievement["tier"];
      });
    });
    new Setting(form).setName("分类").addDropdown((dropdown) => {
      for (const [category, label] of Object.entries(CATEGORY_LABELS)) dropdown.addOption(category, label);
      dropdown.setValue(draft.category).onChange((value) => {
        draft.category = value as CustomAchievement["category"];
      });
    });
    new Setting(form).setName("指标").addDropdown((dropdown) => {
      for (const key of METRIC_KEYS) dropdown.addOption(key, METRIC_DEFS[key].label + "（" + METRIC_DEFS[key].unit + "）");
      dropdown.setValue(draft.metric).onChange((value) => {
        draft.metric = value as CustomAchievement["metric"];
        draft.comparator = METRIC_DEFS[draft.metric].direction === "down" ? "lte" : "gte";
        this.render();
      });
    });
    new Setting(form).setName("比较").addDropdown((dropdown) => {
      dropdown.addOption("gte", "达到或超过（≥）");
      dropdown.addOption("lte", "降到或低于（≤）");
      dropdown.setValue(draft.comparator).onChange((value) => {
        draft.comparator = value === "lte" ? "lte" : "gte";
        this.updatePreview(facts);
      });
    });
    new Setting(form).setName("目标值").setDesc("数字，必须大于 0。").addText((text) =>
      text.setValue(String(draft.target)).onChange((value) => {
        draft.target = Number(value);
        this.updatePreview(facts);
      }),
    );
    new Setting(form).setName("启用").setDesc("停用后不计入成就点，也不显示在「全部」里。").addToggle((toggle) =>
      toggle.setValue(draft.enabled).onChange((value) => {
        draft.enabled = value;
      }),
    );

    this.previewEl = form.createDiv({ cls: "sfc-ach-editor-preview" });
    this.updatePreview(facts);

    if (this.problems.length) {
      const problems = form.createDiv({ cls: "sfc-ach-editor-problems" });
      for (const problem of this.problems) problems.createDiv({ cls: "sfc-small", text: "· " + problem });
    }

    const value = metricValue(facts, draft.metric);
    form.createDiv({
      cls: "sfc-muted sfc-small",
      text: "当前 " + METRIC_DEFS[draft.metric].label + "：" + value + METRIC_DEFS[draft.metric].unit +
        "。达成后记录解锁时间，不会因为指标回落而撤销。",
    });

    const actions = form.createDiv({ cls: "sfc-actions" });
    const save = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "保存" });
    save.onclick = () => {
      if (!this.draft) return;
      const problems = validateCustom(normalizeCustom(this.draft));
      if (problems.length) {
        this.problems = problems;
        this.render();
        return;
      }
      const refused = this.plugin.game.achievements.save(this.draft);
      if (refused.length) {
        this.problems = refused;
        this.render();
        return;
      }
      this.isNew = false;
      this.problems = [];
      this.plugin.game.reconcileUnlocks();
      this.plugin.refreshGameSurfaces();
      this.close();
    };
    if (!this.isNew) {
      const remove = actions.createEl("button", { cls: "sfc-btn sfc-warn", text: "删除" });
      remove.onclick = () => {
        const draft = this.draft;
        if (!draft) return;
        void (async () => {
          const proceed = await confirmAction(this.app, {
            title: `删除成就「${draft.name}」？`,
            message: "历史解锁记录会保留，但不再显示和计分。",
            cta: "删除",
            warning: true,
          });
          if (!proceed) return;
          this.plugin.game.achievements.remove(draft.id);
          this.draft = null;
          this.plugin.refreshGameSurfaces();
          this.render();
        })();
      };
    }
    const close = actions.createEl("button", { cls: "sfc-btn", text: "关闭" });
    close.onclick = () => this.close();
  }

  private updatePreview(facts: ReturnType<SfcFlashcards["game"]["facts"]>): void {
    const draft = this.draft;
    if (!draft || !this.previewEl) return;
    const element = this.previewEl;
    element.empty();
    const normalized = normalizeCustom(draft);
    const progress = customProgress(normalized, facts);
    const met = customMet(normalized, facts);
    const value = metricValue(facts, normalized.metric);
    element.createDiv({ cls: "sfc-ach-editor-preview-title", text: conditionText(normalized) });
    const ratio = normalized.target > 0 ? Math.min(1, Math.max(0, value / normalized.target)) : 0;
    const bar = element.createDiv({ cls: "sfc-ach-progress" });
    const fill = bar.createDiv({ cls: "sfc-ach-progress-fill" });
    fill.style.width = (ratio * 100).toFixed(1) + "%";
    element.createDiv({
      cls: "sfc-small" + (met ? " sfc-ach-met" : " sfc-muted"),
      text: "当前 " + progress.current + " / 目标 " + progress.target + (met ? " · 已达成" : ""),
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
