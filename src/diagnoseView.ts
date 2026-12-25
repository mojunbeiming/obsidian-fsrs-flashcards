/**
 * The diagnosis page: what is weak, in which skill node, and why.
 *
 * The unit is the card list, because that is what a training session actually
 * is. "图形推理" as a whole is too coarse to act on -- knowing that 数量型 cases
 * are at 48 while 对称型 cases are at 82 tells the user which group to practise
 * tomorrow, which a single deck score never can.
 */
import { setIcon } from "obsidian";
import type SfcFlashcards from "./main";
import { levelLabel, type MasteryLevel } from "../sdk/src/mastery";
import type { PeriodPreset, PeriodNode, PeriodReport } from "../sdk/src/period";
import { buildReviewContext } from "./reviewReport";
import { REASON_LABEL, type ReasonCode, type ReasonEntry } from "../sdk/src/reasons";
import type { SkillNode } from "../sdk/src/skills";

const PRESETS: { id: PeriodPreset; label: string }[] = [
  { id: "7d", label: "近 7 天" },
  { id: "14d", label: "近 14 天" },
  { id: "30d", label: "近 30 天" },
  { id: "all", label: "全部" },
];

const LEVEL_CLASS: Record<MasteryLevel, string> = {
  insufficient: "is-insufficient",
  novice: "is-novice",
  slow: "is-slow",
  pass: "is-pass",
  auto: "is-auto",
};

const DIAGNOSIS_TITLE: Record<string, string> = {
  D1: "知识空白",
  D2: "读不出考点",
  D3: "会做但慢",
  D4: "错因在变多",
  G1: "跨模块习惯",
};

function pct(value: number): string {
  return Math.round(value * 100) + "%";
}

function signed(value: number): string {
  return (value > 0 ? "+" : "") + Math.round(value);
}

export class DiagnosePanel {
  private preset: PeriodPreset | null = null;
  private expanded: string | null = null;

  constructor(private readonly plugin: SfcFlashcards) {}

  render(root: HTMLElement): void {
    root.empty();
    root.addClass("sfc-diagnose");
    const store = this.plugin.store;
    const settings = store.settings;
    const preset = this.preset ?? settings.reviewPreset;
    const context = buildReviewContext(this.plugin, preset);
    const report = context.report;
    const nodesById = new Map(context.tree.nodes.map((node) => [node.id, node]));

    const head = root.createDiv({ cls: "sfc-panel-head sfc-diagnose-head" });
    const glyph = head.createSpan({ cls: "sfc-ico" });
    setIcon(glyph, "stethoscope");
    head.createSpan({ cls: "sfc-panel-title", text: "掌握度诊断" });
    head.createSpan({ cls: "sfc-muted sfc-small", text: `${report.range.fromDay} → ${report.range.toDay} · 单位：训练组` });
    const actions = head.createDiv({ cls: "sfc-panel-actions" });
    const exportButton = actions.createEl("button", { cls: "sfc-btn sfc-small", text: "导出复盘" });
    exportButton.addEventListener("click", () => void this.plugin.exportReview(preset));
    for (const item of PRESETS) {
      const button = actions.createEl("button", {
        cls: "sfc-btn sfc-small" + (item.id === preset ? " is-active" : ""),
        text: item.label,
      });
      button.addEventListener("click", () => {
        this.preset = item.id;
        this.render(root);
      });
    }

    if (report.totals.answers === 0) {
      const empty = root.createDiv({ cls: "sfc-empty" });
      empty.createEl("h4", { text: "这段时间还没有作答记录" });
      empty.createEl("p", {
        cls: "sfc-muted",
        text: "先练一组卡再回来：每条作答都会记到它所属的训练组上，错因标注越完整，这里定位得越准。",
      });
      return;
    }

    // Read once: the pass line is a user choice, and every row compares against
    // the same value so two groups cannot be judged by different standards.
    const passLine = settings.reviewPassLine;
    this.renderTotals(root, report, passLine);
    if (report.habit) this.renderHabit(root, report.habit);
    this.renderWeakest(root, report, nodesById);
    this.renderNodes(root, report, nodesById, store.reasons, passLine);
    this.renderReasons(root, report, store.reasons);
  }

