// The calendar's arithmetic: spans, grids and labels.
//
// Everything the calendar surface can get *wrong* lives here rather than in the view, because
// the view is DOM and this is arithmetic, and arithmetic is what a test can pin. Three rules
// get the bulk of the attention, each because it is the kind of thing that looks right and is
// not:
//
//   * **42 cells, always.** The count is the whole reason the layout does not jump between
//     months, and an off-by-one here is invisible in every month except the ones that need
//     exactly six rows.
//   * **The first cell is the week's start, not the 1st.** A grid starting on the 1st still
//     looks plausible -- it is a rectangle of days -- while every weekday sits in a different
//     column from one month to the next.
//   * **A span is a calendar range, not a number of days.** 90 days is not a quarter in any
//     month, and a year built on 365 days drifts.
import assert from "node:assert/strict";
import { test } from "node:test";

// Both modules are compiled from the SDK, so "what weekday is 2026-03-04" has one
// implementation in the code base rather than a second one here that could agree with a bug.
import { addDays, eachDay, weekdayIndex } from "../.build/clock.js";
import {
  CELLS,
  dayLabel,
  isSpan,
  isoWeek,
  monthGrid,
  monthLabel,
  quarterOf,
  shiftSpan,
  SPAN_LABELS,
  SPANS,
  spanDays,
  spanMonths,
  spanRange,
  stepView,
  viewState,
  weekGrid,
  weekLabel,
  weekdayLabel,
  weekdayLabels,
} from "../.build/calendar.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// 2026-02: 28 days, starting on a Sunday -- the worst case for a Monday-start grid, because the
// whole of the first row is borrowed from January.
const FEB_2026 = "2026-02-14";
// 2024-02: 29 days (leap), starting on a Thursday.
const FEB_2024 = "2024-02-10";
// 2026-03-01 is a Sunday: with weekStart 1 the 1st is *not* the start of its own week.
const MAR_2026 = "2026-03-15";
// 2026-06-01 is a Monday: the month begins exactly on weekStart 1.
const JUN_2026 = "2026-06-10";
// 2024-10-01 is a Tuesday: the month begins the day after weekStart 1, the off-by-one case.
const OCT_2024 = "2024-10-15";

function days(cells) {
  return cells.map((cell) => cell.day);
}

/** The 1st of every month from `start` for `count` months. */
function monthAnchors(start, count) {
  const out = [];
  const first = `${start}-01`;
  for (let index = 0; index < count; index += 1) out.push(addDays(first, index * 28));
  return out;
}

// ---------------------------------------------------------------------------
// The 42-cell rule
// ---------------------------------------------------------------------------

test("a month grid is 42 cells for every month of a leap year and a common one", () => {
  // Fifty consecutive months, every weekStart: a month that needed its own row count would
  // change the grid's height as the user stepped through the year.
  for (const weekStart of [0, 1]) {
    for (const anchor of [...monthAnchors("2023-12", 25), ...monthAnchors("2024-01", 25)]) {
      const cells = monthGrid(anchor, weekStart);
      assert.equal(cells.length, CELLS, `${anchor} weekStart=${weekStart} must be 42 cells`);
      assert.equal(cells.length % 7, 0, `${anchor} must be whole weeks`);
      // Consecutive days, so no cell is repeated or skipped.
      for (let index = 1; index < cells.length; index += 1) {
        assert.equal(cells[index].day, addDays(cells[index - 1].day, 1), `${anchor}: cells must be consecutive`);
      }
    }
  }
});

test("February 2026 is 42 cells, and the whole first row is January", () => {
  const cells = monthGrid(FEB_2026, 1);
  assert.equal(cells.length, 42);
  // 1 February 2026 is a Sunday, so a Monday-start grid opens on 26 January.
  assert.equal(cells[0].day, "2026-01-26");
  assert.equal(cells[41].day, "2026-03-08");
  assert.deepEqual(
    cells.slice(0, 7).map((cell) => [cell.day, cell.inMonth]),
    [
      ["2026-01-26", false],
      ["2026-01-27", false],
      ["2026-01-28", false],
      ["2026-01-29", false],
      ["2026-01-30", false],
      ["2026-01-31", false],
      ["2026-02-01", true],
    ],
  );
  // 28 days is exactly four rows, so the whole of the sixth row is March.
  assert.deepEqual(
    cells.slice(35).map((cell) => cell.inMonth),
    [false, false, false, false, false, false, false],
  );
  assert.equal(cells.filter((cell) => cell.inMonth).length, 28);
});

