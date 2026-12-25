/**
 * 学习计划（StudyPlan）：把「考什么、每天做多少、何时到」变成一份可校验的数据。
 *
 * 这个模块只做纯计算，不读时钟、不碰 Obsidian、不写文件：
 *
 * * normalizePlan 是唯一的入口，外部（AI 生成的 JSON、手写的 data.json、
 *   一次导入）都必须先经过它。它**不做宽松修补**：结构性字段一旦非法就返回
 *   null，让调用方决定是丢弃还是提示；只有可选的子对象缺省时才补默认值。
 * * validatePlan 只检查业务规则（里程碑与考试日是否落在计划的 horizon 内），
 *   格式问题在 normalize 阶段已经解决。两者分开，UI 才能区分「格式错了」和
 *   「日期不在范围内」。
 * * planProgress / milestonesOf 从复习日志派生进度。日志永远不被改写，
 *   所以撤销一条复习只需要把 undone 置位，统计会自然回到正确结果。
 *
 * 时间全部使用 YYYY-MM-DD 的「民用日」；复习时长按单题 180 秒封顶，
 * 这与 stats.ts 的 MAX_ANSWER_SECONDS 是同一个规则：一次离开标签页
 * 不应把「今天学了 12 分钟」变成「今天学了 9 小时」。
 */
import { addDays, daysBetween, eachDay, isDay } from "./clock";
import { MAX_ANSWER_SECONDS } from "./stats";
import type { ReviewEntry } from "./types";

/** 计划里的一条牌组目标。 */
export interface StudyPlanTarget {
  deck: string;
  newPerDay: number;
  reviewsPerDay: number;
  minutesPerDay: number;
}

/** 计划里的一个里程碑。value 的含义由 kind 决定，SDK 不解释它。 */
export interface StudyPlanMilestone {
  day: string;
  label: string;
  kind: "rank" | "node" | "goal" | "custom";
  value?: number;
}

/** 考试与每日投入。examDay/targetScore 为 null 表示没填。 */
export interface StudyPlanGoal {
  examDay: string | null;
  targetScore: number | null;
  dailyMinutes: number;
  notes: string;
}

export interface StudyPlan {
  version: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  createdBy: "agent" | "user";
  goal: StudyPlanGoal;
  horizon: { startDay: string; endDay: string };
  targets: StudyPlanTarget[];
  milestones: StudyPlanMilestone[];
  applyToQueue: boolean;
}

export interface PlanProgressDay {
  day: string;
  reviews: number;
  newCards: number;
  minutes: number;
  targetReviews: number;
  targetNewCards: number;
  targetMinutes: number;
  met: boolean;
}

export interface PlanProgress {
  days: PlanProgressDay[];
  metDays: number;
  totalDays: number;
  adherence: number;
  /** 累计完成 / 累计目标 高于 1 的幅度，0..1。 */
  ahead: number;
  /** 累计完成 / 累计目标 低于 1 的幅度，0..1。 */
  behind: number;
  /** 可为负；null 表示计划没有考试日。 */
  daysToExam: number | null;
}

/** 计划 horizon 的跨度上限（按 daysBetween 计）。 */
export const MAX_PLAN_HORIZON_DAYS = 730;
/** normalize 允许的每日新卡 / 复习上限。 */
export const MAX_DAILY_CARDS = 200;
/** 单日计划分钟数的上限。 */
export const MAX_DAILY_MINUTES = 1440;
/** 没有设置 dailyMinutes 时的默认值。 */
export const DEFAULT_DAILY_MINUTES = 30;

const MILESTONE_KINDS: readonly StudyPlanMilestone["kind"][] = ["rank", "node", "goal", "custom"];

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 非空字符串，去掉首尾空白；其他情况返回 null。 */
function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** 可解析的时间戳；保留原字符串（只去掉首尾空白），不偷偷改时区。 */
function cleanStamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !Number.isFinite(Date.parse(trimmed))) return null;
  return trimmed;
}

/**
 * 范围内的整数。
 *
 * 先按原始值判界，再四舍五入：1440.6 是非法输入（超过上限），而不是
 * 被悄悄压成 1440；2.4 则是「2.4 张卡」的一种写法，归一化成 2。
 * 这样既不会把明显越界的值洗干净，也不会因为浮点表示拒绝合理输入。
 */
