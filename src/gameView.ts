/**
 * The cognitive-domain panel.
 *
 * A plain renderer for one HTMLElement, mounted in the card-centre tab (and in
 * the standalone view). The domain it draws is whatever the user defined in
 * domains.json; nothing here knows about a specific exam.
 */
import { ItemView, type WorkspaceLeaf } from "obsidian";
import { masteryOf } from "../sdk/src/bkt";
import { deckMatchesPrefix, regionNodes, type DomainSpec } from "../sdk/src/domains";
import { RANKS, rankForConsolidation } from "../sdk/src/domain";
import type SfcFlashcards from "./main";
import { fogNodeSvg, mapSvg, ringSvg, svgEl } from "./charts";
import { DomainEditorModal } from "./domainEditor";
import { AchievementBoard } from "./achievementView";
import { enterPanel, motionEnabled } from "./motion";
import { renderTrendsPage } from "./trendsView";
import { renderNodeTile } from "./gameHud";
import type { GameSnapshot } from "./gameRuntime";

export const VIEW_TYPE_QUEST = "sfc-domain-map";

type Tab = "map" | "trends" | "achievements";

const TABS: { key: Tab; label: string }[] = [
  { key: "map", label: "地图" },
  { key: "trends", label: "趋势" },
  { key: "achievements", label: "成就" },
];

export class DomainPanel {
  private tab: Tab = "map";
  private animateNext = false;
  private firstRender = true;
  private readonly previousStability = new Map<string, number>();
  private readonly board: AchievementBoard;

  constructor(private readonly plugin: SfcFlashcards) {
    this.board = new AchievementBoard(plugin);
  }

  private open(deck: string): void {
    if (!deck) return;
    this.plugin.game.startExpedition([deck]);
    void this.plugin.openStudyDecks([deck]);
  }

  render(root: HTMLElement): void {
    root.empty();
    root.addClass("sfc-domain-view");
    if (motionEnabled(this.plugin.store.settings.motion)) root.addClass("sfc-motion");
    const snap = this.plugin.game.snapshot();
    const facts = snap.facts;

    const top = root.createDiv({ cls: "sfc-domain-top" });
    const heading = top.createDiv({ cls: "sfc-domain-heading" });
    heading.createDiv({ cls: "sfc-domain-title", text: "认知域" });
    heading.createDiv({
      cls: "sfc-muted sfc-small",
      text: (snap.domain ? snap.domain.name : "未配置") + " · " + snap.rank.title + " · 今日到期 " + snap.dueToday,
    });

    const tools = top.createDiv({ cls: "sfc-domain-tools" });
    if (snap.domains.length) {
      const picker = tools.createEl("select", { cls: "dropdown sfc-domain-select" });
      for (const domain of snap.domains) {
        const option = picker.createEl("option", { text: domain.name, value: domain.id });
        if (domain.id === snap.activeDomainId) option.selected = true;
      }
      picker.onchange = () => {
        this.plugin.game.domains.setActive(picker.value);
        this.plugin.refreshGameSurfaces();
      };
    }
    const settings = tools.createEl("button", { cls: "sfc-btn sfc-small", text: "域设置" });
    settings.onclick = () => new DomainEditorModal(this.plugin).open();

    const seg = top.createDiv({ cls: "sfc-seg sfc-domain-tabs" });
    for (const tab of TABS) {
      const button = seg.createEl("button", {
        cls: "sfc-btn sfc-small" + (this.tab === tab.key ? " is-active" : ""),
        text: tab.label,
      });
      button.onclick = () => {
        if (this.tab === tab.key) return;
        this.tab = tab.key;
        this.animateNext = true;
        this.render(root);
      };
    }

    if (!this.plugin.store.settings.gameMode) {
      const off = root.createDiv({ cls: "sfc-panel sfc-domain-off" });
      off.createDiv({ cls: "sfc-panel-title", text: "认知域还没有开启" });
      off.createDiv({
        cls: "sfc-small",
        text: "开启后，复习进度会显示成这张会散雾的知识地图；关掉后复习面板与以前完全一样，已有的复习进度不受影响。",
      });
      const enable = off.createEl("button", { cls: "sfc-btn sfc-primary", text: "开启认知域" });
      enable.onclick = () => {
        this.plugin.store.updateSettings({ gameMode: true });
        this.render(root);
      };
      return;
    }

    if (!snap.domain || !snap.domain.nodes.length) {
      const empty = root.createDiv({ cls: "sfc-panel sfc-domain-off" });
      empty.createDiv({ cls: "sfc-panel-title", text: "还没有可用的域" });
      empty.createDiv({
        cls: "sfc-small",
        text: "域由你定义：名称、区域、节点，以及每个节点包含哪些牌组前缀。可以先从现有牌组自动生成一个。",
      });
      const actions = empty.createDiv({ cls: "sfc-actions" });
      const derive = actions.createEl("button", { cls: "sfc-btn sfc-primary", text: "从现有牌组生成" });
      derive.onclick = () => {
        this.plugin.game.domains.derive();
        this.plugin.refreshGameSurfaces();
      };
      const edit = actions.createEl("button", { cls: "sfc-btn", text: "打开域设置" });
      edit.onclick = () => new DomainEditorModal(this.plugin).open();
      return;
    }

    const animate = motionEnabled(this.plugin.store.settings.motion) && (this.firstRender || this.animateNext);
    this.firstRender = false;
    const content = root.createDiv({ cls: "sfc-domain-content" });
    if (animate) enterPanel(content);
    this.animateNext = false;
    if (this.tab === "map") this.renderMap(content, snap, facts, snap.domain);
    else if (this.tab === "trends") this.renderTrends(content, snap, snap.domain, animate);
    else this.renderAchievements(content, animate);
  }

