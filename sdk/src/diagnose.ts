/**
 * Turn a measurement plus its reason labels into a named diagnosis.
 *
 * A score says "52". That is not actionable. The rules here name the shape --
 * a knowledge hole, a misread question type, a slow-but-accurate skill, a
 * reason that is getting worse -- and each one carries the numbers it fired on
 * so the UI can show its evidence instead of asking for trust.
 *
 * Pure: nodes, measurements and labels in, diagnoses out.
 */
import type { NodeMastery } from "./mastery";
import { MIN_MASTERY_SAMPLE } from "./mastery";
import type { ReasonCode, ReasonEntry } from "./reasons";
import { tallyReasons } from "./reasons";

export type DiagnosisCode = "D1" | "D2" | "D3" | "D4" | "G1";

export interface Diagnosis {
  code: DiagnosisCode;
  nodeId: string;
  title: string;
  detail: string;
  /** Higher means fix this first. */
  weight: number;
}

export interface DiagnoseOptions {
  /** Accuracy of the whole module, the baseline a node is compared against. */
  moduleAccuracy: number;
  /** Reasons from the previous period, for the worsening rule. */
  previousReasons?: readonly ReasonEntry[];
}

function share(entries: readonly ReasonEntry[], code: string): number {
  const tally = tallyReasons(entries);
  const total = tally.reduce((sum, row) => sum + row.count, 0);
  if (total === 0) return 0;
  const row = tally.find((item) => item.code === code);
  return row ? row.count / total : 0;
}

function count(entries: readonly ReasonEntry[], code: string): number {
  return entries.filter((entry) => entry.code === code).length;
}

/**
 * Diagnose one node.
 *
 * Every rule states its threshold in the detail text. A rule that cannot be
 * checked because the sample is too small says nothing rather than guessing --
 * "nowhere near enough answers" is a legitimate dashboard state.
 */
export function diagnoseNode(
  mastery: NodeMastery,
  reasons: readonly ReasonEntry[],
  options: DiagnoseOptions,
): Diagnosis[] {
  const found: Diagnosis[] = [];
  const n = mastery.attempts;
  const gap = Math.max(0, options.moduleAccuracy - mastery.accuracy);

  if (n >= 6 && gap >= 0.15 && share(reasons, "K") >= 0.5) {
    found.push({
      code: "D1",
      nodeId: mastery.nodeId,
      title: "知识空白",
      detail:
        "正确率 " +
        Math.round(mastery.accuracy * 100) +
        "%，比本模块低 " +
        Math.round(gap * 100) +
        " 个百分点；错因里 " +
        Math.round(share(reasons, "K") * 100) +
        "% 是知识缺口。先把这一组重学一遍，再补 2 张卡。",
      weight: gap * 1.2 + 0.3,
    });
  }

  if (n >= 6 && share(reasons, "M") >= 0.4) {
    found.push({
      code: "D2",
      nodeId: mastery.nodeId,
      title: "读不出考点",
      detail:
        "错因里 " +
        Math.round(share(reasons, "M") * 100) +
        "% 是方法选错或没看出考什么。正面加一行「看到 X 就想 Y」，再按识别标志刷 6 题。",
      weight: 1.2 * share(reasons, "M"),
    });
  }

  if (mastery.accuracy >= 0.6 && mastery.overtimeRate >= 0.4) {
    found.push({
      code: "D3",
      nodeId: mastery.nodeId,
      title: "会做但慢",
      detail:
        "正确率 " +
        Math.round(mastery.accuracy * 100) +
        "%，但 " +
        Math.round(mastery.overtimeRate * 100) +
        "% 的作答超过目标时间。先降速求准，再按目标时间做基础组各 4 张。",
      weight: 0.8 * mastery.overtimeRate,
    });
  }

  if (options.previousReasons) {
    const codes: ReasonCode[] = ["K", "M", "C", "R", "T"];
    for (const code of codes) {
      const nowShare = share(reasons, code);
      const prevShare = share(options.previousReasons, code);
      if (nowShare - prevShare >= 0.2 && count(reasons, code) >= 3) {
        found.push({
          code: "D4",
          nodeId: mastery.nodeId,
          title: "错因在变多",
          detail:
            "「" +
            code +
            "」占比从 " +
            Math.round(prevShare * 100) +
            "% 升到 " +
            Math.round(nowShare * 100) +
            "%。下一段先做这一类，别加新卡。",
          weight: 1.0 + (nowShare - prevShare),
        });
      }
    }
  }

  return found;
}

/**
 * The same habit showing up in several unrelated skills.
 *
 * When the spread between a module's best and worst node is below 0.10 there is
 * no weak skill to blame -- the answer is a general habit (checking the
 * question, writing the step down) rather than more of one topic.
 */
export function globalHabit(
  nodes: readonly NodeMastery[],
  reasons: readonly ReasonEntry[],
): Diagnosis | null {
  const measured = nodes.filter((node) => node.attempts >= MIN_MASTERY_SAMPLE);
  if (measured.length < 3) return null;
  const scores = measured.map((node) => node.score);
  const spread = (Math.max(...scores) - Math.min(...scores)) / 100;
  if (spread >= 0.1) return null;
  const tally = tallyReasons(reasons);
  const top = tally[0];
  if (!top) return null;
  return {
    code: "G1",
    nodeId: "*",
    title: "这是全局习惯，不是某个知识点",
    detail:
      "各知识点掌握度极差只有 " +
      Math.round(spread * 100) +
      " 分，说明不是某一块特别弱；最大错因是「" +
      top.code +
      "」(" +
      Math.round(top.share * 100) +
      "%)。先改答题流程，而不是加练某个模块。",
    weight: 0.5 + top.share,
  };
}

export interface GapRow {
  nodeId: string;
  label: string;
  module: string;
  score: number;
  attempts: number;
  weight: number;
  codes: string[];
}

/**
 * The five nodes to work on next.
 *
 * Weight is gap x log(sample) x reason severity, so a 90%-wrong node glimpsed
 * twice does not outrank an 55%-wrong node with thirty answers.
 */
export function topGaps(
  nodes: readonly NodeMastery[],
  diagnoses: readonly Diagnosis[],
  limit = 5,
): GapRow[] {
  const byNode = new Map<string, Diagnosis[]>();
  for (const item of diagnoses) {
    if (item.code === "G1") continue;
    if (!byNode.has(item.nodeId)) byNode.set(item.nodeId, []);
    (byNode.get(item.nodeId) as Diagnosis[]).push(item);
  }
  const rows = nodes
    .filter((node) => node.attempts > 0)
    .map((node) => {
      const items = byNode.get(node.nodeId) ?? [];
      const reasonBoost = items.reduce((max, item) => Math.max(max, item.weight), 0);
      const gap = Math.max(0.05, (100 - node.score) / 100);
      return {
        nodeId: node.nodeId,
        label: node.label,
        module: node.module,
        score: node.score,
        attempts: node.attempts,
        weight: (gap + reasonBoost) * Math.log(1 + node.attempts),
        codes: [...new Set(items.map((item) => item.code))],
      };
    })
    .sort((a, b) => b.weight - a.weight);
  return rows.slice(0, limit);
}