function boundedInt(value: unknown, low: number, high: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < low || value > high) return null;
  return Math.round(value);
}

/** 解析 goal；缺省时给一个安全默认值，非法时返回 null。 */
function normalizeGoal(raw: unknown): StudyPlanGoal | null {
  if (raw === undefined || raw === null) {
    return { examDay: null, targetScore: null, dailyMinutes: DEFAULT_DAILY_MINUTES, notes: "" };
  }
  if (!isRecord(raw)) return null;

  let examDay: string | null = null;
  if (raw.examDay !== undefined && raw.examDay !== null) {
    if (typeof raw.examDay !== "string" || !isDay(raw.examDay.trim())) return null;
    examDay = raw.examDay.trim();
  }

  let targetScore: number | null = null;
  if (raw.targetScore !== undefined && raw.targetScore !== null) {
    if (typeof raw.targetScore !== "number" || !Number.isFinite(raw.targetScore)) return null;
    if (raw.targetScore < 0 || raw.targetScore > 100) return null;
    targetScore = raw.targetScore;
  }

  let dailyMinutes = DEFAULT_DAILY_MINUTES;
  if (raw.dailyMinutes !== undefined && raw.dailyMinutes !== null) {
    const parsed = boundedInt(raw.dailyMinutes, 1, MAX_DAILY_MINUTES);
    if (parsed === null) return null;
    dailyMinutes = parsed;
  }

  let notes = "";
  if (raw.notes !== undefined && raw.notes !== null) {
    if (typeof raw.notes !== "string") return null;
    notes = raw.notes.trim();
  }

  return { examDay, targetScore, dailyMinutes, notes };
}

/** 解析 targets；重复 deck 保留第一次出现的条目。 */
function normalizeTargets(raw: unknown): StudyPlanTarget[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: StudyPlanTarget[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const deck = cleanText(item.deck);
    if (!deck) return null;
    const newPerDay = boundedInt(item.newPerDay, 0, MAX_DAILY_CARDS);
    const reviewsPerDay = boundedInt(item.reviewsPerDay, 0, MAX_DAILY_CARDS);
    const minutesPerDay = boundedInt(item.minutesPerDay, 0, MAX_DAILY_MINUTES);
    if (newPerDay === null || reviewsPerDay === null || minutesPerDay === null) return null;
    // 同一个牌组被写了两遍时，以第一条为准：后一条往往是 AI 的重复输出，
    // 而不是用户改过的新目标，静默取后者会让「求和」翻倍。
    if (seen.has(deck)) continue;
    seen.add(deck);
    out.push({ deck, newPerDay, reviewsPerDay, minutesPerDay });
  }
  return out;
}

/** 解析 milestones；不排序（milestonesOf 才负责给调用方排序副本）。 */
function normalizeMilestones(raw: unknown): StudyPlanMilestone[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const out: StudyPlanMilestone[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const day = typeof item.day === "string" ? item.day.trim() : "";
    if (!isDay(day)) return null;
    const label = cleanText(item.label);
    if (!label) return null;
    const kind = item.kind;
    if (typeof kind !== "string" || !MILESTONE_KINDS.includes(kind as StudyPlanMilestone["kind"])) return null;
    if (item.value !== undefined && item.value !== null) {
      if (typeof item.value !== "number" || !Number.isFinite(item.value)) return null;
      out.push({ day, label, kind: kind as StudyPlanMilestone["kind"], value: item.value });
    } else {
      out.push({ day, label, kind: kind as StudyPlanMilestone["kind"] });
    }
  }
  return out;
}

/**
 * 严格归一化一份计划。
 *
 * 「严格」的边界：
 * * version 必须恰好是 1；
 * * id/title 去掉空白后不能为空；
 * * 两个时间戳必须可解析（保留原字符串）；
 * * horizon 的两端必须是真实存在的民用日，endDay >= startDay，跨度 <= 730；
 * * targets / milestones 里任何一项非法都会让整份计划失败，而不是悄悄丢掉
 *   那一条 —— 丢一条目标会让每日目标变小，用户看到的进度会凭空变好。
 *
 * 返回的对象只含白名单字段，未知字段在这里被丢弃，因此它可以安全地写回磁盘。
 */