test("February 2024 is 42 cells and holds all 29 leap days", () => {
  const cells = monthGrid(FEB_2024, 1);
  assert.equal(cells.length, 42);
  assert.equal(cells[0].day, "2024-01-29");
  assert.equal(cells[41].day, "2024-03-10");
  assert.equal(cells.filter((cell) => cell.inMonth).length, 29);
  assert.ok(days(cells).includes("2024-02-29"), "29 February must be in the grid");
  assert.equal(cells.find((cell) => cell.day === "2024-02-29").inMonth, true);
});

test("the first cell is the weekStart weekday on or before the 1st, and the last is 41 days later", () => {
  const cases = [FEB_2026, FEB_2024, MAR_2026, JUN_2026, OCT_2024, "2026-12-20", "2020-01-01"];
  for (const weekStart of [0, 1]) {
    for (const day of cases) {
      const cells = monthGrid(day, weekStart);
      const first = days(cells)[0];
      assert.equal(
        weekdayIndex(first),
        weekStart,
        `${day} weekStart=${weekStart}: first cell ${first} must be the week's start`,
      );
      // On or before the 1st, and never more than a week before it: that is what "the weekStart
      // weekday on or before the 1st" means, and both halves matter.
      const firstOfMonth = `${day.slice(0, 7)}-01`;
      assert.ok(first <= firstOfMonth, `${day}: ${first} must not be after ${firstOfMonth}`);
      assert.ok(
        addDays(first, 6) >= firstOfMonth,
        `${day}: ${first} must be in the week that contains ${firstOfMonth}`,
      );
      assert.ok(days(cells).includes(firstOfMonth), `${day}: the 1st must be in its own grid`);
      assert.equal(cells[41].day, addDays(first, 41), `${day}: the last cell is 41 days after the first`);
    }
  }
});

test("a month starting exactly on weekStart opens on its own 1st", () => {
  // 1 June 2026 is a Monday: the off-by-one in the other direction is a grid that opens on the
  // 25th of May and pushes the whole month down a row.
  const cells = monthGrid(JUN_2026, 1);
  assert.equal(cells[0].day, "2026-06-01");
  assert.equal(cells[0].inMonth, true);
  assert.equal(cells[41].day, "2026-07-12");
});

test("a month starting the day after weekStart opens on the previous day", () => {
  // 1 October 2024 is a Tuesday, so a Monday-start grid opens on 30 September: one borrowed
  // day, not a whole empty row.
  const cells = monthGrid(OCT_2024, 1);
  assert.equal(cells[0].day, "2024-09-30");
  assert.equal(cells[0].inMonth, false);
  assert.equal(cells[1].day, "2024-10-01");
  assert.equal(cells[1].inMonth, true);
  assert.equal(cells[31].day, "2024-10-31");
  assert.equal(cells[32].day, "2024-11-01");
});

test("weekStart 0 and 1 shift the whole grid, not its length", () => {
  const sunday = monthGrid(MAR_2026, 0);
  const monday = monthGrid(MAR_2026, 1);
  assert.equal(sunday.length, CELLS);
  assert.equal(monday.length, CELLS);
  // 1 March 2026 is a Sunday, so the Monday grid opens six days earlier and the two windows are
  // offset by six days -- but changing weekStart only moves the window, and both still contain
  // the whole of March.
  assert.equal(sunday[0].day, "2026-03-01");
  assert.equal(monday[0].day, "2026-02-23");
  assert.equal(sunday[41].day, "2026-04-11");
  assert.equal(monday[41].day, "2026-04-05");
  assert.deepEqual(
    sunday.slice(0, 36).map((cell) => cell.day),
    monday.slice(6).map((cell) => cell.day),
  );
  for (const grid of [sunday, monday]) {
    assert.equal(grid.filter((cell) => cell.inMonth).length, 31, "March has 31 days in both");
  }
});

test("every in-month day is marked, and only those", () => {
  for (const day of [FEB_2026, FEB_2024, MAR_2026, JUN_2026, OCT_2024]) {
    const grid = monthGrid(day, 1);
    const expected = [...eachDay(`${day.slice(0, 7)}-01`, spanRange("month", day, 1).end)];
    assert.deepEqual(days(grid.filter((cell) => cell.inMonth)), expected, `${day}: in-month days`);
  }
});