  private renderMap(root: HTMLElement, snap: GameSnapshot, facts: GameSnapshot["facts"], domain: DomainSpec): void {
    const layout = root.createDiv({ cls: "sfc-domain-layout" });
    const main = layout.createDiv({ cls: "sfc-domain-main" });
    const rail = layout.createDiv({ cls: "sfc-domain-rail" });

    const hero = rail.createDiv({ cls: "sfc-panel sfc-hero" });
    hero.appendChild(ringSvg({
      size: 76,
      stroke: 6,
      ratio: snap.rank.progress,
      center: String(Math.round(facts.consolidation)),
      caption: "段位进度：到下一段位 " + Math.round(snap.rank.progress * 100) + "%",
    }));
    const body = hero.createDiv({ cls: "sfc-hero-body" });
    const line = body.createDiv({ cls: "sfc-hero-line" });
    line.createSpan({ text: snap.rank.title + " · 已巩固 " });
    this.countUp(line, facts.consolidation, 1, " 天稳定度");
    body.createDiv({
      cls: "sfc-muted sfc-small",
      text:
        "到下一段位还需 " + (snap.rank.next === null ? "—" : Math.max(0, Math.ceil(snap.rank.next - facts.consolidation)) + " 天") +
        " · 今日到期 " + snap.dueToday +
        " · 考场预估 " + (snap.domain ? snap.estimate + " 分" : "—") +
        (snap.domain && Object.keys(snap.domain.weights).length === 0 ? "（未设权重，按等权）" : ""),
    });
    const legend = body.createDiv({ cls: "sfc-legend" });
    for (const [cls, text] of [["is-solid", "稳固 / 自治"], ["is-exploring", "探索中"], ["is-fog", "迷雾"]] as [string, string][]) {
      const item = legend.createSpan({ cls: "sfc-legend-item" });
      item.createSpan({ cls: "sfc-legend-dot " + cls });
      item.createSpan({ text });
    }
    const actions = hero.createDiv({ cls: "sfc-actions" });
    const start = actions.createEl("button", {
      cls: "sfc-btn sfc-primary",
      text: "开始今日远征" + (snap.plan.node ? " · " + snap.plan.node.name : ""),
    });
    start.onclick = () => {
      if (snap.plan.node) this.open(snap.plan.node.decks[0] ?? "");
    };

    const expedition = rail.createDiv({ cls: "sfc-panel sfc-expedition" });
    const expeditionHead = expedition.createDiv({ cls: "sfc-expedition-head" });
    expeditionHead.createSpan({ cls: "sfc-panel-title", text: "今日远征" });
    expeditionHead.createSpan({ cls: "sfc-muted sfc-small", text: snap.plan.target + " 张" });
    expedition.createDiv({
      cls: "sfc-small",
      text: (snap.plan.node ? snap.plan.node.name : "待入库") + " · 挑战：留存率 ≥" + Math.round(snap.plan.challengeRetention * 100) + "%",
    });
    expedition.createDiv({ cls: "sfc-muted sfc-small", text: snap.plan.reason });

    this.renderLadder(rail, facts.consolidation);

    const wide = main.createDiv({ cls: "sfc-panel sfc-map-wide" });
    const map = mapSvg(snap.nodes, domain, snap.plan.node ? snap.plan.node.id : null, (deck) => this.open(deck));
    wide.appendChild(map);
    this.animateMap(map, snap, domain);

    const narrow = main.createDiv({ cls: "sfc-map-narrow" });
    const reviews = this.plugin.game.reviews();
    for (const region of domain.regions) {
      const section = narrow.createDiv({ cls: "sfc-panel sfc-region" });
      section.createDiv({ cls: "sfc-panel-title", text: region.name });
      section.createDiv({ cls: "sfc-muted sfc-small", text: region.motto });
      const grid = section.createDiv({ cls: "sfc-node-grid" });
      for (const spec of regionNodes(domain, region.id)) {
        const reading = snap.nodes.find((row) => row.deck === spec.id);
        if (!reading) continue;
        const mastery = masteryOf(reviews.filter((review) => spec.deckPrefixes.some((prefix) => deckMatchesPrefix(review.deck, prefix))));
        renderNodeTile(grid, reading, mastery, () => this.open(spec.deckPrefixes[0] ?? ""));
      }
    }

    main.createDiv({
      cls: "sfc-note",
      text: "位置为版面布局，不编码数据；环 = 稳定度 S/30，雾 = 1−S/21（区域雾取节点均值）。节点是牌组前缀，可在「域设置」里改。",
    });

    const fog = main.createEl("details", { cls: "sfc-panel sfc-fog-explainer" });
    fog.createEl("summary", { cls: "sfc-details-summary", text: "雾是怎么散的" });
    fog.createDiv({ cls: "sfc-muted sfc-small", text: "同一个节点在三个稳定度下的样子：S 越大，雾越薄。公式：透明度 = clamp(1−S/21, 0.06, 0.9)。" });
    const row = fog.createDiv({ cls: "sfc-fog-row" });
    for (const stability of [0.8, 6, 20]) {
      const cell = row.createDiv({ cls: "sfc-fog-cell" });
      cell.appendChild(fogNodeSvg(stability, 96));
      const computed = Math.max(0.06, Math.min(0.9, 1 - stability / 21));
      cell.createDiv({ cls: "sfc-small", text: "S = " + (stability < 1 ? "0.8" : stability) + " 天" });
      cell.createDiv({ cls: "sfc-muted sfc-small", text: "雾 " + Math.round(computed * 100) + "%" });
    }
  }

