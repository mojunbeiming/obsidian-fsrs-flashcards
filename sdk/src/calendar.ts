/**
 * Calendar arithmetic: spans, grids and labels. Pure, and tested by `tests/calendar.test.mjs`.
 *
 * ## Why this is a separate module from the view
 *
 * The view is a pile of DOM and Obsidian APIs that cannot be unit tested. Everything that can
 * be *wrong* about a calendar -- which six weeks a month shows, where "next quarter" lands, how
 * a week is numbered -- is arithmetic, and arithmetic is what a test can pin. So the view asks
 * this module for a list of days and draws them, and never does date maths of its own.
 *
 * There is no `obsidian`, no `node:fs` and no `Date.now()` here: every function is a pure
 * function of its arguments, so "what does March 2026 look like" has one answer that can be
 * written down in a test rather than a different answer every time the test runs.
 *
 * It lives in the SDK rather than in the todo plugin because the arithmetic is what any
 * calendar surface needs; a second copy would eventually disagree with this one about which
 * forty-two days a month shows.
 *
 * ## The two decisions worth stating
 *
 * * **A month grid is always 42 cells.** See `CELLS`: a variable-height grid makes the whole
 *   calendar jump by a row as the user steps through the year, so every control below it moves
 *   and a pointer aimed at 下一页 lands somewhere else on the way past.
 * * **A span is a calendar range; it is never a length.** A quarter is "three calendar months",
 *   not ninety days, and a year is not 365 days. Nineteen years in twenty are 365 days long, so
 *   a calendar built on day counts drifts by a day or two a year -- and a calendar that is two
 *   days out is worse than none, because it still looks right.
 */

import { addDays, eachDay, isDay, startOfWeek, weekdayIndex } from "./clock";

/** The five zoom levels the surface offers, narrowest first. */
export type Span = "day" | "week" | "month" | "quarter" | "year";

/** Every span, in the order the switcher shows them: 日 周 月 季 年. */
export const SPANS: readonly Span[] = ["day", "week", "month", "quarter", "year"];

/** The 中文 name of a span, for the switcher. */
export const SPAN_LABELS: Record<Span, string> = {
  day: "日",
  week: "周",
  month: "月",
  quarter: "季",
  year: "年",
};

/** A span, the days it covers, and the 中文 label for it. */
export interface SpanRange {
  span: Span;
  /** The first day the span covers, inclusive. */
  start: string;
  /** The last day the span covers, inclusive. */
  end: string;
  /** 中文, ready to show: `2026年3月` / `2026年第10周` / `2026年第一季度` / `2026年` / `2026年3月4日 周三`. */
  label: string;
}

/** One cell of a grid: which day it is, and whether it belongs to the month being drawn. */
export interface GridCell {
  day: string;
  /** False for the leading and trailing days borrowed from the neighbouring months. */
  inMonth: boolean;
}

/** `0 = 周日 … 6 = 周六`, indexed the way `weekdayIndex` returns it. */
const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** `2026-03-04` -> `周三`. */
export function weekdayLabel(day: string): string {
  return isDay(day) ? WEEKDAY_LABELS[weekdayIndex(day)] : "";
}