test("the week grid is the seven days from weekStart", () => {
  assert.deepEqual(days(weekGrid(MAR_2026, 1)), [
    "2026-03-09",
    "2026-03-10",
    "2026-03-11",
    "2026-03-12",
    "2026-03-13",
    "2026-03-14",
    "2026-03-15",
  ]);
  assert.deepEqual(days(weekGrid(MAR_2026, 0)), [
    "2026-03-15",
    "2026-03-16",
    "2026-03-17",
    "2026-03-18",
    "2026-03-19",
    "2026-03-20",
    "2026-03-21",
  ]);
  assert.equal(weekGrid(MAR_2026, 1).length, 7);
  assert.equal(weekGrid(MAR_2026, 1)[0].inMonth, true);
});

test("a week grid spanning two months marks the borrowed days out of month", () => {
  const cells = weekGrid("2026-03-01", 1);
  assert.deepEqual(days(cells), [
    "2026-02-23",
    "2026-02-24",
    "2026-02-25",
    "2026-02-26",
    "2026-02-27",
    "2026-02-28",
    "2026-03-01",
  ]);
  assert.deepEqual(
    cells.map((cell) => cell.inMonth),
    [false, false, false, false, false, false, true],
  );
});

test("a grid for a day that is not a date is empty rather than wrong", () => {
  // A `span:` line in a note is written by hand; a bad one must not be able to break the note.
  for (const bad of ["", "not a day", "2026-13-01", "2026-02-30", "2026-2-1", null, undefined]) {
    assert.deepEqual(monthGrid(bad, 1), []);
    assert.deepEqual(weekGrid(bad, 1), []);
    assert.deepEqual(spanDays("month", bad, 1), []);
    assert.deepEqual(spanMonths("month", bad, 1), []);
    assert.equal(spanRange("month", bad, 1).start, "");
    assert.equal(spanRange("month", bad, 1).label, "");
    assert.equal(shiftSpan("month", bad, 1, 1), bad);
  }
});

// ---------------------------------------------------------------------------
// Span ranges and their labels
// ---------------------------------------------------------------------------

test("every span label is 中文 and shaped as documented", () => {
  assert.equal(spanRange("day", "2026-03-04", 1).label, "2026年3月4日 周三");
  assert.equal(spanRange("week", "2026-03-04", 1).label, "2026年第10周");
  assert.equal(spanRange("month", "2026-03-04", 1).label, "2026年3月");
  assert.equal(spanRange("quarter", "2026-03-04", 1).label, "2026年第一季度");
  assert.equal(spanRange("year", "2026-03-04", 1).label, "2026年");
  // No zero padding anywhere: the label is read by a person, not parsed.
  assert.equal(dayLabel("2026-01-05"), "2026年1月5日 周一");
  assert.equal(monthLabel("2026-09-01"), "2026年9月");
  assert.deepEqual(SPAN_LABELS, { day: "日", week: "周", month: "月", quarter: "季", year: "年" });
});

test("the day span covers exactly its day", () => {
  const range = spanRange("day", "2026-03-04", 0);
  assert.equal(range.start, "2026-03-04");
  assert.equal(range.end, "2026-03-04");
  assert.deepEqual(spanDays("day", "2026-03-04", 0), ["2026-03-04"]);
});

test("the week span covers seven days from the weekStart day", () => {
  const monday = spanRange("week", "2026-03-04", 1);
  assert.equal(monday.start, "2026-03-02");
  assert.equal(monday.end, "2026-03-08");
  assert.deepEqual(spanDays("week", "2026-03-04", 1), [
    "2026-03-02",
    "2026-03-03",
    "2026-03-04",
    "2026-03-05",
    "2026-03-06",
    "2026-03-07",
    "2026-03-08",
  ]);
  const sunday = spanRange("week", "2026-03-04", 0);
  assert.equal(sunday.start, "2026-03-01");
  assert.equal(sunday.end, "2026-03-07");
});