export function normalizePlan(input: unknown): StudyPlan | null {
  if (!isRecord(input)) return null;
  if (input.version !== 1) return null;

  const id = cleanText(input.id);
  const title = cleanText(input.title);
  if (!id || !title) return null;

  const createdAt = cleanStamp(input.createdAt);
  const updatedAt = cleanStamp(input.updatedAt);
  if (!createdAt || !updatedAt) return null;

  let createdBy: StudyPlan["createdBy"] = "user";
  if (input.createdBy !== undefined) {
    if (input.createdBy !== "agent" && input.createdBy !== "user") return null;
    createdBy = input.createdBy;
  }

  if (!isRecord(input.horizon)) return null;
  const startDay = cleanText(input.horizon.startDay);
  const endDay = cleanText(input.horizon.endDay);
  if (!startDay || !endDay || !isDay(startDay) || !isDay(endDay)) return null;
  const span = daysBetween(startDay, endDay);
  if (span < 0 || span > MAX_PLAN_HORIZON_DAYS) return null;

  const goal = normalizeGoal(input.goal);
  if (!goal) return null;
  const targets = normalizeTargets(input.targets);
  if (!targets) return null;
  const milestones = normalizeMilestones(input.milestones);
  if (!milestones) return null;

  // applyToQueue 必须显式是布尔值；只有完全缺省才按 false 处理。
  if (input.applyToQueue !== undefined && typeof input.applyToQueue !== "boolean") return null;
  const applyToQueue = input.applyToQueue === true;

  return {
    version: 1,
    id,
    title,
    createdAt,
    updatedAt,
    createdBy,
    goal,
    horizon: { startDay, endDay },
    targets,
    milestones,
    applyToQueue,
  };
}

/**
 * 业务规则检查：返回中文问题列表，空数组表示可以保存。
 *
 * 这里只做 normalize 之后才成立的检查：
 * * 里程碑必须落在 horizon 内，否则计划会记录一个永远不会到来的日子；
 * * 考试日若填写，也必须在 horizon 内 —— 考试日早于开始日或晚于结束日
 *   都说明这份计划是错配的，而不是「考试在计划之外」。
 */
export function validatePlan(plan: StudyPlan): string[] {
  if (!plan || !plan.horizon) return ["计划缺少时间范围"];
  const { startDay, endDay } = plan.horizon;
  if (!isDay(startDay) || !isDay(endDay)) return ["计划起止日期无效"];

  const problems: string[] = [];
  for (const milestone of plan.milestones ?? []) {
    if (!isDay(milestone.day) || milestone.day < startDay || milestone.day > endDay) {
      problems.push("里程碑「" + milestone.label + "」不在计划范围内（" + milestone.day + "）");
    }
  }

  const examDay = plan.goal?.examDay ?? null;
  if (examDay !== null) {
    if (!isDay(examDay)) {
      problems.push("考试日期格式无效");
    } else if (examDay < startDay || examDay > endDay) {
      problems.push("考试日 " + examDay + " 不在计划范围内");
    }
  }
  return problems;
}