/** The short weekday names in calendar order, starting from `weekStart`. */
export function weekdayLabels(weekStart: 0 | 1): string[] {
  const out: string[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    // The `日`/`一`… form rather than `周日`/`周一`: these are column headings in a seven-column
    // grid, and two characters per column is what makes the header wrap on a narrow pane.
    out.push(WEEKDAY_LABELS[(weekStart + offset) % 7].slice(1));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

/**
 * Is this a span we can draw?
 *
 * The view has to answer this for a `span:` line in a note, where the value is whatever the
 * user typed. An unknown span falls back to 月 rather than rendering nothing: a typo in a code
 * block should cost the user their zoom level, not the whole calendar.
 */
export function isSpan(value: unknown): value is Span {
  return typeof value === "string" && (SPANS as readonly string[]).includes(value);
}

/** The 1st of a day's month. */
export function monthStart(day: string): string {
  return isDay(day) ? `${day.slice(0, 4)}-${day.slice(5, 7)}-01` : "";
}

/** The 1st of the month `count` months away from a day's month. */
function firstOfMonthOffset(day: string, count: number): string {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month)) return day;
  const zeroBased = month - 1 + count;
  const targetYear = year + Math.floor(zeroBased / 12);
  const targetMonth = ((zeroBased % 12) + 12) % 12;
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-01`;
}

/**
 * The last day of the month `count` months away from a day's month.
 *
 * Day 0 of the *next* month is the last day of this one -- the only month-length arithmetic in
 * the module, and the reason February needs no special case anywhere.
 */
function lastOfMonthOffset(day: string, count: number): string {
  return addDays(firstOfMonthOffset(day, count + 1), -1);
}

/** Which quarter of the year a day falls in, 1..4. */
export function quarterOf(day: string): number {
  return Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
}

/** `2026年3月`, padded by neither side: the label is read, not parsed. */
export function monthLabel(day: string): string {
  return isDay(day) ? `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月` : "";
}

/** `2026年3月4日 周三`. */
export function dayLabel(day: string): string {
  if (!isDay(day)) return "";
  const date = `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
  return `${date} ${WEEKDAY_LABELS[weekdayIndex(day)]}`;
}

/**
 * The days a span covers, as `{ start, end, label }`.
 *
 * Every span is measured in **calendar units**: a quarter is Q1/Q2/Q3/Q4 as the user's own
 * calendar defines them, and a year is the whole year. See the module header.
 *
 * A day that is not a date yields empty strings rather than throwing. The plugin's own `today()`
 * is always a real day, but a `span:` line in a note is written by hand, and a code block must
 * not be able to break the note it is in.
 */
export function spanRange(span: Span, day: string, weekStart: 0 | 1): SpanRange {
  if (!isDay(day)) return { span, start: "", end: "", label: "" };

  switch (span) {
    case "day":
      return { span, start: day, end: day, label: dayLabel(day) };
    case "week": {
      const start = weekStartDay(day, weekStart);
      return { span, start, end: addDays(start, 6), label: weekLabel(start) };
    }
    case "month":
      return { span, start: monthStart(day), end: lastOfMonthOffset(day, 0), label: monthLabel(day) };
    case "quarter": {
      const quarter = quarterOf(day);
      // How far into its own quarter the month is: January, April, July and October are 0, and
      // February, May, August and November are 1. **Not** `(quarter - 1) * 3`, which is the
      // tempting form and is wrong -- it moved Q2 back six months to the start of Q1 and then
      // labelled the result 第二季度, which is the kind of bug that looks like a working
      // calendar until somebody reads the dates in the cells.
      const into = (Number(day.slice(5, 7)) - 1) % 3;
      const first = firstOfMonthOffset(day, -into);
      return {
        span,
        start: first,
        end: lastOfMonthOffset(first, 2),
        label: `${Number(day.slice(0, 4))}年第${["一", "二", "三", "四"][quarter - 1]}季度`,
      };
    }
    case "year":
      return {
        span,
        start: `${day.slice(0, 4)}-01-01`,
        end: `${day.slice(0, 4)}-12-31`,
        label: `${Number(day.slice(0, 4))}年`,
      };
  }
}

/** The `weekStart` weekday on or before `day`. The one place `weekStart` is turned into maths. */
export function weekStartDay(day: string, weekStart: 0 | 1): string {
  return startOfWeek(day, weekStart);
}

/**
 * Where a 上一页/下一页 step lands.
 *
 * The step is one **span unit** -- a day, a week, a month, a quarter, a year -- rather than a
 * fixed number of days, because that is what the user is looking at: from the middle of March,
 * 下一页 means April. The day-of-month is preserved, and clamped when the target month is too
 * short for it (31 January -> 28 February).
 *
 * **This function is lossy, and deliberately so.** 31 January clamps to 28 February, and a step
 * back from there gives 28 January: the day the user was on is gone. A clamped result is a
 * *landing*, not a new position to navigate from, so nothing should feed one back in as the day
 * to move away from. `stepView` is the function that does the right thing; this is the arithmetic
 * underneath it, and it is exported because a caller with a fixed day (the grid's own tests, a
 * jump to a specific date) wants exactly this and nothing more.
 */
