/**
 * The achievement board: a collection page, not a scoreboard.
 *
 * Built-ins and user-defined achievements share one card layout; custom cards
 * carry an editor entry and their rule is shown as data, not prose.
 */
import { setIcon } from "obsidian";
import { achievementPoints, totalAchievementPoints } from "../sdk/src/game";
import { RANKS } from "../sdk/src/domain";
import type SfcFlashcards from "./main";
import { ringSvg } from "./charts";
import { animateNumber, animateWidth, drawRing, enterAll, motionPausedNote } from "./motion";
import { setTip } from "./chartTip";
import { AchievementEditorModal } from "./achievementEditor";

const RANK_ICONS = ["footprints", "shield", "star", "medal", "gem", "diamond", "crown"];
const TIER_NAMES: Record<string, string> = { bronze: "青铜", silver: "白银", gold: "黄金", platinum: "铂金" };
const CATEGORY_ORDER = ["memory", "precision", "mastery", "rank"];
type StatusFilter = "all" | "unlocked" | "locked";
type ScopeFilter = "all" | "builtin" | "custom";

function amount(value: number): string {
  return value >= 10 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
}

export class AchievementBoard {
  private filter: StatusFilter = "all";
  private scope: ScopeFilter = "all";
  private readonly seen = new Set<string>();
  private initialized = false;

  constructor(private readonly plugin: SfcFlashcards) {}

