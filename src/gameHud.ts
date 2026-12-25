/**
 * DOM for the cognitive-domain layer: the expedition card, the in-session
 * readings, the consolidation pulse and the end-of-session report.
 *
 * Pure renderers: they take computed values and never read the store.
 */
import type { DomainNode } from "../sdk/src/domain";
import { ringSvg } from "./charts";
import type { GameSnapshot, SessionReport } from "./gameRuntime";

export interface LiveReadings {
  node: DomainNode | null;
  deltaS: number;
  reviews: number;
  accuracy: number;
  challengeRetention: number;
  deck: string;
}

const STATUS_TEXT: Record<string, string> = {
  fog: "迷雾",
  exploring: "探索中",
  solid: "稳固",
  autonomous: "自治",
};

export function statusText(status: string): string {
  return STATUS_TEXT[status] ?? status;
}

function percent(value: number): string {
  return Math.round(Math.max(0, Math.min(1, value)) * 100) + "%";
}

/** The day's expedition: where to go, how many cards, what line to hold. */
export function renderExpeditionCard(parent: HTMLElement, snap: GameSnapshot): void {
  const card = parent.createDiv({ cls: "sfc-panel sfc-expedition" });
  const head = card.createDiv({ cls: "sfc-expedition-head" });
  head.createSpan({ cls: "sfc-panel-title", text: "今日远征" });
  head.createSpan({ cls: "sfc-muted sfc-small", text: "目标 " + snap.plan.target + " 张" });
  card.createDiv({
    cls: "sfc-small",
    text: (snap.plan.node ? snap.plan.node.name : "待入库") + " · 挑战：留存率 ≥" + Math.round(snap.plan.challengeRetention * 100) + "%",
  });
  card.createDiv({ cls: "sfc-muted sfc-small", text: snap.plan.reason });
}

/** A bar whose fill is the current retention and whose tick is the challenge line. */
export function renderChallengeBar(parent: HTMLElement, accuracy: number, challenge: number, caption: string): void {
  const row = parent.createDiv({ cls: "sfc-challenge" });
  const track = row.createDiv({ cls: "sfc-challenge-track" });
  const fill = track.createDiv({ cls: "sfc-challenge-fill" });
  fill.style.setProperty("--sfc-value", String(Math.max(0, Math.min(1, accuracy))));
  const tick = track.createDiv({ cls: "sfc-challenge-tick" });
  tick.style.setProperty("--sfc-at", String(Math.max(0, Math.min(1, challenge))));
  row.createSpan({ cls: "sfc-muted sfc-small", text: caption });
}

/** The in-session readings: real FSRS values plus this session's consolidation. */
export function renderDomainHud(parent: HTMLElement, live: LiveReadings): void {
  const node = live.node;
  const box = parent.createDiv({ cls: "sfc-domain-hud" });
  const ring = ringSvg({
    size: 58,
    stroke: 6,
    ratio: node ? node.availability : 0,
    center: node ? percent(node.availability) : "—",
    caption: node ? node.deck + " 的可得性" : "还没有可读数",
  });
  ring.classList.add("sfc-hud-ring");
  box.appendChild(ring);
  const body = box.createDiv({ cls: "sfc-hud-body" });
  body.createDiv({
    cls: "sfc-hud-line",
    text:
      (node ? node.name ?? node.deck.split("::").slice(-1)[0] : "待入库") +
      " · 稳定度 " + (node ? node.stability.toFixed(1) + " 天" : "—") +
      " · 本次巩固 " + (live.deltaS > 0 ? "+" : "") + live.deltaS.toFixed(1) + " 天",
  });
  renderChallengeBar(
    body,
    live.accuracy,
    live.challengeRetention,
    live.reviews
      ? "本段 " + percent(live.accuracy) + " · 挑战 " + percent(live.challengeRetention)
      : "挑战线 " + percent(live.challengeRetention) + "：答几题后显示真实留存",
  );
  if (node && node.status === "autonomous") {
    box.createDiv({ cls: "sfc-domain-note", text: "已进入自治：稳定度 ≥30 天且没有到期卡，只需维护性复习。" });
  }
}

export function renderConsolidationPulse(parent: HTMLElement, delta: number, rating: number): void {
  const chip = parent.createDiv({ cls: "sfc-delta-chip is-pulse" });
  if (delta > 0) chip.addClass("is-good");
  else if (rating <= 2) chip.addClass("is-warn");
  chip.setText(
    delta > 0
      ? "稳定度 +" + delta.toFixed(1) + " 天"
      : rating <= 2
        ? "稳定度 −" + Math.abs(delta).toFixed(1) + " 天，已排入短期复习"
        : "稳定度持平",
  );
}

export function renderSessionReport(parent: HTMLElement, report: SessionReport): void {
  const box = parent.createDiv({ cls: "sfc-panel sfc-domain-report" });
  box.createDiv({ cls: "sfc-panel-title", text: "远征结算 · " + report.name });
  box.createDiv({ cls: "sfc-report-big", text: "本次巩固 +" + report.deltaS.toFixed(1) + " 天" });
  renderChallengeBar(
    box,
    report.accuracy,
    report.challengeRetention,
    "留存 " + percent(report.accuracy) + " · 挑战 " + percent(report.challengeRetention),
  );
  const stats = box.createDiv({ cls: "sfc-domain-stats" });
  const stat = (value: string, label: string): void => {
    const cell = stats.createDiv({ cls: "sfc-domain-stat" });
    cell.createSpan({ cls: "sfc-domain-stat-value", text: value });
    cell.createSpan({ cls: "sfc-domain-stat-label", text: label });
  };
  stat(String(report.reviews), "题量");
  stat(String(report.nodesImproved), "雾散节点");
  stat(report.minutes + " 分", "用时");
  box.createDiv({
    cls: "sfc-domain-note",
    text: report.met
      ? "达到挑战线：" + percent(report.challengeRetention) + "，这次远征成立。"
      : "挑战线是 " + percent(report.challengeRetention) + "%，这次是 " + percent(report.accuracy) + "。不扣分，下一次把范围缩小一点更稳。",
  });
}

/** One node tile for the narrow layout: ring, name, readings, entry button. */
export function renderNodeTile(parent: HTMLElement, node: DomainNode, mastery: number, onStart: () => void): void {
  const title = node.name ?? node.deck.split("::").slice(-1)[0];
  const tile = parent.createDiv({ cls: "sfc-node is-" + node.status });
  const ring = ringSvg({
    size: 40,
    stroke: 4,
    ratio: Math.min(1, node.stability / 30),
    center: node.status === "fog" ? "雾" : node.stability >= 10 ? node.stability.toFixed(0) : node.stability.toFixed(1),
    caption: node.deck,
  });
  tile.appendChild(ring);
  const body = tile.createDiv({ cls: "sfc-node-body" });
  body.createDiv({ cls: "sfc-node-title", text: title });
  body.createDiv({ cls: "sfc-node-status", text: statusText(node.status) });
  body.createDiv({
    cls: "sfc-muted sfc-small",
    text: "S " + node.stability.toFixed(1) + "d · R " + percent(node.availability) + " · 到期 " + node.dueCount + " · 掌握 " + percent(mastery),
  });
  if (node.sample < 8) body.createDiv({ cls: "sfc-node-note", text: "样本 " + node.sample + " 张，读数会抖" });
  const button = tile.createEl("button", { cls: "sfc-btn sfc-small", text: node.total ? "进入" : "待入库" });
  button.disabled = node.total === 0;
  button.onclick = onStart;
}