export function shiftSpan(span: Span, day: string, delta: number, weekStart: 0 | 1): string {
  // `weekStart` is unused for every step here -- a week is seven days whichever day it starts
  // on -- but it is in the signature so that the function is total over the span type and a
  // caller never has to know which spans need it. `void` keeps that honest.
  void weekStart;
  if (!isDay(day) || !Number.isFinite(delta) || delta === 0) return day;
  switch (span) {
    case "day":
      return addDays(day, delta);
    case "week":
      return addDays(day, delta * 7);
    case "month":
      return addMonthsClamped(day, delta);
    case "quarter":
      return addMonthsClamped(day, delta * 3);
    case "year":
      return addMonthsClamped(day, delta * 12);
  }
}

/**
 * Where the view is: the range it draws, the selected day, and the position the cursor is holding.
 *
 * `wanted` is state the view carries from one press to the next and nothing else derives it, which
 * is the whole point -- see `stepView`.
 */
export interface ViewState {
  range: SpanRange;
  /** The selected day, always inside `range`. */
  cursor: string;
  /** The day-of-month the cursor is on: what a step has to preserve. */
  wanted: number;
  /**
   * Which month inside the range the cursor is in, 0-based. Always 0 for 日/周/月.
   *
   * **Stored separately from `wanted` because neither implies the other, and a plain day offset
   * loses a date.** 29 February 2024 is day 29 of month 1; a year step has to land on 28 February
   * 2025, and 2025 has no leap day. The day *offset* from the range's start is 59 in 2024 and 59
   * days into 2025 is 1 March -- so the leap day comes back as the wrong day instead of as the
   * 28th. Keeping the month and the day of the month is the only pair that survives the step.
   *
   * A quarter needs it for the same reason: "the 31st" is in the third month of Q1 and in the
   * third month of Q2 as well, and only the month offset says which.
   */
  wantedMonth: number;
}

/** Whole months from `a` to `b`, which is -1 for 2026-03-31 to 2026-02-28. */
function monthsApart(a: string, b: string): number {
  const years = Number(b.slice(0, 4)) - Number(a.slice(0, 4));
  const months = Number(b.slice(5, 7)) - Number(a.slice(5, 7));
  return years * 12 + months;
}

/**
 * Which month of the range the cursor is in: the one fact a 季 or 年 step has to carry.
 *
 * 日, 周 and 月 have exactly one month to be in, so this is 0 and the whole distinction
 * disappears -- which is why the two fields can be sent through the same code path.
 */
function monthOffsetIn(span: Span, range: SpanRange, day: string): number {
  if (span === "quarter" || span === "year") return monthsApart(range.start, day);
  return 0;
}

/**
 * The day a wanted position points at, inside `range`.
 *
 * The month is chosen first and the day is then **clamped to that month's own length**: February
 * draws the 31st as the 28th, and the state goes on wanting the 31st, so the next press puts it
 * back. Reading the day back off the cursor instead is the drift this whole pair exists to stop.
 */
function dayAt(span: Span, range: SpanRange, wanted: number, wantedMonth: number): string {
  const base = span === "quarter" || span === "year" ? addMonthsClamped(range.start, wantedMonth) : range.start;
  const last = Number(lastOfMonthOffset(base, 0).slice(8, 10));
  return addDays(base, Math.min(Math.max(1, wanted), last) - 1);
}

/** The state for a day that has not been stepped yet. */
export function viewState(span: Span, day: string, weekStart: 0 | 1): ViewState {
  const range = spanRange(span, day, weekStart);
  if (!range.start) return { range, cursor: day, wanted: 0, wantedMonth: 0 };
  return {
    range,
    cursor: day,
    wanted: Number(day.slice(8, 10)),
    wantedMonth: monthOffsetIn(span, range, day),
  };
}