test("the month span is the calendar month, first and last day included", () => {
  assert.deepEqual(
    ["start", "end"].map((key) => spanRange("month", FEB_2026, 1)[key]),
    ["2026-02-01", "2026-02-28"],
  );
  assert.deepEqual(
    ["start", "end"].map((key) => spanRange("month", FEB_2024, 1)[key]),
    ["2024-02-01", "2024-02-29"],
  );
  assert.deepEqual(
    ["start", "end"].map((key) => spanRange("month", MAR_2026, 1)[key]),
    ["2026-03-01", "2026-03-31"],
  );
});

test("spanDays('quarter') is exactly the calendar quarter, first and last day included", () => {
  // A quarter is three calendar months. 90-day arithmetic gives 2026-05-16..2026-08-13 here,
  // which is the second half of one quarter and the first half of another.
  const q2 = spanRange("quarter", "2026-05-15", 1);
  assert.equal(q2.start, "2026-04-01");
  assert.equal(q2.end, "2026-06-30");
  const days = spanDays("quarter", "2026-05-15", 1);
  assert.equal(days[0], "2026-04-01");
  assert.equal(days[days.length - 1], "2026-06-30");
  assert.equal(days.length, 91);
  // Every day in it is in Q2 and no day of Q1 or Q3 is.
  for (const day of days) assert.equal(quarterOf(day), 2, `${day} must be in Q2`);
});

test("each quarter is its own three months, including the ones with 92 days", () => {
  assert.deepEqual(
    ["start", "end"].map((key) => spanRange("quarter", "2026-01-01", 1)[key]),
    ["2026-01-01", "2026-03-31"],
  );
  assert.equal(spanDays("quarter", "2026-01-01", 1).length, 90);
  assert.deepEqual(
    ["start", "end"].map((key) => spanRange("quarter", "2026-07-31", 1)[key]),
    ["2026-07-01", "2026-09-30"],
  );
  assert.equal(spanDays("quarter", "2026-07-31", 1).length, 92);
  assert.equal(spanRange("quarter", "2026-12-31", 1).label, "2026年第四季度");
  // A leap February is inside Q1, so Q1 of 2024 is a day longer than Q1 of 2026.
  assert.equal(spanDays("quarter", "2024-02-10", 1).length, 91);
});

test("every month of the year lands in the quarter that contains it", () => {
  // The arithmetic that gets this wrong is not visibly broken: a Q2 drawn over Apr/May/Jun with
  // the 第二季度 label looks like a calendar. What it is not is the *dates the user's other
  // tools call Q2*, so all twelve months are pinned.
  const expected = [
    ["2026-01-01", "2026-03-31", "一"],
    ["2026-04-01", "2026-06-30", "二"],
    ["2026-07-01", "2026-09-30", "三"],
    ["2026-10-01", "2026-12-31", "四"],
  ];
  for (let month = 1; month <= 12; month += 1) {
    const day = `2026-${String(month).padStart(2, "0")}-15`;
    const range = spanRange("quarter", day, 1);
    const [start, end, numeral] = expected[Math.floor((month - 1) / 3)];
    assert.equal(range.start, start, `${day} quarter start`);
    assert.equal(range.end, end, `${day} quarter end`);
    assert.equal(range.label, `2026年第${numeral}季度`, `${day} quarter label`);
    assert.equal(quarterOf(day), Math.floor((month - 1) / 3) + 1, `${day} quarter number`);
  }
});

test("spanDays('year') is exactly the year, first and last day included", () => {
  const days = spanDays("year", "2026-05-15", 1);
  assert.equal(days[0], "2026-01-01");
  assert.equal(days[days.length - 1], "2026-12-31");
  assert.equal(days.length, 365);
  const leap = spanDays("year", "2024-05-15", 1);
  assert.equal(leap.length, 366);
  assert.ok(leap.includes("2024-02-29"));
  assert.equal(leap[leap.length - 1], "2024-12-31");
});

test("the months a span draws: one, three, twelve, or none", () => {
  assert.deepEqual(spanMonths("day", "2026-03-04", 1), []);
  assert.deepEqual(spanMonths("week", "2026-03-04", 1), []);
  assert.deepEqual(spanMonths("month", "2026-03-04", 1), ["2026-03-01"]);
  assert.deepEqual(spanMonths("quarter", "2026-05-15", 1), ["2026-04-01", "2026-05-01", "2026-06-01"]);
  const year = spanMonths("year", "2026-06-01", 1);
  assert.equal(year.length, 12);
  assert.equal(year[0], "2026-01-01");
  assert.equal(year[11], "2026-12-01");
  // Three months across a year boundary: Q4 drawn from November is Oct/Nov/Dec.
  assert.deepEqual(spanMonths("quarter", "2026-11-20", 1), ["2026-10-01", "2026-11-01", "2026-12-01"]);
  // And a quarter drawn from January does not reach back into the previous year.
  assert.deepEqual(spanMonths("quarter", "2026-01-02", 1), ["2026-01-01", "2026-02-01", "2026-03-01"]);
});