  private renderTotals(root: HTMLElement, report: PeriodReport, passLine: number): void {
    const totals = report.totals;
    const grid = root.createDiv({ cls: "sfc-stat-grid sfc-diagnose-totals" });
    const stat = (value: string, label: string, hint?: string): void => {
      const card = grid.createDiv({ cls: "sfc-stat-card" });
      card.createDiv({ cls: "sfc-stat-card-value", text: value });
      card.createDiv({ cls: "sfc-stat-card-label", text: label });
      if (hint) card.createDiv({ cls: "sfc-stat-card-hint", text: hint });
    };
    stat(String(totals.answers), "答题", `${totals.cards} 张卡 · ${totals.activeDays} 天`);
    stat(pct(totals.accuracy), "正确率", `错 ${totals.wrong} 次`);
    stat(pct(totals.overtimeRate), "超时率", "超过目标时间 1.2 倍");
    stat(pct(totals.reasonCoverage), "错因标注率", `已标注 ${totals.labelled} / 错 ${totals.wrong} 次`);
    const passing = report.nodes.filter((node) => node.score >= passLine).length;
    stat(`${passing} / ${report.nodes.length}`, "达标组", `及格线 ${passLine} 分`);
  }

  private renderHabit(root: HTMLElement, habit: { title: string; detail: string }): void {
    const note = root.createDiv({ cls: "sfc-note sfc-diagnose-habit" });
    note.createSpan({ cls: "sfc-diagnose-habit-title", text: "全局提示：" });
    note.createSpan({ text: habit.detail });
  }

  private renderWeakest(
    root: HTMLElement,
    report: PeriodReport,
    nodes: Map<string, SkillNode>,
  ): void {
    if (!report.weakest.length) return;
    const panel = root.createDiv({ cls: "sfc-panel" });
    const head = panel.createDiv({ cls: "sfc-panel-head" });
    head.createSpan({ cls: "sfc-panel-title", text: "最该补的 5 个点" });
    const body = panel.createDiv({ cls: "sfc-panel-body" });
    for (const row of report.weakest) {
      const line = body.createDiv({ cls: "sfc-diagnose-gap" });
      line.createSpan({ cls: "sfc-diagnose-gap-rank", text: String(body.childElementCount) });
      line.createSpan({ cls: "sfc-diagnose-gap-label", text: row.label });
      line.createSpan({ cls: "sfc-muted sfc-small", text: `${row.module} · ${row.score} 分 · ${row.attempts} 次` });
      for (const code of row.codes) {
        line.createSpan({ cls: "sfc-chip sfc-diagnose-chip", text: DIAGNOSIS_TITLE[code] ?? code });
      }
      const node = nodes.get(row.nodeId);
      if (node) {
        const practice = line.createEl("button", { cls: "sfc-btn sfc-small", text: "练这组" });
        practice.addEventListener("click", () => {
          void this.plugin.startStudyCards(node.cardIds, node.label);
        });
      }
    }
  }

  private renderNodes(
    root: HTMLElement,
    report: PeriodReport,
    nodes: Map<string, SkillNode>,
    reasons: readonly ReasonEntry[],
    passLine: number,
  ): void {
    const panel = root.createDiv({ cls: "sfc-panel" });
    const head = panel.createDiv({ cls: "sfc-panel-head" });
    head.createSpan({ cls: "sfc-panel-title", text: "按训练组看掌握度" });
    head.createSpan({ cls: "sfc-muted sfc-small", text: "分数 = 40% 速度 + 40% 正确 + 20% 迁移" });
    const body = panel.createDiv({ cls: "sfc-panel-body sfc-diagnose-list" });

    const modules = new Map<string, PeriodNode[]>();
    for (const node of report.nodes) {
      const list = modules.get(node.module) ?? [];
      list.push(node);
      modules.set(node.module, list);
    }
    for (const [module, rows] of modules) {
      const title = body.createDiv({ cls: "sfc-diagnose-module" });
      title.createSpan({ text: module });
      title.createSpan({ cls: "sfc-muted sfc-small", text: `${rows.length} 组` });
      for (const row of rows.sort((a, b) => a.score - b.score)) {
        this.renderNodeRow(body, row, nodes.get(row.nodeId), reasons, passLine);
      }
    }
  }

