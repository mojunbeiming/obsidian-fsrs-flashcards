import assert from "node:assert/strict";
import { test } from "node:test";

import { ScanQueue } from "../.build/scanQueue.js";

/** A deferred promise, so a test can hold the work open on purpose. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a single call runs the work and returns its result", async () => {
  const queue = new ScanQueue({ run: async () => 42 });
  assert.equal(await queue.run(), 42);
});

test("two concurrent calls are serialised, never overlapped", async () => {
  // The property that matters: two scans merging into one card map orphan each
  // other's results, so they must not run at the same time.
  let running = 0;
  let maxConcurrent = 0;
  const queue = new ScanQueue({
    run: async () => {
      running += 1;
      maxConcurrent = Math.max(maxConcurrent, running);
      await tick();
      running -= 1;
      return "done";
    },
  });
  await Promise.all([queue.run(), queue.run(), queue.run()]);
  assert.equal(maxConcurrent, 1, `overlapped: ${maxConcurrent} at once`);
});

test("a queued call reports its OWN result, not the running one's", async () => {
  // The bug this pins. The first version returned a placeholder for a queued
  // call, so `await scan()` resolved before any scanning had happened and the
  // caller then looked for a card that did not exist yet.
  const first = deferred();
  let calls = 0;
  const queue = new ScanQueue({
    run: async () => {
      calls += 1;
      if (calls === 1) await first.promise;
      return calls;
    },
  });

  const a = queue.run();
  const b = queue.run();
  first.resolve();

  const [resultA, resultB] = await Promise.all([a, b]);
  assert.equal(resultA, 1);
  assert.equal(resultB, 2, "the queued call must have done its own work");
  assert.equal(calls, 2);
});

test("a queued call never resolves before its work has run", async () => {
  const first = deferred();
  let finished = 0;
  const queue = new ScanQueue({
    run: async () => {
      await first.promise;
      finished += 1;
      return finished;
    },
  });

  const a = queue.run();
  const b = queue.run();
  // `b` must still be pending while `a` holds the queue open.
  let bSettled = false;
  void b.then(() => {
    bSettled = true;
  });
  await tick();
  assert.equal(bSettled, false, "resolved before doing any work");

  first.resolve();
  await Promise.all([a, b]);
  assert.equal(bSettled, true);
});

test("merge runs for a queued call so nothing it learned is dropped", async () => {
  // A file that changed, or a request upgraded to a full scan, must survive the
  // wait. Dropping it means the queued scan runs with stale inputs.
  const first = deferred();
  const merged = [];
  let calls = 0;
  const queue = new ScanQueue({
    run: async () => {
      calls += 1;
      if (calls === 1) await first.promise;
      return calls;
    },
    merge: () => merged.push("merged"),
  });

  const a = queue.run();
  const b = queue.run();
  assert.deepEqual(merged, ["merged"], "merge should run as soon as the call queues");
  first.resolve();
  await Promise.all([a, b]);
  assert.equal(calls, 2);
});

test("the queue is free again after a failure", async () => {
  // A throwing scan must not wedge the queue forever: the next edit still has to
  // be scanned.
  let attempt = 0;
  const queue = new ScanQueue({
    run: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("scan failed");
      return "recovered";
    },
  });

  await assert.rejects(() => queue.run(), /scan failed/);
  assert.equal(queue.busy, false);
  assert.equal(await queue.run(), "recovered");
});

test("a call queued behind a failing scan still runs and reports its own result", async () => {
  // The realistic shape: a scan is in flight (so the second call really does
  // queue), and that scan then fails. The queued call must survive the failure
  // of the one it was waiting for.
  //
  // Note the hold: without it the first call fails synchronously enough that the
  // second never queues, and the test would pass while exercising nothing.
  const hold = deferred();
  let attempt = 0;
  const queue = new ScanQueue({
    run: async () => {
      attempt += 1;
      const mine = attempt;
      if (mine === 1) {
        await hold.promise;
        throw new Error("first failed");
      }
      return `attempt ${mine}`;
    },
  });

  const failing = queue.run();
  const following = queue.run(); // queues behind `failing`
  hold.resolve();

  await assert.rejects(() => failing, /first failed/);
  assert.equal(await following, "attempt 2");
});

test("busy reflects whether a scan is running", async () => {
  const first = deferred();
  const queue = new ScanQueue({ run: () => first.promise });
  assert.equal(queue.busy, false);
  const running = queue.run();
  assert.equal(queue.busy, true);
  first.resolve();
  await running;
  assert.equal(queue.busy, false);
});