test("the span type is validated, because the value comes from a note", () => {
  assert.equal(isSpan("month"), true);
  assert.equal(isSpan("quarter"), true);
  assert.equal(isSpan("months"), false);
  assert.equal(isSpan("月"), false, "the switcher label is not a value the note may carry");
  assert.equal(isSpan(""), false);
  assert.equal(isSpan(null), false);
  assert.equal(isSpan(3), false);
  assert.deepEqual([...SPANS], ["day", "week", "month", "quarter", "year"]);
});

// ---------------------------------------------------------------------------
// Stepping
// ---------------------------------------------------------------------------

test("a day step moves one day, a week step seven", () => {
  assert.equal(shiftSpan("day", "2026-03-04", 1, 1), "2026-03-05");
  assert.equal(shiftSpan("day", "2026-03-04", -1, 1), "2026-03-03");
  assert.equal(shiftSpan("day", "2026-03-04", 30, 1), "2026-04-03");
  assert.equal(shiftSpan("week", "2026-03-04", 1, 1), "2026-03-11");
  assert.equal(shiftSpan("week", "2026-03-04", -1, 0), "2026-02-25");
  // A week step keeps the weekday, which is what makes 下一页 land on the same column.
  assert.equal(weekdayIndex(shiftSpan("week", "2026-03-04", 5, 1)), weekdayIndex("2026-03-04"));
});

test("a month step keeps the day of the month and clamps at the short one", () => {
  assert.equal(shiftSpan("month", "2026-03-15", 1, 1), "2026-04-15");
  assert.equal(shiftSpan("month", "2026-03-15", -1, 1), "2026-02-15");
  assert.equal(shiftSpan("month", "2026-01-31", 1, 1), "2026-02-28");
  assert.equal(shiftSpan("month", "2024-01-31", 1, 1), "2024-02-29");
  // December -> January crosses the year, both ways.
  assert.equal(shiftSpan("month", "2026-12-15", 1, 1), "2027-01-15");
  assert.equal(shiftSpan("month", "2026-01-15", -1, 1), "2025-12-15");
  assert.equal(shiftSpan("month", "2026-03-15", 12, 1), "2027-03-15");
});

test("a quarter step moves three months and a year step twelve", () => {
  assert.equal(shiftSpan("quarter", "2026-03-15", 1, 1), "2026-06-15");
  assert.equal(shiftSpan("quarter", "2026-03-15", -1, 1), "2025-12-15");
  assert.equal(shiftSpan("quarter", "2026-11-15", 1, 1), "2027-02-15");
  assert.equal(shiftSpan("year", "2026-03-15", 1, 1), "2027-03-15");
  assert.equal(shiftSpan("year", "2026-03-15", -1, 1), "2025-03-15");
  // 29 February has no 29th to land on in a common year, so it clamps and does not roll over
  // into March (which is what a naive `setMonth` does).
  assert.equal(shiftSpan("year", "2024-02-29", 1, 1), "2025-02-28");
});

test("stepView is an exact round trip, including at the ends of short months", () => {
  // This is what the ‹ › buttons call, and the reason they can be trusted: the range moves by its
  // start (a month step that never clamps) and the wanted day-of-month is carried in the state.
  // Navigating by a clamped cursor instead loses the 31st after one press.
  const days = ["2026-03-04", "2026-01-31", "2026-03-31", "2024-02-29", "2026-12-31", "2026-03-01"];
  for (const span of SPANS) {
    for (const day of days) {
      const start = viewState(span, day, 1);
      const there = stepView(start, span, 1, 1);
      const back = stepView(there, span, -1, 1);
      assert.equal(back.range.label, start.range.label, `${span}: ${day} range round trip`);
      assert.equal(back.cursor, day, `${span}: ${day} cursor round trip`);
      assert.equal(back.wanted, start.wanted, `${span}: ${day} wanted round trip`);
      assert.ok(
        there.cursor >= there.range.start && there.cursor <= there.range.end,
        `${span}: ${day} cursor ${there.cursor} must be inside ${there.range.start}..${there.range.end}`,
      );
    }
  }
});