/**
 * One 上一页/下一页 press, done the way the ‹ › buttons need it.
 *
 * ## Why this exists on top of `shiftSpan`
 *
 * Stepping a range and stepping a day are different operations, and doing the second with the
 * first is how a calendar drifts. `shiftSpan` clamps -- a month on from 31 January is 28 February
 * -- so a view that navigated by clamping its own cursor loses the 31st for good after one press,
 * and one that navigated by the range's start loses the day-of-month after two.
 *
 * ## How a press works
 *
 * The **range** moves by its own start, which is a month step that never clamps. The **cursor** is
 * then rebuilt from `wanted`, which was recorded before the move and is not read back off the
 * cursor: February draws the 31st as the 28th because that is the last day it has, and the state
 * goes on wanting the 31st, so pressing ‹ draws the 31st again. Reading the wanted day off the
 * cursor is the bug this avoids -- the cursor in February says 28, and a step back from it lands
 * on 28 January with the user's day quietly gone.
 *
 * 日 and 周 are the exception only in that the range *follows* the cursor rather than the other way
 * round: moving the day by a week and deriving the range from it is what makes 下一页 land on the
 * same weekday instead of on the same day-of-month.
 */
export function stepView(state: ViewState, span: Span, delta: number, weekStart: 0 | 1): ViewState {
  const { cursor, wanted, wantedMonth } = state;
  if (!state.range.start || !isDay(cursor) || !Number.isFinite(delta) || delta === 0) return state;

  if (span === "day" || span === "week") {
    const moved = shiftSpan(span, cursor, delta, weekStart);
    const range = spanRange(span, moved, weekStart);
    return range.start ? { range, cursor: moved, wanted, wantedMonth } : state;
  }

  const range = spanRange(span, shiftSpan(span, state.range.start, delta, weekStart), weekStart);
  if (!range.start || range.label === state.range.label) return state;
  return { range, cursor: dayAt(span, range, wanted, wantedMonth), wanted, wantedMonth };
}

/**
 * Add whole months, keeping the day-of-month when the target month is long enough.
 *
 * Duplicated from `recurrence.ts`'s `addMonths` on purpose, and it is the one duplication in
 * this module worth defending: that one answers "when is the next occurrence of this rule",
 * takes the rule's own wanted day, and sits on the write path. This one answers "which month is
 * the user looking at". Sharing them would mean a change made for recurrence semantics quietly
 * moving the calendar's navigation, and the other way round.
 */
function addMonthsClamped(day: string, months: number): string {
  const wanted = Number(day.slice(8, 10));
  if (!Number.isFinite(wanted)) return day;
  const first = firstOfMonthOffset(day, months);
  const last = Number(lastOfMonthOffset(day, months).slice(8, 10));
  return addDays(first, Math.min(wanted, last) - 1);
}

/**
 * The Monday of ISO week 1 of a year.
 *
 * Week 1 is the week containing 4 January -- the definition that makes every ISO week exactly
 * seven days and gives a year 52 or 53 of them. Deriving it from a `Date` locale call would be
 * shorter and would make the week numbers depend on the host's ICU data.
 */
function isoWeekOneMonday(year: number): string {
  const jan4 = `${String(year).padStart(4, "0")}-01-04`;
  // 0 = Sunday .. 6 = Saturday, and an ISO week starts on Monday, so a Sunday has to jump six
  // days back rather than one day forward.
  return addDays(jan4, -((weekdayIndex(jan4) + 6) % 7));
}

/** Whole weeks from `a` to `b`, both of which are Mondays. */
function weeksBetween(a: string, b: string): number {
  const start = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const end = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((end - start) / (7 * 86400000));
}

/**
 * The ISO week number and the ISO **week-year** of a day.
 *
 * The week-year is not the calendar year: 2027-01-01 is in week 53 of 2026, and 2024-12-30 is
 * in week 1 of 2025. Both are decided by comparing the day's Monday against the neighbouring
 * years' week 1 -- which is why this is not a subtraction from 1 January.
 */