  private renderNodeRow(
    body: HTMLElement,
    row: PeriodNode,
    node: SkillNode | undefined,
    reasons: readonly ReasonEntry[],
    passLine: number,
  ): void {
    const line = body.createDiv({ cls: "sfc-diagnose-row" + (this.expanded === row.nodeId ? " is-open" : "") });
    const main = line.createDiv({ cls: "sfc-diagnose-row-main" });
    main.createSpan({ cls: "sfc-diagnose-row-label", text: row.label });
    const meta = line.createDiv({ cls: "sfc-diagnose-row-meta" });
    meta.createSpan({ cls: "sfc-badge " + LEVEL_CLASS[row.level], text: levelLabel(row.level) });
    meta.createSpan({ text: `${row.score} 分` });
    if (row.level !== "insufficient" && row.score < passLine) {
      meta.createSpan({ cls: "sfc-badge is-novice", text: "低于线" });
    }
    if (row.delta !== null) meta.createSpan({ cls: "sfc-muted", text: signed(row.delta) });
    meta.createSpan({ cls: "sfc-muted", text: `${row.attempts} 次 · 对 ${pct(row.accuracy)} · 超时 ${pct(row.overtimeRate)}` });
    if (row.topReason) meta.createSpan({ cls: "sfc-chip sfc-diagnose-chip", text: REASON_LABEL[row.topReason as ReasonCode] ?? row.topReason });
    for (const item of row.diagnoses) {
      meta.createSpan({ cls: "sfc-chip sfc-diagnose-chip is-diagnosis", text: DIAGNOSIS_TITLE[item.code] ?? item.code });
    }
    const bar = line.createDiv({ cls: "sfc-ladder-bar sfc-diagnose-bar" });
    bar.createDiv({ cls: "sfc-ladder-fill", attr: { style: `--sfc-value: ${Math.max(0.02, Math.min(1, row.score / 100))}` } });

    line.addEventListener("click", () => {
      this.expanded = this.expanded === row.nodeId ? null : row.nodeId;
      const root = line.closest(".sfc-diagnose") as HTMLElement | null;
      if (root) this.render(root);
    });

    if (this.expanded !== row.nodeId) return;
    const detail = line.createDiv({ cls: "sfc-diagnose-detail" });
    if (!row.diagnoses.length) {
      detail.createDiv({ cls: "sfc-muted sfc-small", text: "这个窗口里没有触发诊断规则，继续练即可。" });
    }
    for (const item of row.diagnoses) {
      const line2 = detail.createDiv({ cls: "sfc-diagnose-diagnosis" });
      line2.createSpan({ cls: "sfc-diagnose-diagnosis-title", text: DIAGNOSIS_TITLE[item.code] ?? item.code });
      line2.createSpan({ text: item.detail });
    }
    if (node) {
      const count = node.cardIds.length;
      detail.createDiv({ cls: "sfc-muted sfc-small", text: `这一组共 ${count} 张卡，目标合计 ${node.targetSeconds || "?"} 秒。` });
      const nodeReasons = reasons.filter((entry) => entry.nodeId === node.id);
      const tally = new Map<string, number>();
      for (const entry of nodeReasons) tally.set(entry.code, (tally.get(entry.code) ?? 0) + 1);
      if (tally.size) {
        const chips = detail.createDiv({ cls: "sfc-diagnose-detail-chips" });
        for (const code of ["K", "M", "C", "R", "T"] as ReasonCode[]) {
          const count2 = tally.get(code) ?? 0;
          if (!count2) continue;
          chips.createSpan({ cls: "sfc-chip sfc-diagnose-chip", text: `${REASON_LABEL[code]} ${count2}` });
        }
      }
      const action = detail.createEl("button", { cls: "sfc-btn sfc-small", text: "练这组" });
      action.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.plugin.startStudyCards(node.cardIds, node.label);
      });
    }
  }

  private renderReasons(
    root: HTMLElement,
    report: PeriodReport,
    reasons: readonly ReasonEntry[],
  ): void {
    const panel = root.createDiv({ cls: "sfc-panel" });
    const head = panel.createDiv({ cls: "sfc-panel-head" });
    head.createSpan({ cls: "sfc-panel-title", text: "错因分布" });
    head.createSpan({ cls: "sfc-muted sfc-small", text: "只统计已标注的错题" });
    const body = panel.createDiv({ cls: "sfc-panel-body" });
    if (!report.reasons.length) {
      body.createDiv({ cls: "sfc-muted sfc-small", text: "还没有错因标注。答错后选一个原因，这里就会出现分布。" });
      return;
    }
    for (const item of report.reasons) {
      const line = body.createDiv({ cls: "sfc-diagnose-reason" });
      line.createSpan({ cls: "sfc-diagnose-reason-label", text: REASON_LABEL[item.code] });
      line.createSpan({ cls: "sfc-muted sfc-small", text: `${item.count} 次 · ${pct(item.share)}` });
      const bar = line.createDiv({ cls: "sfc-ladder-bar sfc-diagnose-bar" });
      bar.createDiv({ cls: "sfc-ladder-fill", attr: { style: `--sfc-value: ${item.share}` } });
    }
    const coverage = report.totals.reasonCoverage;
    if (coverage < 0.5 && report.totals.wrong >= 5) {
      body.createDiv({
        cls: "sfc-note",
        text: `错 ${report.totals.wrong} 次里只标注了 ${report.totals.labelled} 次。标注率低于一半时，错因定位基本靠猜——答题后顺手点一个即可。`,
      });
    }
    const unknown = reasons.filter((entry) => !entry.nodeId).length;
    if (unknown) {
      body.createDiv({ cls: "sfc-muted sfc-small", text: `另有 ${unknown} 条标注没能对上训练组（卡片可能已移出列表）。` });
    }
  }
}