  render(root: HTMLElement, animate = true): void {
    const rows = this.plugin.game.rows();
    const unlocked = rows.filter((row) => row.unlockAt);
    const facts = this.plugin.game.facts();
    const custom = this.plugin.game.customAchievements();
    const enabledCustom = custom.filter((item) => item.enabled);
    const points = achievementPoints(facts) + rows
      .filter((row) => row.custom && row.enabled && row.met)
      .reduce((sum, row) => sum + row.points, 0);
    const totalPoints = totalAchievementPoints() + enabledCustom.reduce((sum, item) => {
      const map: Record<string, number> = { bronze: 10, silver: 25, gold: 50, platinum: 100 };
      return sum + (map[item.tier] ?? 0);
    }, 0);

    const note = motionPausedNote(this.plugin.store.settings.motion);
    if (note) root.createDiv({ cls: "sfc-motion-note sfc-muted sfc-small", text: note });

    const hero = root.createDiv({ cls: "sfc-panel sfc-ach-hero" });
    hero.appendChild(ringSvg({
      size: 78,
      stroke: 6,
      ratio: rows.length ? unlocked.length / rows.length : 0,
      center: unlocked.length + "/" + rows.length,
      caption: "已解锁成就 " + unlocked.length + " / " + rows.length,
    }));
    const body = hero.createDiv({ cls: "sfc-ach-hero-body" });
    const pointsLine = body.createDiv({ cls: "sfc-ach-points" });
    if (animate && points > 0) {
      animateNumber(pointsLine, points, { prefix: "成就点 ", suffix: " / " + totalPoints });
    } else {
      pointsLine.setText("成就点 " + points + " / " + totalPoints);
    }
    body.createDiv({
      cls: "sfc-muted sfc-small",
      text: "当前段位 " + facts.rankTitle + " · 已巩固 " + facts.consolidation.toFixed(1) + " 天 · 成就点只衡量收集进度，不按每次答题发放。",
    });
    const heroActions = body.createDiv({ cls: "sfc-actions" });
    const create = heroActions.createEl("button", { cls: "sfc-btn sfc-primary sfc-small", text: "自定义成就" });
    create.onclick = () => new AchievementEditorModal(this.plugin).open();

    const rankRow = hero.createDiv({ cls: "sfc-rank-row" });
    const rankBadges: HTMLElement[] = [];
    RANKS.forEach((rank, index) => {
      const unlockedRank = index <= facts.rankIndex;
      const badge = rankRow.createDiv({
        cls: "sfc-rank-badge" + (unlockedRank ? " is-done" : " is-locked") + (index === facts.rankIndex ? " is-current" : ""),
      });
      const glyph = badge.createDiv({ cls: "sfc-rank-icon" });
      setIcon(glyph, RANK_ICONS[index] ?? "star");
      badge.createDiv({ cls: "sfc-rank-name", text: rank.title });
      badge.createDiv({ cls: "sfc-muted sfc-small", text: rank.at + " 天" });
      setTip(badge, {
        title: rank.title,
        subtitle: index === facts.rankIndex ? "当前段位" : unlockedRank ? "已达成" : "未达成",
        rows: [
          { label: "门槛", value: rank.at + " 天稳定度" },
          { label: "当前", value: facts.consolidation.toFixed(1) + " 天" },
        ],
      });
      rankBadges.push(badge);
    });

    const filterBar = root.createDiv({ cls: "sfc-ach-filterbar" });
    const scopeRow = filterBar.createDiv({ cls: "sfc-seg sfc-ach-filters" });
    const builtinCount = rows.filter((row) => !row.custom).length;
    const scopeRows: [ScopeFilter, string, number][] = [
      ["all", "全部", rows.length],
      ["builtin", "内置", builtinCount],
      ["custom", "自定义", rows.length - builtinCount],
    ];
    for (const [key, label, count] of scopeRows) {
      const button = scopeRow.createEl("button", {
        cls: "sfc-btn sfc-small" + (this.scope === key ? " is-active" : ""),
        text: label + " " + count,
      });
      button.onclick = () => {
        this.scope = key;
        this.render(root, true);
      };
    }
    const statusRow = filterBar.createDiv({ cls: "sfc-seg sfc-ach-filters" });
    const statusRows: [StatusFilter, string, number][] = [
      ["all", "全部", rows.length],
      ["unlocked", "已解锁", unlocked.length],
      ["locked", "未解锁", rows.length - unlocked.length],
    ];
    for (const [key, label, count] of statusRows) {
      const button = statusRow.createEl("button", {
        cls: "sfc-btn sfc-small" + (this.filter === key ? " is-active" : ""),
        text: label + " " + count,
      });
      button.onclick = () => {
        this.filter = key;
        this.render(root, true);
      };
    }

    const visible = rows.filter((row) => {
      if (this.scope === "builtin" && row.custom) return false;
      if (this.scope === "custom" && !row.custom) return false;
      if (this.filter === "unlocked") return !!row.unlockAt;
      if (this.filter === "locked") return !row.unlockAt;
      return true;
    });
    const sorted = [...visible].sort((a, b) => {
      if (!!a.enabled === !!b.enabled) {
        // enabled first, then category, then locked last
      } else if (!a.enabled) return 1;
      else if (!b.enabled) return -1;
      return CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || (a.unlockAt ? 0 : 1) - (b.unlockAt ? 0 : 1);
    });

    const grid = root.createDiv({ cls: "sfc-ach-grid" });
    const cards: HTMLElement[] = [];
    const fills: { element: HTMLElement; ratio: number }[] = [];
    for (const row of sorted) {
      const card = grid.createDiv({
        cls: "sfc-ach-card is-tier-" + row.tier + " " + (row.unlockAt ? "is-unlocked" : "is-locked") +
          (row.enabled === false ? " is-off" : "") + (row.custom ? " is-custom" : ""),
      });
      const fresh = !!row.unlockAt && this.initialized && !this.seen.has(row.id);
      if (fresh) card.addClass("is-new");
      if (row.unlockAt) this.seen.add(row.id);

      const iconWrap = card.createDiv({ cls: "sfc-ach-icon" });
      setIcon(iconWrap, row.icon);
      if (!row.unlockAt) {
        const lock = iconWrap.createSpan({ cls: "sfc-lock" });
        setIcon(lock, "lock");
      }
      const meta = card.createDiv({ cls: "sfc-ach-meta" });
      meta.createSpan({ cls: "sfc-ach-tier", text: TIER_NAMES[row.tier] ?? row.tier });
      meta.createSpan({ cls: "sfc-muted sfc-small", text: row.points + " 点" });
      if (row.custom) {
        meta.createSpan({ cls: "sfc-ach-custom-badge", text: "自定义" });
        if (row.enabled === false) meta.createSpan({ cls: "sfc-muted sfc-small", text: "已停用" });
      }
      card.createDiv({ cls: "sfc-ach-name", text: row.name });
      card.createDiv({ cls: "sfc-muted sfc-ach-desc", text: row.description || row.condition || "" });
      if (row.condition) card.createDiv({ cls: "sfc-ach-condition sfc-small", text: row.condition });

      const ratio = row.progress.target > 0 ? Math.min(1, row.progress.current / row.progress.target) : 0;
      const progress = card.createDiv({ cls: "sfc-ach-progress" });
      const fill = progress.createDiv({ cls: "sfc-ach-progress-fill" });
      fill.style.setProperty("--sfc-value", String(ratio));
      fill.style.width = (ratio * 100).toFixed(1) + "%";
      fills.push({ element: fill, ratio });
      card.createDiv({
        cls: "sfc-muted sfc-small",
        text: row.unlockAt
          ? "已解锁 · " + row.unlockAt.slice(0, 10)
          : "进度 " + amount(row.progress.current) + " / " + amount(row.progress.target),
      });

      if (row.custom) {
        const edit = card.createEl("button", { cls: "sfc-btn sfc-small sfc-ach-edit", text: "编辑" });
        edit.onclick = (event) => {
          event.stopPropagation();
          new AchievementEditorModal(this.plugin, row.id).open();
        };
      }
      setTip(card, {
        title: row.name,
        subtitle: (row.custom ? "自定义 · " : "内置 · ") + (TIER_NAMES[row.tier] ?? row.tier),
        rows: [
          { label: "条件", value: row.condition ?? row.description },
          { label: "当前", value: amount(row.progress.current) + " / " + amount(row.progress.target) },
          { label: "解锁", value: row.unlockAt ? row.unlockAt.slice(0, 10) : "未解锁" },
        ],
        note: row.unlockAt ? "解锁记录不会因指标回落而撤销" : undefined,
      });

      cards.push(card);
      if (fresh && animate) {
        card.animate(
          [{ filter: "brightness(1.5)" }, { filter: "brightness(1)" }],
          { duration: 900, delay: 420, easing: "ease-out", fill: "none" },
        );
      }
    }
    this.initialized = true;
    if (!sorted.length) {
      const empty = root.createDiv({ cls: "sfc-panel sfc-muted sfc-small" });
      empty.createDiv({ text: this.scope === "custom" ? "还没有自定义成就。把你的目标写成一条规则，例如「连续复习 ≥ 7 天」。" : "这个筛选下还没有成就。" });
      if (this.scope === "custom") {
        const button = empty.createEl("button", { cls: "sfc-btn sfc-primary sfc-small", text: "新建自定义成就" });
        button.onclick = () => new AchievementEditorModal(this.plugin).open();
      }
    }

    if (animate) {
      drawRing(hero.querySelector<SVGElement>(".sfc-ring-arc"));
      enterAll(rankBadges, { step: 34, distance: 6 });
      enterAll(cards, { step: 42, delay: 90 });
      fills.forEach((fill, index) => animateWidth(fill.element, fill.ratio, 160 + index * 40));
    }
  }
}
