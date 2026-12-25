/**
 * Sending the queue home.
 *
 * A 200 from the sync endpoint means every event in that batch was accounted
 * for: applied, or explicitly skipped as duplicate/stale/missing. Either way it
 * is settled and must not be sent again -- the ledger makes a retry harmless,
 * but a retry is still one more round trip on a phone that may be about to lose
 * signal again. Only a failed request keeps the batch.
 */

import { api } from "../api";
import { dropReviews, dropTasks, queuedReviews, queuedTasks } from "./db";

const BATCH = 100;

export interface FlushResult {
  applied: number;
  pending: number;
  failed: boolean;
}

export async function pendingCount(): Promise<number> {
  const [reviews, tasks] = await Promise.all([queuedReviews(), queuedTasks()]);
  return reviews.length + tasks.length;
}

export async function flush(): Promise<FlushResult> {
  let applied = 0;
  let failed = false;
  const reviews = await queuedReviews();
  for (let index = 0; index < reviews.length; index += BATCH) {
    const slice = reviews.slice(index, index + BATCH);
    try {
      const result = await api.syncReviews(slice);
      applied += result.applied;
      await dropReviews(slice.map((event) => event.eventId));
    } catch {
      failed = true;
      break;
    }
  }
  const tasks = await queuedTasks();
  for (let index = 0; index < tasks.length; index += BATCH) {
    const slice = tasks.slice(index, index + BATCH);
    try {
      const result = await api.syncTasks(slice);
      applied += result.applied;
      await dropTasks(slice.map((event) => event.eventId));
    } catch {
      failed = true;
      break;
    }
  }
  return { applied, pending: await pendingCount(), failed };
}