test("stepView moves the range one span, and keeps the day inside it", () => {
  const march = stepView(viewState("month", "2026-03-15", 1), "month", 1, 1);
  assert.equal(march.range.label, "2026年4月");
  assert.equal(march.cursor, "2026-04-15");
  const q1 = stepView(viewState("quarter", "2026-03-15", 1), "quarter", 1, 1);
  assert.equal(q1.range.label, "2026年第二季度");
  assert.equal(q1.range.start, "2026-04-01");
  const year = stepView(viewState("year", "2026-03-15", 1), "year", -1, 1);
  assert.equal(year.range.label, "2025年");
  assert.equal(year.cursor, "2025-03-15");
  const week = stepView(viewState("week", "2026-03-04", 1), "week", 1, 1);
  assert.equal(week.range.start, "2026-03-09");
  assert.equal(week.cursor, "2026-03-11");
  // 31 January: February draws the 28th because that is the last day it has, and the state keeps
  // wanting the 31st -- so one press back brings the 31st straight back.
  const january = viewState("month", "2026-01-31", 1);
  const february = stepView(january, "month", 1, 1);
  assert.equal(february.cursor, "2026-02-28");
  assert.equal(february.wanted, 31);
  assert.equal(stepView(february, "month", -1, 1).cursor, "2026-01-31");
  // A whole year on from 29 February 2024, and back: the leap day is not swallowed either, even
  // though 2025 has no 29th to draw it on.
  const leap = viewState("year", "2024-02-29", 1);
  const next2025 = stepView(leap, "year", 1, 1);
  assert.equal(next2025.cursor, "2025-02-28");
  assert.equal(stepView(next2025, "year", -1, 1).cursor, "2024-02-29");
});

test("the one lossy step is `shiftSpan`'s, and it is stated rather than hidden", () => {
  // 31 January has no 31st to land on in February, so a bare `shiftSpan` clamps to the 28th and
  // the day the user was on is gone. That is why navigation goes through `stepView`.
  assert.equal(shiftSpan("month", "2026-01-31", 1, 1), "2026-02-28");
  assert.equal(shiftSpan("month", "2026-02-28", -1, 1), "2026-01-28");
  assert.notEqual(shiftSpan("month", shiftSpan("month", "2026-01-31", 1, 1), -1, 1), "2026-01-31");
  // The leap day clamps into a common year; the 29th only exists every fourth year, so no rule
  // can bring it back through a bare step.
  assert.equal(shiftSpan("year", "2024-02-29", 1, 1), "2025-02-28");
  assert.equal(shiftSpan("year", "2024-02-29", -1, 1), "2023-02-28");
  // Clamped, never rolled over into the next month, which is what a naive `setMonth` does.
  assert.equal(shiftSpan("month", "2026-01-31", 1, 1), "2026-02-28");
  assert.equal(shiftSpan("quarter", "2026-01-31", 1, 1), "2026-04-30");
  assert.equal(shiftSpan("year", "2026-01-31", 1, 1), "2027-01-31");
  assert.equal(shiftSpan("quarter", "2026-08-31", 1, 1), "2026-11-30");
  assert.equal(shiftSpan("year", "2024-02-29", 1, 1), "2025-02-28");
});

test("a round trip in stepView holds however far the range has been stepped", () => {
  // Twelve presses out and twelve back, which is where a day-of-month cursor drifts a day at a
  // time until the user's date is a fortnight from where they left it.
  for (const span of ["month", "quarter", "year"]) {
    const start = viewState(span, "2026-01-31", 1);
    let state = start;
    const seen = [];
    for (let step = 0; step < 12; step += 1) {
      state = stepView(state, span, 1, 1);
      seen.push(state.range.label);
    }
    for (let step = 0; step < 12; step += 1) state = stepView(state, span, -1, 1);
    assert.equal(state.cursor, "2026-01-31", `${span}: the cursor must come back`);
    assert.equal(state.range.label, start.range.label, `${span}: the range must come back`);
    assert.equal(state.wanted, 31, `${span}: the wanted day must never drift`);
    assert.equal(new Set(seen).size, 12, `${span}: every press must move the range`);
  }
});

