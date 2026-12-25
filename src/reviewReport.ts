/**
 * The weekly review note: one period turned into a note the user can act on.
 *
 * The page and the note share one computation, so a number on screen and a
 * number in the file can never disagree. Only the framing differs: the note
 * also carries the lines the hand-kept dashboard appends by hand, so the
 * generated file slots into the existing routine instead of replacing it.
 */
import { App, TFile, normalizePath } from "obsidian";
import type SfcFlashcards from "./main";
import type { Card } from "../sdk/src/types";
import { dayOfInstant } from "../sdk/src/clock";
import type { MasteryLevel } from "../sdk/src/mastery";
import { levelLabel } from "../sdk/src/mastery";
import { buildPeriodReport, type PeriodPreset, type PeriodReport } from "../sdk/src/period";
import { REASON_ADVICE, REASON_LABEL, type ReasonCode } from "../sdk/src/reasons";
import { buildSkillTree, type SkillTree } from "../sdk/src/skills";

export const DEFAULT_REVIEW_FOLDER = "13天冲刺/_复盘";

export interface ReviewContext {
  report: PeriodReport;
  tree: SkillTree;
  cardsById: Map<string, Card>;
}

/** The one place the page and the note get their numbers from. */
export function buildReviewContext(plugin: SfcFlashcards, preset: PeriodPreset): ReviewContext {
  const store = plugin.store;
  const settings = store.settings;
  const cards = store.allCards;
  const reviews = store.reviews;
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const tree = buildSkillTree(cards, store.cardLists);
  const firstDay = reviews.find((entry) => !entry.undone)?.day ?? null;
  const report = buildPeriodReport({
    nodes: tree.nodes,
    cardOf: (id) => cardsById.get(id),
    reviews,
    reasons: store.reasons,
    preset,
    today: dayOfInstant(Date.now()),
    firstAnswerDay: firstDay,
    minSample: settings.reviewMinSample,
  });
  return { report, tree, cardsById };
}

function pct(value: number): string {
  return Math.round(value * 100) + "%";
}

function levelText(level: MasteryLevel): string {
  return levelLabel(level);
}

/** What to actually do about one weak group, from its diagnosis first. */
function actionFor(diagnosis: string | undefined, topReason: string | null, belowLine: boolean): string {
  switch (diagnosis) {
    case "D1":
      return "补卡 + 重读：先看这一组的讲解卡，再练基础组 4 张，先求对不求快。";
    case "D2":
      return "审题练习：每组开始前 10 秒先写下「这题考什么」，再动笔。";
    case "D3":
      return "限时：按目标时间练 2 轮，先准后快。";
    case "D4":
      return "换变式：同类题换题面重做，不回看原题。";
    default:
      break;
  }
  if (belowLine) return "重练基础组：先做 4 张基础卡，再回到整组。";
  if (topReason === "T") return REASON_ADVICE.T;
  if (topReason === "K") return REASON_ADVICE.K;
  if (topReason === "M") return REASON_ADVICE.M;
  if (topReason === "C") return REASON_ADVICE.C;
  if (topReason === "R") return REASON_ADVICE.R;
  return "保持：这一组已在线以上，可以加新组。";
}