  /** Count a number up on first paint; respects reduced motion. */
  private lastConsolidation: number | null = null;

  private countUp(parent: HTMLElement, target: number, decimals: number, suffix: string): void {
    const span = parent.createSpan({ cls: "sfc-count" });
    const done = (): void => {
      span.setText(target.toFixed(decimals) + suffix);
    };
    if (!motionEnabled(this.plugin.store.settings.motion)) {
      this.lastConsolidation = target;
      done();
      return;
    }
    const start = Date.now();
    const from = this.lastConsolidation ?? 0;
    this.lastConsolidation = target;
    const tick = (): void => {
      const progress = Math.min(1, (Date.now() - start) / 420);
      const value = from + (target - from) * (1 - Math.pow(1 - progress, 3));
      span.setText(value.toFixed(decimals) + suffix);
      if (progress < 1) window.requestAnimationFrame(tick);
      else done();
    };
    window.requestAnimationFrame(tick);
  }

  /** Ring growth: draw the old arc, then animate to the new one. */
  private animateMap(root: SVGSVGElement, snap: GameSnapshot, domain: DomainSpec): void {
    const reduced = !motionEnabled(this.plugin.store.settings.motion);
    for (const spec of domain.nodes) {
      const reading = snap.nodes.find((node) => node.deck === spec.id);
      if (!reading) continue;
      const previous = this.previousStability.get(spec.id);
      this.previousStability.set(spec.id, reading.stability);
      if (previous === undefined || reading.stability <= previous + 0.05) continue;
      const group = root.querySelector('[data-node-id="' + spec.id + '"]');
      const arc = group?.querySelector(".sfc-ring-progress") as SVGCircleElement | null;
      if (!group || !arc) continue;
      group.classList.add("is-gain");
      const circumference = Number(arc.getAttribute("data-circumference") ?? 0);
      const oldRatio = Math.min(1, previous / 30);
      const newRatio = Math.min(1, reading.stability / 30);
      const gain = reading.stability - previous;
      const x = Number(arc.getAttribute("cx"));
      const y = Number(arc.getAttribute("cy"));
      const gainLabel = svgEl("text", {
        x, y: y - 34, "text-anchor": "middle", "font-size": 10, class: "sfc-gain-label",
      });
      gainLabel.textContent = "+" + gain.toFixed(1) + " 天";
      (group as SVGGElement).appendChild(gainLabel);
      window.setTimeout(() => gainLabel.remove(), 1600);
      if (reduced) continue;
      arc.setAttribute("stroke-dasharray", (circumference * oldRatio).toFixed(2) + " " + circumference.toFixed(2));
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          arc.setAttribute("stroke-dasharray", (circumference * newRatio).toFixed(2) + " " + circumference.toFixed(2));
        });
      });
      window.setTimeout(() => group.classList.remove("is-gain"), 1400);
    }
  }

  private renderLadder(root: HTMLElement, consolidation: number): void {
    const rank = rankForConsolidation(consolidation);
    const details = root.createEl("details", { cls: "sfc-panel sfc-ladder-panel" });
    details.createEl("summary", {
      cls: "sfc-details-summary",
      text: "段位 · " + rank.title + "（" + consolidation.toFixed(1) + " 天）",
    });
    details.createDiv({ cls: "sfc-muted sfc-small", text: "每次复习让卡片稳定度上升就计入增量；遗忘造成的下降不计负分。" });
    const ladder = details.createDiv({ cls: "sfc-ladder" });
    RANKS.forEach((step, index) => {
      const next = RANKS[index + 1];
      const fill = next ? Math.max(0, Math.min(1, (consolidation - step.at) / (next.at - step.at))) : consolidation >= step.at ? 1 : 0;
      const cell = ladder.createDiv({ cls: "sfc-ladder-step" + (index === rank.index ? " is-current" : "") + (consolidation >= step.at ? " is-done" : "") });
      cell.createDiv({ cls: "sfc-ladder-name", text: step.title });
      cell.createDiv({ cls: "sfc-ladder-at", text: step.at + " 天" });
      const bar = cell.createDiv({ cls: "sfc-ladder-bar" });
      const fillEl = bar.createDiv({ cls: "sfc-ladder-fill" });
      fillEl.style.setProperty("--sfc-value", String(fill));
      if (index === rank.index) cell.createDiv({ cls: "sfc-ladder-here", text: "你在这里" });
    });
    details.createDiv({ cls: "sfc-muted sfc-small", text: "当前 " + consolidation.toFixed(1) + " 天，区间 " + rank.at + "–" + (rank.next ?? "∞") + "。" });
  }

  private renderTrends(root: HTMLElement, snap: GameSnapshot, domain: DomainSpec, animate: boolean): void {
    renderTrendsPage(root, {
      plugin: this.plugin,
      snap,
      domain,
      open: (deck) => this.open(deck),
      animate,
    });
  }

  private renderAchievements(root: HTMLElement, animate: boolean): void {
    this.board.render(root, animate);
  }
}

/** Standalone tab: a thin shell over DomainPanel. */
export class QuestView extends ItemView {
  private unsubscribe: (() => void) | null = null;
  private readonly panel: DomainPanel;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: SfcFlashcards) {
    super(leaf);
    this.panel = new DomainPanel(plugin);
  }

  getViewType(): string {
    return VIEW_TYPE_QUEST;
  }

  getDisplayText(): string {
    return "认知域";
  }

  getIcon(): string {
    return "sfc-quest";
  }

  async onOpen(): Promise<void> {
    this.panel.render(this.contentEl);
    this.unsubscribe = this.plugin.store.subscribe(() => this.panel.render(this.contentEl));
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  render(): void {
    this.panel.render(this.contentEl);
  }
}
