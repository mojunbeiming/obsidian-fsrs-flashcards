/**
 * The `sfc-review` code block: a compact study-activity summary for a note.
 *
 * Parameters are `key: value` lines:
 *
 * ````
 * ```sfc-review
 * days: 30
 * deck: 英语
 * ```
 * ````
 *
 * Deliberately a *summary* rather than a grid. The heat grid belongs to
 * sfc-heatmap, which already renders one from the same numbers through the API;
 * duplicating the renderer here would leave two places to fix the day it goes
 * wrong.
 */

import { dailyActivity } from "../sdk/src/stats";
import { addDays } from "../sdk/src/clock";
import type { ReviewEntry } from "../sdk/src/types";

export interface ReviewBlockParams {
  /** How many days back the summary reaches, including today. */
  days: number;
  /** Restrict to one deck; empty means every deck. */
  deck: string;
}

export function parseReviewParams(source: string): ReviewBlockParams {
  const params: ReviewBlockParams = { days: 30, deck: "" };
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim().toLowerCase();
    const value = trimmed.slice(separator + 1).trim();
    if (!value) continue;
    if (key === "days") {
      const days = Number.parseInt(value, 10);
      // Capped: an unbounded window would walk the whole review log on every
      // render of the note, which a dashboard containing this block does often.
      if (Number.isFinite(days) && days > 0) params.days = Math.min(730, days);
    } else if (key === "deck") {
      params.deck = value;
    }
  }
  return params;
}

export interface ReviewSummary {
  days: number;
  reviews: number;
  newCards: number;
  minutes: number;
  accuracy: number;
  activeDays: number;
  bestDay: number;
}

export function summarizeReviews(
  reviews: ReviewEntry[],
  params: ReviewBlockParams,
  today: string,
): ReviewSummary {
  const filtered = params.deck ? reviews.filter((entry) => entry.deck === params.deck) : reviews;
  const start = addDays(today, -(params.days - 1));
  const rows = dailyActivity(filtered, start, today);
  let reviewsTotal = 0;
  let newTotal = 0;
  let lapses = 0;
  let minutes = 0;
  let activeDays = 0;
  let bestDay = 0;

  for (const row of rows) {
    reviewsTotal += row.cards;
    newTotal += row.newCards;
    lapses += row.lapses;
    minutes += row.minutes;
    if (row.cards > 0) activeDays += 1;
    if (row.cards > bestDay) bestDay = row.cards;
  }

  const graded = reviewsTotal - newTotal;
  return {
    days: params.days,
    reviews: reviewsTotal,
    newCards: newTotal,
    minutes: Math.round(minutes),
    // Accuracy is measured over *reviews* and excludes first exposures: a brand
    // new card cannot be "retained" yet, so counting it would drag the number
    // down for a reason the user did nothing wrong to cause.
    accuracy: graded > 0 ? 1 - lapses / graded : 0,
    activeDays,
    bestDay,
  };
}