/** The note body, with its frontmatter, ready to write. */
export function reviewMarkdown(context: ReviewContext, passLine: number): string {
  const { report } = context;
  const totals = report.totals;
  const measured = report.nodes.filter((node) => node.level !== "insufficient");
  const passing = measured.filter((node) => node.score >= passLine);
  const lines: string[] = [];

  lines.push("---");
  lines.push(`date: ${report.range.toDay}`);
  lines.push(`period: ${report.range.fromDay} → ${report.range.toDay}（${report.range.days} 天）`);
  lines.push(`answers: ${totals.answers}`);
  lines.push(`accuracy: ${pct(totals.accuracy)}`);
  lines.push(`overtime: ${pct(totals.overtimeRate)}`);
  lines.push(`labelled: ${totals.labelled}`);
  lines.push(`generated: ${new Date().toISOString()}`);
  lines.push("---");
  lines.push("");
  lines.push(`# 周复盘 · ${report.range.toDay}`);
  lines.push("");
  lines.push("> 由 sfc-flashcards 生成。相关笔记：[[02_能力仪表盘]] · [[03_每日训练记录]] · [[04_错因台账]]");
  lines.push("");

  lines.push("## 一、概览");
  lines.push("");
  lines.push(`- 答题 ${totals.answers} 次，覆盖 ${totals.cards} 张卡，活跃 ${totals.activeDays} 天，累计约 ${totals.minutes} 分钟`);
  lines.push(`- 正确率 ${pct(totals.accuracy)}（达标线 ${passLine}）· 超时率 ${pct(totals.overtimeRate)} · 错因标注率 ${pct(totals.reasonCoverage)}`);
  lines.push("");

  lines.push("## 二、结果：按训练组");
  lines.push("");
  if (!measured.length) {
    lines.push("本周期还没有任何训练组攒够样本，先按老办法记录，下周再看。");
  } else {
    lines.push("| 训练组 | 模块 | 掌握度 | 等级 | 次数 | 正确率 | 超时率 | 主错因 |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const node of measured.slice(0, 12)) {
      lines.push(
        `| ${node.label} | ${node.module} | ${node.score} | ${levelText(node.level)} | ${node.attempts} | ${pct(node.accuracy)} | ${pct(node.overtimeRate)} | ${node.topReason ? REASON_LABEL[node.topReason as ReasonCode] ?? node.topReason : "—"} |`,
      );
    }
    if (measured.length > 12) lines.push(`| 另有 ${measured.length - 12} 组 |  |  |  |  |  |  |  |`);
    lines.push("");
    lines.push(`达标组 ${passing.length}/${measured.length}（及格线 ${passLine}）。`);
  }
  lines.push("");

  lines.push("## 三、诊断");
  lines.push("");
  if (report.weakest.length) {
    lines.push("最该补的 5 个点：");
    lines.push("");
    report.weakest.forEach((gap, index) => {
      const node = report.nodes.find((item) => item.nodeId === gap.nodeId);
      const codes = gap.codes.length ? gap.codes.map((code) => REASON_LABEL[code as ReasonCode] ?? code).join(" / ") : "还没标错因";
      lines.push(
        `${index + 1}. **${gap.label}**（${gap.score} · ${node ? levelText(node.level) : "样本不足"}）— 错因：${codes}；次数：${gap.attempts}`,
      );
    });
  } else {
    lines.push("没有明显的薄弱组。");
  }
  lines.push("");
  if (report.habit) {
    lines.push(`跨模块习惯：${report.habit.title} — ${report.habit.detail}`);
    lines.push("");
  }

  lines.push("## 四、下周动作");
  lines.push("");
  if (report.weakest.length) {
    for (const gap of report.weakest) {
      const node = report.nodes.find((item) => item.nodeId === gap.nodeId);
      const diagnosis = node?.diagnoses[0]?.code;
      const belowLine = (node?.score ?? 100) < passLine;
      lines.push(`- [ ] **${gap.label}**：${actionFor(diagnosis, node?.topReason ?? null, belowLine)}`);
    }
    const uncovered = totals.answers - totals.labelled;
    if (uncovered > 5) {
      lines.push(`- [ ] 给错题补错因：本周期还有 ${uncovered} 次错答没标原因，标注越全，下周的定位越准。`);
    }
  } else {
    lines.push("- [ ] 保持当前节奏，按计划推进下一批训练组。");
  }
  lines.push("");

  lines.push("## 五、粘贴回记录");
  lines.push("");
  lines.push("把下面一行贴进 [[03_每日训练记录]] 的当日行：");
  lines.push("");
  const groupText = report.sessions.length
    ? report.sessions.map((session) => session.label).slice(0, 4).join("、")
    : report.nodes.slice(0, 3).map((node) => node.label).join("、") || "—";
  const reasonText = report.reasons
    .slice(0, 5)
    .map((item) => `${item.code}${item.count}`)
    .join(" ");
  const nextThing = report.weakest[0] ? `补${report.weakest[0].label}` : "按计划推进";
  lines.push(
    `| ${report.range.toDay} | ${groupText} | ${totals.minutes}m | ${pct(totals.accuracy)} | ${totals.wrong} | ${reasonText || "—"} | ${nextThing} |`,
  );
  lines.push("");

  return lines.join("\n");
}

async function ensureFolder(app: App, folder: string): Promise<void> {
  const target = normalizePath(folder);
  if (!target) return;
  const parts = target.split("/");
  let soFar = "";
  for (const part of parts) {
    soFar = soFar ? `${soFar}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(soFar)) {
      await app.vault.createFolder(soFar);
    }
  }
}

/**
 * Write the note, or append a re-generation section when it already exists.
 *
 * Overwriting would erase whatever the user wrote under the generated part;
 * appending keeps both the earlier run and its successor visible, which is what
 * a review note is for.
 */
export async function writeReviewNote(
  app: App,
  folder: string,
  report: PeriodReport,
  markdown: string,
): Promise<TFile> {
  const dir = (folder.trim() || DEFAULT_REVIEW_FOLDER).replace(/\/+$/, "");
  await ensureFolder(app, dir);
  const path = normalizePath(`${dir}/${report.range.toDay}_周复盘.md`);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) {
    const before = await app.vault.read(existing);
    const stamp = new Date().toISOString().slice(11, 16);
    await app.vault.modify(existing, `${before}\n\n## 重新生成 ${stamp}\n\n${markdown}`);
    return existing;
  }
  return app.vault.create(path, markdown);
}