test("a step of zero, or from a day that is not one, changes nothing", () => {
  assert.equal(shiftSpan("month", "2026-03-15", 0, 1), "2026-03-15");
  assert.equal(shiftSpan("year", "nonsense", 3, 1), "nonsense");
});

test("stepping a span moves the range it draws", () => {
  // This is what the ‹ › buttons actually do: the range the view draws has to arrive in the
  // next period, not merely near it.
  const march = spanRange("month", "2026-03-15", 1);
  const april = spanRange("month", shiftSpan("month", march.start, 1, 1), 1);
  assert.equal(march.label, "2026年3月");
  assert.equal(april.label, "2026年4月");
  const q1 = spanRange("quarter", "2026-03-15", 1);
  const q2 = spanRange("quarter", shiftSpan("quarter", q1.start, 1, 1), 1);
  assert.equal(q1.label, "2026年第一季度");
  assert.equal(q2.label, "2026年第二季度");
  const y2026 = spanRange("year", "2026-03-15", 1);
  const y2027 = spanRange("year", shiftSpan("year", y2026.start, 1, 1), 1);
  assert.equal(y2027.start, "2027-01-01");
  assert.equal(y2027.end, "2027-12-31");
});

// ---------------------------------------------------------------------------
// Weekday names and week numbers
// ---------------------------------------------------------------------------

test("the weekday header starts on weekStart and runs 一 二 三 … 日", () => {
  assert.deepEqual(weekdayLabels(1), ["一", "二", "三", "四", "五", "六", "日"]);
  assert.deepEqual(weekdayLabels(0), ["日", "一", "二", "三", "四", "五", "六"]);
  // Seven, one per column: a header with eight entries is a grid that renders an empty column.
  assert.equal(weekdayLabels(0).length, 7);
});

test("the weekday header lines up with the first row of the grid", () => {
  // The header is the short form and the day label carries the long one, so the comparison goes
  // through the last character -- which is also a check that the two spellings agree.
  for (const weekStart of [0, 1]) {
    const header = weekdayLabels(weekStart);
    const row = monthGrid(MAR_2026, weekStart).slice(0, 7);
    row.forEach((cell, index) => {
      assert.equal(header[index], weekdayLabel(cell.day).slice(-1), `${cell.day} column heading`);
      assert.equal(header.indexOf(weekdayLabel(cell.day).slice(-1)), index, `${cell.day} must be in column ${index}`);
      assert.equal(weekdayIndex(cell.day), (weekStart + index) % 7, `${cell.day} weekday`);
    });
  }
});

test("week numbers follow ISO-8601, including across the year boundary", () => {
  assert.deepEqual(isoWeek("2026-03-02"), { week: 10, year: 2026 });
  assert.equal(weekLabel("2026-03-02"), "2026年第10周");
  assert.equal(weekLabel("2026-03-08"), "2026年第10周", "the Sunday belongs to the same ISO week");
  assert.deepEqual(isoWeek("2026-01-01"), { week: 1, year: 2026 });
  assert.deepEqual(isoWeek("2027-01-01"), { week: 53, year: 2026 });
  assert.deepEqual(isoWeek("2024-12-30"), { week: 1, year: 2025 });
  assert.deepEqual(isoWeek("2021-01-01"), { week: 53, year: 2020 });
  assert.deepEqual(isoWeek("2020-01-01"), { week: 1, year: 2020 });
  // 2026 is a 53-week ISO year: 31 December is in week 53, not week 1 of 2027.
  assert.deepEqual(isoWeek("2026-12-31"), { week: 53, year: 2026 });
});

test("the week label of a span is the label of the week it draws", () => {
  for (const day of ["2026-03-04", "2026-01-01", "2024-12-30", "2027-01-01"]) {
    const range = spanRange("week", day, 1);
    assert.equal(range.label, weekLabel(range.start));
    assert.equal(weekdayIndex(range.start), 1, `${day}: an ISO week starts on Monday`);
  }
});

test("quarterOf reads the quarter off the month", () => {
  assert.deepEqual(
    ["2026-01-01", "2026-03-31", "2026-04-01", "2026-06-30", "2026-07-01", "2026-12-31"].map(quarterOf),
    [1, 1, 2, 2, 3, 4],
  );
});
