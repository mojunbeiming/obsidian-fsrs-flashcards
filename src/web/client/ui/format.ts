/**
 * Human-facing numbers.
 *
 * Everything here is presentation: the units a person reads on a phone, never a
 * value the scheduler has to agree with.
 */

/** "3 分钟" / "2 小时" for an elapsed span. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds + " 秒";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + " 分钟";
  return Math.round(minutes / 60) + " 小时";
}

export function percent(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return "—";
  return (value * 100).toFixed(digits) + "%";
}

/** "今天" / "明天" / "3 天后" / "已逾期 2 天" for a civil day. */
export function dayLabel(day: string, today: string): string {
  if (!day) return "未安排";
  const delta = dayDelta(today, day);
  if (delta === 0) return "今天";
  if (delta === 1) return "明天";
  if (delta === -1) return "昨天";
  if (delta > 1) return delta + " 天后";
  return "逾期 " + Math.abs(delta) + " 天";
}

function parseDay(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1) / 86_400_000;
}

export function dayDelta(from: string, to: string): number {
  if (!from || !to) return 0;
  return Math.round(parseDay(to) - parseDay(from));
}

/** Short weekday for a heatmap column: 一 二 三 … */
export function weekdayInitial(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const index = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
  return "日一二三四五六"[index] ?? "";
}

/** 498 -> "498", 1200 -> "1,200". */
export function num(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The nearest minute, for "刚同步" style labels. */
export function ago(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return "刚刚";
  if (seconds < 3600) return Math.round(seconds / 60) + " 分钟前";
  if (seconds < 86400) return Math.round(seconds / 3600) + " 小时前";
  return Math.round(seconds / 86400) + " 天前";
}

/** The civil day of an instant, matching the server's own day key. */
export function dayOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}