function sumTargets(plan: StudyPlan): { reviews: number; newCards: number; minutes: number } {
  let reviews = 0;
  let newCards = 0;
  let minutes = 0;
  for (const target of Array.isArray(plan.targets) ? plan.targets : []) {
    reviews += target.reviewsPerDay;
    newCards += target.newPerDay;
    minutes += target.minutesPerDay;
  }
  return { reviews, newCards, minutes };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function emptyProgress(): PlanProgress {
  return { days: [], metDays: 0, totalDays: 0, adherence: 0, ahead: 0, behind: 0, daysToExam: null };
}

/**
 * 按 horizon 逐日统计进度（最多 730 天）。
 *
 * * 复习日志按 day 落进对应日期；undone/practice 被排除。
 * * 每日目标 = 所有 targets 的对应字段求和；没有 target 的牌组不额外扣分。
 * * met 要求当天有目标且复习数、新卡数都达标。没有任何目标的日子不算
 *   「达成」—— 否则一份空计划会自动得到 100% 的坚持率，这个数字就没有意义。
 * * ahead/behind 只统计到 today 为止的累计值。目标是按天累加的，拿今天的
 *   完成量去和整段 horizon 的目标比会永远显示「落后」，所以这里和「截至
 *   今天的目标」比：ratio = 完成 / 目标，ahead = max(0, ratio-1)，
 *   behind = max(0, 1-ratio)，两者都被夹在 0..1。
 * * 新卡目标的单位是「张」，复习目标的单位是「次」；日志里的每一条记录
 *   都是一次作答，所以累计完成用 reviews（它已经包含新卡作答），累计目标
 *   用 reviewsPerDay + newPerDay 的和。
 */
export function planProgress(
  plan: StudyPlan,
  reviews: readonly ReviewEntry[],
  today: string,
): PlanProgress {
  if (!plan || !plan.horizon || !isDay(today)) return emptyProgress();
  const { startDay, endDay } = plan.horizon;
  if (!isDay(startDay) || !isDay(endDay) || endDay < startDay) return emptyProgress();

  // 即使调用方绕过 normalize 传进一份超长计划，也不会生成百万个日期。
  const lastDay = addDays(startDay, Math.min(daysBetween(startDay, endDay) + 1, MAX_PLAN_HORIZON_DAYS) - 1);
  const target = sumTargets(plan);

  const buckets = new Map<string, { reviews: number; newCards: number; seconds: number }>();
  for (const entry of reviews ?? []) {
    if (!entry || entry.undone || entry.practice) continue;
    if (!isDay(entry.day) || entry.day < startDay || entry.day > lastDay) continue;
    const bucket = buckets.get(entry.day) ?? { reviews: 0, newCards: 0, seconds: 0 };
    bucket.reviews += 1;
    if (entry.stateBefore === "new") bucket.newCards += 1;
    const ms = Number(entry.durationMs);
    if (Number.isFinite(ms)) {
      // 单题封顶 180 秒，负时长按 0 处理；和统计面板同一套规则。
      bucket.seconds += Math.min(MAX_ANSWER_SECONDS, Math.max(0, ms / 1000));
    }
    buckets.set(entry.day, bucket);
  }

  const hasTarget = target.reviews > 0 || target.newCards > 0;
  const days: PlanProgressDay[] = [];
  for (const day of eachDay(startDay, lastDay)) {
    const bucket = buckets.get(day);
    const dayReviews = bucket?.reviews ?? 0;
    const dayNew = bucket?.newCards ?? 0;
    const seconds = bucket?.seconds ?? 0;
    days.push({
      day,
      reviews: dayReviews,
      newCards: dayNew,
      minutes: Math.round((seconds / 60) * 10) / 10,
      targetReviews: target.reviews,
      targetNewCards: target.newCards,
      targetMinutes: target.minutes,
      met: hasTarget && dayReviews >= target.reviews && dayNew >= target.newCards,
    });
  }

  const metDays = days.filter((row) => row.met).length;
  const totalDays = days.length;

  let doneToDate = 0;
  let targetToDate = 0;
  for (const row of days) {
    if (row.day > today) break;
    doneToDate += row.reviews;
    targetToDate += row.targetReviews + row.targetNewCards;
  }
  let ahead = 0;
  let behind = 0;
  if (targetToDate > 0) {
    const ratio = doneToDate / targetToDate;
    ahead = clamp01(ratio - 1);
    behind = clamp01(1 - ratio);
  }

  const examDay = plan.goal?.examDay ?? null;
  const daysToExam = examDay && isDay(examDay) ? daysBetween(today, examDay) : null;

  return {
    days,
    metDays,
    totalDays,
    adherence: totalDays ? metDays / totalDays : 0,
    ahead,
    behind,
    daysToExam,
  };
}

/**
 * plan.milestones 按日期排序后的副本。
 *
 * 参数里的日志与今天暂时不参与排序；保留它们是为了给未来「已达成/未达成」
 * 的计算留出稳定签名。返回对象也复制一份，调用方改它不会污染计划本身。
 */
export function milestonesOf(
  plan: StudyPlan,
  reviews: readonly ReviewEntry[],
  today: string,
): StudyPlanMilestone[] {
  void reviews;
  void today;
  if (!plan || !Array.isArray(plan.milestones)) return [];
  return plan.milestones
    .slice()
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
    .map((milestone) => ({ ...milestone }));
}