export function isoWeek(day: string): { week: number; year: number } {
  const year = Number(day.slice(0, 4));
  const monday = weekStartDay(day, 1);
  if (monday >= isoWeekOneMonday(year + 1)) return { week: 1, year: year + 1 };
  if (monday < isoWeekOneMonday(year)) {
    return { week: weeksBetween(isoWeekOneMonday(year - 1), monday) + 1, year: year - 1 };
  }
  return { week: weeksBetween(isoWeekOneMonday(year), monday) + 1, year };
}

/** `2026年第10周`, numbered by the ISO week-year so December never reads as week 1 of its own year. */
export function weekLabel(day: string): string {
  const { week, year } = isoWeek(day);
  return `${year}年第${week}周`;
}

// ---------------------------------------------------------------------------
// Grids
// ---------------------------------------------------------------------------

/**
 * How many cells a month grid has. **Exactly 42, always.**
 *
 * Six rows of seven, whatever the month needs. The alternative -- the four to six rows a month
 * actually spans -- changes the grid's height as the user steps through the year, so every
 * control below it jumps by a row, the code block reflows the note around it, and the view
 * visibly resizes. The cost is a sixth row that is sometimes entirely next month's; it is
 * dimmed (`inMonth: false`) so it reads as context rather than as part of the month.
 *
 * 42 is also why the first cell is the week's start rather than the 1st. A grid beginning on
 * the 1st would not be rectangular at all: the first row would be missing its leading days,
 * every weekday would sit in a different column each month, and the one thing a month grid
 * promises -- a column is a weekday -- would be gone.
 */
export const CELLS = 42;

/**
 * The six weeks around a month: 42 cells, the first being the `weekStart` weekday on or before
 * the 1st, the last exactly 41 days later.
 */
export function monthGrid(day: string, weekStart: 0 | 1): GridCell[] {
  if (!isDay(day)) return [];
  const first = weekStartDay(monthStart(day), weekStart);
  const month = day.slice(0, 7);
  const cells: GridCell[] = [];
  for (let offset = 0; offset < CELLS; offset += 1) {
    const cell = addDays(first, offset);
    cells.push({ day: cell, inMonth: cell.slice(0, 7) === month });
  }
  return cells;
}

/** The seven cells of the week containing `day`. */
export function weekGrid(day: string, weekStart: 0 | 1): GridCell[] {
  if (!isDay(day)) return [];
  const first = weekStartDay(day, weekStart);
  const month = day.slice(0, 7);
  const cells: GridCell[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const cell = addDays(first, offset);
    cells.push({ day: cell, inMonth: cell.slice(0, 7) === month });
  }
  return cells;
}

/** Every day a span covers, first and last inclusive. */
export function spanDays(span: Span, day: string, weekStart: 0 | 1): string[] {
  const range = spanRange(span, day, weekStart);
  if (!range.start) return [];
  // Iterating the range rather than adding a length: a quarter is 90 to 92 days and a year is
  // 365 or 366, and a caller that worked the length out itself would be a second answer.
  return [...eachDay(range.start, range.end)];
}

/**
 * The months a span draws, as the 1st of each.
 *
 * 月 is one month grid, 季 is three side by side, 年 is twelve in a 3x4 block. 日 and 周 are
 * drawn as lists -- a week grid of cells holding one or two tasks each is a mostly empty
 * rectangle -- so they return no month grids at all.
 */
export function spanMonths(span: Span, day: string, weekStart: 0 | 1): string[] {
  const range = spanRange(span, day, weekStart);
  if (!range.start) return [];
  switch (span) {
    case "day":
    case "week":
      return [];
    case "month":
      return [range.start];
    case "quarter":
      return [0, 1, 2].map((index) => firstOfMonthOffset(range.start, index));
    case "year":
      return Array.from({ length: 12 }, (_, index) => firstOfMonthOffset(range.start, index));
  }
}
