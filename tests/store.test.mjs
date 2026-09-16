import assert from "node:assert/strict";
import { test } from "node:test";

import { FlashcardStore } from "../.build/store.js";
import { memoryFs, seen, reviewEntry, NOW } from "./_memfs.mjs";

function newStore(options = {}) {
  const fs = memoryFs();
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0, ...options });
  store.load();
  return { fs, store };
}

test("a fresh store is empty and reports no corruption", () => {
  const { store } = newStore();
  assert.equal(store.allCards.length, 0);
  assert.equal(store.report.corruptBackup, null);
  assert.equal(store.reviewCount(), 0);
});

test("a scan creates new cards with zeroed scheduling state", () => {
  const { store } = newStore();
  const result = store.syncScan([seen("c1"), seen("c2")], { now: NOW, fullSync: true });
  assert.deepEqual(result, { added: 2, updated: 0, orphaned: 0, restored: 0 });
  const card = store.card("c1");
  assert.equal(card.state, "new");
  assert.equal(card.due, NOW);
  assert.equal(card.reps, 0);
  assert.equal(card.stability, 0);
  assert.equal(card.suspended, false);
  assert.equal(card.orphaned, false);
});

test("a rescan preserves scheduling state and only refreshes descriptive fields", () => {
  // This is the property that makes it safe to rescan the whole vault on every
  // edit: a rescan must never reset a card's memory state.
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  const card = store.card("c1");
  card.state = "review";
  card.reps = 7;
  card.stability = 42;
  card.difficulty = 6.5;
  card.intervalDays = 30;
  card.due = "2026-06-01";

  store.syncScan([seen("c1", { deck: "英语", tags: ["x"], preview: "changed" })], {
    now: NOW,
    fullSync: true,
  });
  const after = store.card("c1");
  assert.equal(after.state, "review");
  assert.equal(after.reps, 7);
  assert.equal(after.stability, 42);
  assert.equal(after.intervalDays, 30);
  assert.equal(after.due, "2026-06-01");
  // ...while the descriptive fields do follow the note.
  assert.equal(after.deck, "英语");
  assert.deepEqual(after.tags, ["x"]);
  assert.equal(after.preview, "changed");
});

test("a card that disappears is orphaned, not deleted, so its history survives", () => {
  const { store } = newStore();
  store.syncScan([seen("c1"), seen("c2")], { now: NOW, fullSync: true });
  const result = store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  assert.equal(result.orphaned, 1);
  assert.equal(store.card("c2").orphaned, true);
  // Still present, so a rename or a temporarily unreadable note costs nothing.
  assert.ok(store.card("c2"));
});

test("orphaning is not reported twice on repeated scans", () => {
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.syncScan([], { now: NOW, fullSync: true });
  const second = store.syncScan([], { now: NOW, fullSync: true });
  assert.equal(second.orphaned, 0);
});

test("a card that comes back is restored rather than recreated", () => {
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.card("c1").reps = 9;
  store.syncScan([], { now: NOW, fullSync: true });
  assert.equal(store.card("c1").orphaned, true);
  const result = store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  assert.equal(result.restored, 1);
  assert.equal(store.card("c1").orphaned, false);
  assert.equal(store.card("c1").reps, 9, "history must survive the round trip");
});

test("a partial scan does not orphan cards it simply did not look at", () => {
  // A single-file rescan must be able to run without wiping the rest of the
  // vault's state -- that is exactly what a full sync is for.
  const { store } = newStore();
  store.syncScan([seen("c1", { file: "a.md" }), seen("c2", { file: "b.md" })], {
    now: NOW,
    fullSync: true,
  });
  const result = store.syncScan([seen("c1", { file: "a.md" })], { now: NOW, fullSync: false });
  assert.equal(result.orphaned, 0);
  assert.equal(store.card("c2").orphaned, false);
});

test("a partial scan prunes only the files it actually read", () => {
  // The bug this pins: a single-file rescan used to prune against *everything*
  // it had seen, so every card in every other note was marked missing at once.
  // It self-corrected on the next full scan, which is what made it nasty -- the
  // damage was real but temporary, and a session in between showed an empty
  // collection.
  const { store } = newStore();
  store.syncScan([seen("a1", { file: "a.md" }), seen("b1", { file: "b.md" })], {
    now: NOW,
    fullSync: true,
    files: ["a.md", "b.md"],
  });
  assert.equal(store.card("a1").orphaned, false);
  assert.equal(store.card("b1").orphaned, false);

  // Rescan a.md only, and have it no longer contain a1.
  const result = store.syncScan([], { now: NOW, fullSync: false, files: ["a.md"] });
  assert.equal(result.orphaned, 1);
  assert.equal(store.card("a1").orphaned, true, "a1 was in the scanned file and is gone");
  assert.equal(store.card("b1").orphaned, false, "b1 was never looked at");
});

test("a partial scan that sees nothing marks nothing", () => {
  // No files given means no scope, so there is nothing this scan can conclude.
  // Pruning on an empty scope would be the whole-collection bug in its purest
  // form, so it must be a no-op.
  const { store } = newStore();
  store.syncScan([seen("a1", { file: "a.md" })], { now: NOW, fullSync: true, files: ["a.md"] });
  const result = store.syncScan([], { now: NOW, fullSync: false, files: [] });
  assert.equal(result.orphaned, 0);
  assert.equal(store.card("a1").orphaned, false);
});

test("a full scan still prunes everything it did not see", () => {
  // The scope must not weaken the one scan that is allowed to conclude absence.
  const { store } = newStore();
  store.syncScan([seen("a1", { file: "a.md" }), seen("b1", { file: "b.md" })], {
    now: NOW,
    fullSync: true,
    files: ["a.md", "b.md"],
  });
  const result = store.syncScan([seen("a1", { file: "a.md" })], {
    now: NOW,
    fullSync: true,
    files: ["a.md", "b.md"],
  });
  assert.equal(result.orphaned, 1);
  assert.equal(store.card("b1").orphaned, true);
});

test("markFilesOrphaned only touches the named files", () => {
  const { store } = newStore();
  store.syncScan([seen("c1", { file: "a.md" }), seen("c2", { file: "b.md" })], {
    now: NOW,
    fullSync: true,
  });
  assert.equal(store.markFilesOrphaned(["a.md"]), 1);
  assert.equal(store.card("c1").orphaned, true);
  assert.equal(store.card("c2").orphaned, false);
});

test("remapFile follows a rename without losing state", () => {
  const { store } = newStore();
  store.syncScan([seen("c1", { file: "old.md" })], { now: NOW, fullSync: true });
  store.card("c1").reps = 4;
  assert.equal(store.remapFile("old.md", "new.md"), 1);
  assert.equal(store.card("c1").file, "new.md");
  assert.equal(store.card("c1").reps, 4);
  assert.equal(store.remapFile("nothing.md", "x.md"), 0);
});

test("answering a card advances it and appends exactly one log line", () => {
  const { fs, store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  const card = store.card("c1");
  store.applyReview({
    card,
    entry: reviewEntry(),
    next: { state: "learning", due: "2026-03-04T12:01:00Z", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 1 / 1440 },
  });

  const after = store.card("c1");
  assert.equal(after.state, "learning");
  assert.equal(after.reps, 1);
  assert.equal(after.lapses, 0);
  assert.equal(after.due, "2026-03-04T12:01:00Z");
  assert.equal(after.learningStep, 0);
  assert.equal(after.lastReview, "2026-03-04T12:00:00Z");

  const lines = fs.readFile("plugin/reviews.jsonl").trim().split("\n");
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.cardId, "c1");
  assert.equal(record.dueAfter, "2026-03-04T12:01:00Z");
  assert.equal(record.learningStepAfter, 0);
});

test("an Again answer increments lapses", () => {
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry({ rating: 1, stateBefore: "review", stateAfter: "relearning" }),
    next: { state: "relearning", due: "2026-03-04T12:10:00Z", learningStep: 0, stability: 1, difficulty: 7, intervalDays: 10 / 1440 },
  });
  assert.equal(store.card("c1").lapses, 1);
});

test("answering clears a bury issued earlier the same day", () => {
  // Otherwise the card is served, answered, and then immediately hidden again.
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.bury("c1", NOW);
  assert.equal(store.card("c1").buriedDay, NOW);
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "learning", due: "x", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 0.001 },
  });
  assert.equal(store.card("c1").buriedDay, null);
});

test("undo restores the exact pre-answer state", () => {
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  const before = { ...store.card("c1") };

  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "review", due: "2026-03-14", learningStep: null, stability: 12, difficulty: 5, intervalDays: 10 },
  });
  assert.equal(store.card("c1").state, "review");

  const undone = store.undoLast();
  assert.equal(undone.undone, true);
  assert.equal(undone.cardId, "c1");
  const after = store.card("c1");
  assert.equal(after.state, before.state);
  assert.equal(after.due, before.due);
  assert.equal(after.stability, before.stability);
  assert.equal(after.difficulty, before.difficulty);
  assert.equal(after.intervalDays, before.intervalDays);
  assert.equal(after.learningStep, before.learningStep);
  assert.equal(after.reps, 0);
  assert.equal(after.lastReview, null);
});

test("undo of a second answer restores the first answer's result", () => {
  // The round trip that a naive implementation gets wrong: it restores the
  // card to its *original* state instead of to the state the earlier answer
  // left it in, losing a learning step.
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry({ reviewedAt: "2026-03-04T12:00:00Z" }),
    next: { state: "learning", due: "2026-03-04T12:01:00Z", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 1 / 1440 },
  });
  const afterFirst = { ...store.card("c1") };

  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry({ reviewedAt: "2026-03-04T12:01:00Z", stateBefore: "learning", stateAfter: "learning" }),
    next: { state: "learning", due: "2026-03-04T12:11:00Z", learningStep: 1, stability: 3, difficulty: 5, intervalDays: 10 / 1440 },
  });
  assert.equal(store.card("c1").learningStep, 1);

  store.undoLast();
  const restored = store.card("c1");
  assert.equal(restored.state, afterFirst.state);
  assert.equal(restored.due, afterFirst.due);
  assert.equal(restored.learningStep, 0);
  assert.equal(restored.stability, afterFirst.stability);
  assert.equal(restored.reps, 1);
});

test("undo marks the log entry undone instead of deleting it", () => {
  const { fs, store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "learning", due: "x", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 0.001 },
  });
  store.undoLast();
  const records = fs
    .readFile("plugin/reviews.jsonl")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  // The history stays a faithful record: the original line is still there, and
  // a marked copy was appended. Consumers skip undone entries.
  assert.ok(records.some((record) => record.undone === true));
  assert.equal(store.reviews.filter((entry) => !entry.undone).length, 0);
});

test("undo with nothing to undo is a no-op", () => {
  const { store } = newStore();
  assert.deepEqual(store.undoLast(), { undone: false });
});

test("answeredOn reports the cards of a day and skips undone ones", () => {
  const { store } = newStore();
  store.syncScan([seen("c1"), seen("c2"), seen("c3")], { now: NOW, fullSync: true });
  for (const id of ["c1", "c2"]) {
    store.applyReview({
      card: store.card(id),
      entry: reviewEntry({ reviewedAt: "2026-03-04T12:00:00Z" }),
      next: { state: "learning", due: "x", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 0.001 },
    });
  }
  assert.deepEqual([...store.answeredOn(NOW)].sort(), ["c1", "c2"]);
  store.undoLast();
  assert.deepEqual([...store.answeredOn(NOW)], ["c1"]);
  assert.deepEqual([...store.answeredOn("2026-03-05")], []);
});

test("stillNewToday is empty when state and log agree", () => {
  // The normal case: answering a new card moves it to learning, so its state
  // already records that it has been introduced and the queue needs no help.
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "learning", due: "2026-03-04T12:01:00Z", learningStep: 0, stability: 2, difficulty: 5, intervalDays: 1 / 1440 },
  });
  assert.equal(store.card("c1").state, "learning");
  assert.deepEqual([...store.stillNewToday(NOW)], []);
});

test("stillNewToday reports a card whose state and log disagree", () => {
  // The case the guard exists for: it was answered (the log says so) but is
  // still marked new. Re-serving it would waste the user's time and spend a
  // daily new-card slot on a repeat.
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "new", due: NOW, learningStep: null, stability: 0, difficulty: 0, intervalDays: 0 },
  });
  assert.deepEqual([...store.stillNewToday(NOW)], ["c1"]);
  // And it is day-scoped: yesterday's inconsistency is not today's problem.
  assert.deepEqual([...store.stillNewToday("2026-03-05")], []);
});

test("an undone answer is not treated as having introduced the card", () => {
  const { store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.applyReview({
    card: store.card("c1"),
    entry: reviewEntry(),
    next: { state: "new", due: NOW, learningStep: null, stability: 0, difficulty: 0, intervalDays: 0 },
  });
  store.undoLast();
  assert.deepEqual([...store.stillNewToday(NOW)], []);
});

test("suspend, reset and bury are persisted in the snapshot", () => {
  const { fs, store } = newStore();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.setSuspended("c1", true);
  store.save();
  const snapshot = JSON.parse(fs.readFile("plugin/data.json"));
  assert.equal(snapshot.cards.c1.suspended, true);
  assert.equal(snapshot.schemaVersion, 1);
});

test("state survives a save and reload", () => {
  const fs = memoryFs();
  const first = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  first.load();
  first.syncScan([seen("c1", { deck: "英语" })], { now: NOW, fullSync: true });
  first.applyReview({
    card: first.card("c1"),
    entry: reviewEntry(),
    next: { state: "review", due: "2026-03-14", learningStep: null, stability: 12, difficulty: 5, intervalDays: 10 },
  });
  first.updateSettings({ newPerDay: 7 });
  first.save();

  const second = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  const report = second.load();
  assert.equal(report.cards, 1);
  assert.equal(report.reviews, 1);
  assert.equal(second.card("c1").state, "review");
  assert.equal(second.card("c1").due, "2026-03-14");
  assert.equal(second.card("c1").reps, 1);
  assert.equal(second.card("c1").deck, "英语");
  assert.equal(second.settings.newPerDay, 7);
});

test("a corrupt snapshot is backed up and the store still starts", () => {
  const fs = memoryFs();
  fs.writeFile("plugin/data.json", "{ not json at all");
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  const report = store.load();
  assert.ok(report.corruptBackup, "a backup path must be reported to the user");
  assert.ok(fs.readFile(report.corruptBackup).includes("not json"));
  // And the plugin is usable rather than dead: defaults, no cards.
  assert.equal(store.allCards.length, 0);
  assert.equal(store.settings.newPerDay, 20);
});

test("settings from an older version are backfilled with defaults", () => {
  const fs = memoryFs();
  fs.writeFile("plugin/data.json", JSON.stringify({ schemaVersion: 1, settings: { newPerDay: 3 } }));
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  assert.equal(store.settings.newPerDay, 3);
  // Missing keys must not arrive as undefined: a missing learningSteps would
  // take the study pane down on the first card.
  assert.deepEqual(store.settings.learningSteps, [1, 10]);
  assert.equal(store.settings.desiredRetention, 0.9);
  assert.equal(store.settings.clozeEnabled, true);
});

test("a settings value of the wrong type is ignored rather than trusted", () => {
  const fs = memoryFs();
  fs.writeFile(
    "plugin/data.json",
    JSON.stringify({ settings: { newPerDay: "lots", learningSteps: 5, noteTags: "x" } }),
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  assert.equal(store.settings.newPerDay, 20);
  assert.deepEqual(store.settings.learningSteps, [1, 10]);
  assert.deepEqual(store.settings.noteTags, ["flashcards", "flashcard", "anki"]);
});

test("a truncated last log line costs one record, not the whole history", () => {
  const fs = memoryFs();
  fs.writeFile(
    "plugin/reviews.jsonl",
    '{"id":"r1","cardId":"c1","day":"2026-03-04","rating":3}\n{"id":"r2","cardId":"c1","day":"2026-03-0',
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  const report = store.load();
  assert.equal(report.reviews, 1);
  assert.equal(report.skippedReviewLines, 1);
});

test("settings round-trip without the removed per-deck fields", () => {
  // There used to be per-deck new/review limits here. They had no UI, no caller
  // and no consumer -- nothing ever passed them to the queue builder -- so they
  // were removed rather than left as a feature the settings text promised. A
  // `data.json` written by that version must still load, and the stale key must
  // not survive a rewrite.
  const fs = memoryFs();
  fs.writeFile(
    "plugin/data.json",
    JSON.stringify({
      schemaVersion: 1,
      settings: { newPerDay: 9 },
      decks: [{ id: "英语", name: "英语", newPerDay: 3, reviewsPerDay: 30 }],
      cards: {},
    }),
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  assert.equal(store.settings.newPerDay, 9, "known settings still load");

  // A mutation is what schedules a write; `save()` alone only flushes a pending
  // one, so without this the assertion below would read the *original* file and
  // pass for the wrong reason.
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  store.save();

  const written = JSON.parse(fs.readFile("plugin/data.json"));
  assert.equal(written.decks, undefined, "the removed field is not written back");
  assert.equal(written.settings.newPerDay, 9);
  assert.equal(written.cards.c1.id, "c1");
});
test("change listeners fire on mutation and can be removed", () => {
  const { store } = newStore();
  let calls = 0;
  const off = store.subscribe(() => {
    calls += 1;
  });
  store.syncScan([seen("c1")], { now: NOW, fullSync: true });
  assert.ok(calls > 0);
  off();
  const before = calls;
  store.setSuspended("c1", true);
  assert.equal(calls, before, "listener should not fire after unsubscribe");
});

test("a throwing listener does not stop the others", () => {
  const { store } = newStore();
  let reached = false;
  store.subscribe(() => {
    throw new Error("boom");
  });
  store.subscribe(() => {
    reached = true;
  });
  assert.doesNotThrow(() => store.syncScan([seen("c1")], { now: NOW, fullSync: true }));
  assert.equal(reached, true);
});

test("a data.json carrying the removed check-in field still loads", () => {
  // Check-in notes (a per-day mood and note) were declared, persisted, loaded
  // and tested -- and never called by anything: the streak strip computes from
  // the review log instead. Removed rather than kept as infrastructure with no
  // consumer, but an older file must still open without complaint.
  const fs = memoryFs();
  fs.writeFile(
    "plugin/data.json",
    JSON.stringify({
      schemaVersion: 1,
      settings: { newPerDay: 5 },
      cards: { c1: { id: "c1", file: "a.md", deck: "Default", state: "new", due: NOW } },
      checkins: { "2026-03-04": { note: "kept", mood: "calm", updatedAt: "x" } },
    }),
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  assert.equal(store.settings.newPerDay, 5);
  assert.equal(store.allCards.length, 1, "cards still load alongside the unknown field");

  store.syncScan([seen("c2")], { now: NOW, fullSync: false, files: ["b.md"] });
  store.save();
  const written = JSON.parse(fs.readFile("plugin/data.json"));
  assert.equal(written.checkins, undefined, "the removed field is not written back");
  assert.equal(written.settings.newPerDay, 5);
});

test("a write by another window is detected before this one overwrites it", () => {
  // Two Obsidian windows on one vault each hold a full copy of the card state.
  // Without this check the second window to save silently discards every answer
  // recorded in the first -- no error, and the only symptom is reviews that seem
  // to have reverted.
  const fs = memoryFs();
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true, files: ["a.md"] });
  store.save();
  assert.equal(store.checkExternalChange(), false, "our own write is not an external change");

  // Another window writes the file.
  fs.writeFile("plugin/data.json", JSON.stringify({ schemaVersion: 1, settings: {}, cards: {} }));

  // A detected external change is reported, and the store does not claim it was
  // ours. It stays flagged so the plugin can warn the user.
  assert.equal(store.checkExternalChange(), true);
});

test("the external-change flag is recorded, not just returned", () => {
  // `writeNow` calls the check; the flag is what the plugin polls to raise a
  // warning, so returning true without setting it would make the warning never
  // fire.
  const fs = memoryFs();
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  store.syncScan([seen("c1")], { now: NOW, fullSync: true, files: ["a.md"] });
  store.save();
  fs.writeFile("plugin/data.json", JSON.stringify({ schemaVersion: 1, settings: {}, cards: {} }));
  store.checkExternalChange();
  assert.equal(store.externalChange, true);
});

// -- v0.2: authoring cards in the studio ------------------------------------

const content = (kind = "recall", extra = {}) => ({
  kind,
  promptSource: "inline",
  promptInline: "资本主义的本质目的是什么？",
  answer: "榨取剩余价值",
  ...extra,
});

function addCard(store, overrides = {}) {
  return store.addCard({
    id: "b:notes/a.md#sfc-1",
    deck: "政治",
    content: content(),
    links: [{ file: "notes/a.md", blockId: "sfc-1", quote: "资本主义的本质", role: "primary" }],
    preview: "资本主义的本质",
    now: NOW,
    ...overrides,
  });
}

test("a studio card starts new and keeps what it was given", () => {
  const { store } = newStore();
  const card = addCard(store);
  assert.equal(card.state, "new");
  assert.equal(card.due, NOW);
  assert.equal(card.deck, "政治");
  assert.equal(card.questionKind, "recall");
  assert.equal(card.content.answer, "榨取剩余价值");
  assert.equal(card.block, "sfc-1");
  assert.equal(card.linkState, "linked");
  assert.equal(store.allCards.length, 1);
});

test("the same id cannot be created twice", () => {
  // The id comes from the marker, so making a second card from the same passage
  // is a new id only because the studio generates one; a collision means a bug
  // upstream, and silently overwriting would lose a schedule.
  const { store } = newStore();
  addCard(store);
  assert.throws(() => addCard(store), /已经存在/);
});

test("editing a card keeps its schedule and its id", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({
    card,
    entry: reviewEntry({ rating: 3 }),
    next: { state: "review", due: "2026-03-20", learningStep: null, stability: 9, difficulty: 5, intervalDays: 9 },
  });
  const before = store.card(card.id);
  assert.equal(before.state, "review");
  assert.equal(before.stability, 9);

  store.updateCard(card.id, { content: content("recall", { answer: "改过的答案" }), now: "2026-03-05" });
  const after = store.card(card.id);
  assert.equal(after.id, before.id);
  assert.equal(after.state, "review");
  assert.equal(after.stability, 9);
  assert.equal(after.due, "2026-03-20");
  assert.equal(after.content.answer, "改过的答案");
  assert.equal(after.updatedAt, "2026-03-05");
});

test("editing a card cannot change its question kind silently", () => {
  // `questionKind` is the redundant copy the queue and the badge read, so it has
  // to follow the content rather than drift away from it.
  const { store } = newStore();
  const card = addCard(store);
  store.updateCard(card.id, { content: content("choice", { options: [{ text: "甲", correct: true }] }), now: NOW });
  assert.equal(store.card(card.id).questionKind, "choice");
});

test("a card can be removed, and only a real removal counts", () => {
  const { store } = newStore();
  const card = addCard(store);
  assert.equal(store.removeCard("nope"), false);
  assert.equal(store.removeCard(card.id), true);
  assert.equal(store.allCards.length, 0);
});

test("cards are found by the marker they were made from", () => {
  const { store } = newStore();
  addCard(store, {
    id: "b:notes/a.md#sfc-1",
    links: [{ file: "notes/a.md", blockId: "sfc-1", quote: "资本主义的本质", role: "primary" }],
  });
  addCard(store, {
    id: "b:notes/a.md#sfc-9",
    links: [{ file: "notes/a.md", blockId: "sfc-9", quote: "另一个段落", role: "primary" }],
  });
  const block = store.cardsForBlock("notes/a.md", "sfc-1");
  assert.equal(block.length, 1);
  assert.equal(block[0].id, "b:notes/a.md#sfc-1");
  assert.equal(store.cardsForBlock("notes/b.md", "sfc-1").length, 0);
});

test("the block index answers the badge count without a scan", () => {
  const { store } = newStore();
  addCard(store, { id: "c1" });
  addCard(store, { id: "c2" });
  const index = store.blockIndex();
  const key = [...index.keys()][0];
  assert.equal(key.includes("notes/a.md"), true);
  assert.equal(index.get(key).length, 2);
});
test("a marker can be renamed by pointing the card at the new one", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.rebindCard(card.id, [{ file: "notes/a.md", blockId: "卡-英语-01", quote: "资本主义的本质", role: "primary" }], NOW);
  const after = store.card(card.id);
  assert.equal(after.block, "卡-英语-01");
  assert.equal(after.linkState, "linked");
  assert.equal(store.cardsForBlock("notes/a.md", "卡-英语-01").length, 1);
  assert.equal(store.cardsForBlock("notes/a.md", "sfc-1").length, 0);
});

test("a link check records the outcome and follows a moved marker", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.markLinks([
    { cardId: card.id, state: "moved", movedTo: "卡-01", quote: "资本主义的本质", contentHash: "abc", line: 12 },
  ]);
  const after = store.card(card.id);
  assert.equal(after.linkState, "moved");
  assert.equal(after.block, "卡-01");
  assert.equal(after.links[0].blockId, "卡-01");
  assert.equal(after.links[0].line, 12);
});

test("a missing source does not delete the card", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.markLinks([{ cardId: card.id, state: "missing" }]);
  const after = store.card(card.id);
  assert.equal(after.linkState, "missing");
  assert.equal(store.allCards.length, 1);
  // The stored material is still there to show, which is the whole reason the
  // card survives its source.
  assert.equal(after.links[0].quote, "资本主义的本质");
});

test("a wrong answer resets the correct streak and counts the mistake", () => {
  const { store } = newStore();
  const card = addCard(store);
  const next = { state: "relearning", due: "2026-03-04T13:00:00Z", learningStep: 0, stability: 3, difficulty: 5, intervalDays: 1 };
  store.applyReview({ card, entry: reviewEntry({ rating: 3 }), next });
  store.applyReview({ card, entry: reviewEntry({ rating: 3 }), next });
  assert.equal(store.card(card.id).correctStreak, 2);
  store.applyReview({ card, entry: reviewEntry({ rating: 1 }), next });
  assert.equal(store.card(card.id).correctStreak, 0);
  assert.equal(store.card(card.id).wrongCount, 1);
  assert.equal(store.card(card.id).dismissed, false);
});

test("a hard answer still counts as getting it", () => {
  // "I got it, slowly" is still getting it: only Again breaks the run, or the
  // wrong list would never clear for anyone who rates honestly.
  const { store } = newStore();
  const card = addCard(store);
  const next = { state: "review", due: "2026-04-01", learningStep: null, stability: 9, difficulty: 5, intervalDays: 9 };
  store.applyReview({ card, entry: reviewEntry({ rating: 2 }), next });
  assert.equal(store.card(card.id).correctStreak, 1);
});

test("a v0.1 card is migrated on load rather than dropped", () => {
  const fs = memoryFs();
  fs.writeFile(
    "plugin/data.json",
    JSON.stringify({
      schemaVersion: 1,
      settings: {},
      cards: {
        "h:abc-def": {
          file: "notes/old.md",
          kind: "basic",
          deck: "Default",
          tags: [],
          state: "review",
          due: "2026-03-01",
          stability: 12,
          difficulty: 5,
          reps: 4,
          lapses: 1,
          intervalDays: 12,
          lastReview: "2026-02-17T12:00:00Z",
          suspended: false,
          preview: "旧卡片",
        },
      },
    }),
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  const card = store.card("h:abc-def");
  assert.equal(store.migrated, 1);
  assert.equal(card.questionKind, "recall");
  assert.equal(card.content.kind, "recall");
  assert.equal(card.content.promptSource, "live");
  // The schedule is untouched: a migration is not an excuse to reset anything.
  assert.equal(card.state, "review");
  assert.equal(card.stability, 12);
  assert.equal(card.reps, 4);
  // And the old field stays, so a downgrade still reads the card.
  assert.equal(card.kind, "basic");
});

test("a cloze card from v0.1 migrates to a fill-in-the-blank", () => {
  const fs = memoryFs();
  fs.writeFile(
    "plugin/data.json",
    JSON.stringify({
      schemaVersion: 1,
      settings: {},
      cards: {
        c1: {
          file: "notes/old.md",
          kind: "cloze",
          clozeOrd: 1,
          deck: "Default",
          tags: [],
          state: "new",
          due: NOW,
          reps: 0,
          lapses: 0,
          intervalDays: 0,
          stability: 0,
          difficulty: 0,
          lastReview: null,
          suspended: false,
        },
      },
    }),
  );
  const store = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  store.load();
  assert.equal(store.card("c1").questionKind, "blank");
});

test("a card that is already v0.2 is not counted as migrated", () => {
  const { fs, store } = newStore();
  addCard(store);
  store.save();
  const reopened = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  reopened.load();
  assert.equal(reopened.migrated, 0);
  assert.equal(reopened.allCards.length, 1);
  assert.equal(reopened.card("b:notes/a.md#sfc-1").content.answer, "榨取剩余价值");
});

test("two windows answering different cards keep each other's answers", () => {
  // v0.1 warned here, because taking the whole file from whoever wrote last
  // threw away the other window's work. Cards are now merged per id, newest
  // `updatedAt` winning, which makes the ordinary case -- two windows, two
  // different cards -- safe.
  const { fs, store } = newStore();
  addCard(store, { id: "c1" });
  addCard(store, { id: "c2" });
  store.save();

  // The other window answers c2 and writes.
  const theirs = JSON.parse(fs.readFile("plugin/data.json"));
  theirs.cards.c2.state = "review";
  theirs.cards.c2.stability = 21;
  theirs.cards.c2.updatedAt = "2099-01-01T00:00:00Z";
  fs.writeFile("plugin/data.json", JSON.stringify(theirs));

  // We answer c1 and write, noticing their change on the way.
  const c1 = store.card("c1");
  store.applyReview({
    card: c1,
    entry: reviewEntry({ rating: 3 }),
    next: { state: "review", due: "2026-03-20", learningStep: null, stability: 9, difficulty: 5, intervalDays: 9 },
  });
  store.save();

  const written = JSON.parse(fs.readFile("plugin/data.json"));
  assert.equal(written.cards.c2.stability, 21, "their answer survived");
  assert.equal(written.cards.c1.state, "review", "our answer survived");
});

test("a card only the other window knows about is adopted", () => {
  const { fs, store } = newStore();
  addCard(store, { id: "c1" });
  store.save();
  const theirs = JSON.parse(fs.readFile("plugin/data.json"));
  theirs.cards.theirs = {
    file: "notes/b.md",
    kind: "basic",
    deck: "Default",
    tags: [],
    state: "new",
    due: NOW,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    intervalDays: 0,
    lastReview: null,
    suspended: false,
    updatedAt: "2099-01-01T00:00:00Z",
  };
  fs.writeFile("plugin/data.json", JSON.stringify(theirs));
  store.updateSettings({ deckFilter: "触发一次写入" });
  store.save();
  assert.ok(store.card("theirs"), "the other window's new card is adopted");
  const written = JSON.parse(fs.readFile("plugin/data.json"));
  assert.ok(written.cards.theirs);
  assert.ok(written.cards.c1, "and ours is not dropped in the process");
});

test("an older version of a card never overwrites a newer one", () => {
  const { fs, store } = newStore();
  const card = addCard(store);
  store.updateCard(card.id, { now: "2099-01-01T00:00:00Z", preview: "ours is newer" });
  store.save();
  const theirs = JSON.parse(fs.readFile("plugin/data.json"));
  theirs.cards[card.id].preview = "theirs is older";
  theirs.cards[card.id].updatedAt = "2000-01-01T00:00:00Z";
  fs.writeFile("plugin/data.json", JSON.stringify(theirs));
  store.updateSettings({ deckFilter: "触发一次写入" });
  store.save();
  assert.equal(store.card(card.id).preview, "ours is newer");
});
// -- v0.2: the sprint path, and counters that follow the log ----------------

const scheduled = {
  state: "review",
  due: "2026-04-01",
  learningStep: null,
  stability: 12,
  difficulty: 5,
  intervalDays: 12,
};

test("a log-only answer is recorded without moving the schedule", () => {
  // The wrong-answer sprint with `wrongSprintWrites` off. The drill is real
  // work and belongs in the history; feeding a burst of same-minute drilling
  // into FSRS would distort the intervals it is built on.
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 3 }), next: scheduled });
  const before = store.card(card.id);

  const entry = store.applyReview({
    card: before,
    entry: reviewEntry({ rating: 1, sprint: true, response: "C", judgedBy: "auto" }),
    next: null,
  });

  const after = store.card(card.id);
  assert.equal(after.state, before.state);
  assert.equal(after.due, before.due);
  assert.equal(after.stability, before.stability);
  assert.equal(after.intervalDays, before.intervalDays);
  assert.equal(after.lastReview, before.lastReview);
  // But the answer itself is in the log, with what was answered.
  assert.equal(entry.sprint, true);
  assert.equal(entry.response, "C");
  assert.equal(entry.judgedBy, "auto");
  // And it carries no `dueAfter`, which is what tells an undo to skip it.
  assert.equal(entry.dueAfter, undefined);
  assert.equal(store.reviews.length, 2);
});

test("a log-only answer still counts as a rep, because it happened", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 3, sprint: true }), next: null });
  assert.equal(store.card(card.id).reps, 1);
});

test("a log-only mistake still puts the card on the wrong list", () => {
  // Otherwise a sprint would never add anything to the list it is drilling.
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 1, sprint: true }), next: null });
  const after = store.card(card.id);
  assert.equal(after.wrongCount, 1);
  assert.equal(after.correctStreak, 0);
  assert.equal(after.dismissed, false);
});

test("undoing a log-only answer puts the counters back", () => {
  // Counters are derived, so the undo recomputes them from the log that is
  // left. Decrementing instead would leave `wrongCount` describing an answer
  // that no longer happened -- and for a log-only entry, which never moved the
  // schedule, the mismatch is visible: `reps` went back down while the mistake
  // count stayed up.
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 1, sprint: true }), next: null });
  assert.equal(store.card(card.id).wrongCount, 1);
  assert.equal(store.card(card.id).reps, 1);

  const undone = store.undoLast();
  assert.equal(undone.undone, true);
  const after = store.card(card.id);
  assert.equal(after.wrongCount, 0);
  assert.equal(after.reps, 0);
  assert.equal(after.correctStreak, 0);
});

test("undoing a scheduled answer restores the counters it moved", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 1 }), next: scheduled });
  assert.equal(store.card(card.id).wrongCount, 1);
  assert.equal(store.card(card.id).correctStreak, 0);
  store.undoLast();
  assert.equal(store.card(card.id).wrongCount, 0);
  assert.equal(store.card(card.id).reps, 0);
});

test("a correct streak is recomputed, not guessed, after an undo", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 3 }), next: scheduled });
  store.applyReview({ card, entry: reviewEntry({ rating: 3 }), next: scheduled });
  store.applyReview({ card, entry: reviewEntry({ rating: 1 }), next: scheduled });
  assert.equal(store.card(card.id).correctStreak, 0);
  store.undoLast(); // the mistake
  assert.equal(store.card(card.id).correctStreak, 2);
  assert.equal(store.card(card.id).wrongCount, 0);
});

test("dismissing takes a card off the wrong list and back on request", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 1 }), next: scheduled });
  assert.equal(store.dismiss(card.id, true), true);
  assert.equal(store.card(card.id).dismissed, true);
  assert.equal(store.dismiss(card.id, false), true);
  assert.equal(store.card(card.id).dismissed, false);
  assert.equal(store.dismiss("nope", true), false);
});

test("a new mistake un-dismisses, so dismissing cannot silence a card forever", () => {
  const { store } = newStore();
  const card = addCard(store);
  store.applyReview({ card, entry: reviewEntry({ rating: 1 }), next: scheduled });
  store.dismiss(card.id, true);
  store.applyReview({ card: store.card(card.id), entry: reviewEntry({ rating: 1 }), next: scheduled });
  assert.equal(store.card(card.id).dismissed, false);
});

// -- v0.2: moving cards and decks -------------------------------------------

const deckCard = (store, id, deck) =>
  store.addCard({
    id,
    deck,
    content: content(),
    links: [],
    preview: id,
    now: NOW,
    file: "notes/a.md",
  });

test("a card can be moved to another deck without losing its schedule", () => {
  const { store } = newStore();
  const card = deckCard(store, "c1", "英语");
  store.applyReview({
    card,
    entry: reviewEntry({ rating: 3 }),
    next: { state: "review", due: "2026-04-01", learningStep: null, stability: 12, difficulty: 5, intervalDays: 12 },
  });

  assert.equal(store.moveCard("c1", "英语::词根", "2026-03-05"), true);
  const after = store.card("c1");
  assert.equal(after.deck, "英语::词根");
  assert.equal(after.updatedAt, "2026-03-05");
  // Moving a card is a filing decision, not evidence about memory.
  assert.equal(after.state, "review");
  assert.equal(after.stability, 12);
  assert.equal(after.due, "2026-04-01");
});

test("moving a card where it already is does nothing", () => {
  const { store } = newStore();
  deckCard(store, "c1", "英语");
  assert.equal(store.moveCard("c1", "英语", NOW), false);
  assert.equal(store.moveCard("missing", "英语", NOW), false);
});

test("moving a deck rewrites the prefix of every card under it", () => {
  const { store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语::词根");
  deckCard(store, "c", "英语::词根::希腊");
  deckCard(store, "d", "政治");

  const moved = store.moveDeckCards("英语", "语言::英语", NOW);
  assert.equal(moved, 3);
  assert.equal(store.card("a").deck, "语言::英语");
  assert.equal(store.card("b").deck, "语言::英语::词根");
  assert.equal(store.card("c").deck, "语言::英语::词根::希腊");
  // A deck that merely shares a prefix must not be dragged along: `英语语法` is
  // not inside `英语`, and a `startsWith` rewrite would move it.
  assert.equal(store.card("d").deck, "政治");
});

test("moving a deck leaves cards outside it alone", () => {
  const { store } = newStore();
  deckCard(store, "inside", "A::B");
  deckCard(store, "outside", "AB");
  assert.equal(store.moveDeckCards("A", "C", NOW), 1);
  assert.equal(store.card("inside").deck, "C::B");
  assert.equal(store.card("outside").deck, "AB");
});

test("a deck move that changes nothing reports zero", () => {
  const { store } = newStore();
  deckCard(store, "a", "英语");
  assert.equal(store.moveDeckCards("英语", "英语", NOW), 0);
  assert.equal(store.moveDeckCards("不存在的牌组", "X", NOW), 0);
});
// -- v0.3: the manual study order -------------------------------------------

test("reordering writes 1..n and leaves the schedule alone", () => {
  const { store } = newStore();
  const first = deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  deckCard(store, "c", "英语");
  store.applyReview({
    card: first,
    entry: reviewEntry({ rating: 3 }),
    next: { state: "review", due: "2026-04-01", learningStep: null, stability: 12, difficulty: 5, intervalDays: 12 },
  });

  const changed = store.reorderCards(["c", "a", "b"], NOW);
  assert.equal(changed, 3);
  assert.equal(store.card("c").position, 1);
  assert.equal(store.card("a").position, 2);
  assert.equal(store.card("b").position, 3);
  // Ordering is a filing decision, not evidence about memory.
  assert.equal(store.card("a").state, "review");
  assert.equal(store.card("a").stability, 12);
  assert.equal(store.card("a").due, "2026-04-01");
});

test("an id that no longer exists is skipped rather than leaving a hole", () => {
  // The caller counts what it is told; a phantom id must not consume a number.
  const { store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  const changed = store.reorderCards(["a", "ghost", "b"], NOW);
  assert.equal(changed, 2);
  assert.equal(store.card("a").position, 1);
  assert.equal(store.card("b").position, 2);
});

test("reordering with the same order changes nothing", () => {
  const { store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  assert.equal(store.reorderCards(["a", "b"], NOW), 2);
  assert.equal(store.reorderCards(["a", "b"], NOW), 0, "already in that order");
});

test("an empty order is a no-op, not a crash", () => {
  const { store } = newStore();
  deckCard(store, "a", "英语");
  assert.equal(store.reorderCards([], NOW), 0);
  assert.equal(store.repositionCards([], 1, 10, NOW), 0);
});

test("repositioning spreads the cards out on a step", () => {
  // The gap is the point: with a step of 10, a card can be inserted between 20
  // and 30 later without renumbering anything.
  const { store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  deckCard(store, "c", "英语");
  assert.equal(store.repositionCards(["a", "b", "c"], 10, 10, NOW), 3);
  assert.equal(store.card("a").position, 10);
  assert.equal(store.card("b").position, 20);
  assert.equal(store.card("c").position, 30);
});

test("a nonsense step falls back to one rather than dividing by zero", () => {
  const { store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  store.repositionCards(["a", "b"], 1, 0, NOW);
  assert.equal(store.card("a").position, 1);
  assert.equal(store.card("b").position, 2);
  store.repositionCards(["a", "b"], Number.NaN, Number.NaN, NOW);
  assert.equal(store.card("a").position, 1);
  assert.equal(store.card("b").position, 2);
  // A negative step is read as its magnitude: a backwards arrangement is not
  // something the interface can express, and silently reversing the list would
  // be a surprising way to handle a typo.
  store.repositionCards(["a", "b"], 1, -5, NOW);
  assert.equal(store.card("b").position, 6);
});

test("positions survive a save and reload", () => {
  const { fs, store } = newStore();
  deckCard(store, "a", "英语");
  deckCard(store, "b", "英语");
  store.reorderCards(["b", "a"], NOW);
  store.save();
  const reopened = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  reopened.load();
  assert.equal(reopened.card("b").position, 1);
  assert.equal(reopened.card("a").position, 2);
});
// -- link changes -------------------------------------------------------------

test("setCardLinks retargets a card without changing its id or schedule", () => {
  const { store } = newStore();
  const card = addCard(store);
  card.state = "review";
  card.reps = 7;
  const link = { file: "notes/b.md", blockId: "卡-02", quote: "剩余价值", role: "primary" };
  const updated = store.setCardLinks(card.id, [link], "2026-03-05");
  assert.equal(updated.id, card.id);
  assert.equal(updated.state, "review");
  assert.equal(updated.reps, 7);
  assert.equal(updated.file, "notes/b.md");
  assert.equal(updated.block, "卡-02");
  assert.equal(updated.linkState, "linked");
  assert.equal(store.cardsForBlock("notes/a.md", "sfc-1").length, 0);
  assert.equal(store.cardsForBlock("notes/b.md", "卡-02").length, 1);
});

test("an empty link list detaches a card but keeps its file as a fallback", () => {
  const { store } = newStore();
  const card = addCard(store);
  const updated = store.setCardLinks(card.id, [], "2026-03-05");
  assert.deepEqual(updated.links, []);
  assert.equal(updated.block, undefined);
  assert.equal(updated.linkState, undefined);
  // Kept so "打开来源" still has a path to fall back to.
  assert.equal(updated.file, "notes/a.md");
});

test("detaching one of two cards on a block leaves the other linked", () => {
  const { store } = newStore();
  const first = addCard(store, { id: "b:notes/a.md#sfc-1" });
  const second = addCard(store, { id: "b:notes/a.md#sfc-1-2" });
  store.setCardLinks(first.id, [], "2026-03-05");
  assert.equal(store.card(first.id).linkState, undefined);
  assert.equal(store.card(second.id).linkState, "linked");
  assert.deepEqual(store.cardsForBlock("notes/a.md", "sfc-1").map((card) => card.id), [second.id]);
});

test("a stale link write is refused rather than clobbering a newer edit", () => {
  const { store } = newStore();
  const card = addCard(store);
  // `updatedAt` is NOW from the helper; an older timestamp must not win.
  const stale = store.setCardLinks(card.id, [], "1999-01-01");
  assert.equal(stale, null);
  assert.equal(store.card(card.id).links.length, 1);
});

test("writing the same link again is harmless", () => {
  const { store } = newStore();
  const card = addCard(store);
  const before = JSON.stringify(store.card(card.id).links);
  store.setCardLinks(card.id, card.links.map((link) => ({ ...link })), NOW);
  assert.equal(JSON.stringify(store.card(card.id).links), before);
});

test("setCardLinks on a missing card reports null instead of inventing one", () => {
  const { store } = newStore();
  assert.equal(store.setCardLinks("nope", [], NOW), null);
});
// -- card lists ---------------------------------------------------------------

test("card lists survive a reload and deleting a card prunes them", () => {
  const { fs, store } = newStore();
  const card = addCard(store);
  const list = store.createCardList("我的列表", NOW);
  store.addCardsToCardList(list.id, [card.id], NOW);
  store.setQueueEdits({ day: NOW, added: [card.id], removed: [] });
  store.flush();
  assert.ok(fs.readFile(store.cardListsPath).includes("我的列表"));

  const second = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  second.load();
  assert.equal(second.cardLists.length, 1);
  assert.deepEqual(second.cardLists[0].cardIds, [card.id]);
  assert.deepEqual(second.queueEdits.added, [card.id]);

  second.removeCard(card.id);
  assert.equal(second.cardLists[0].cardIds.length, 0);
});

test("a corrupt card list file is backed up, not fatal", () => {
  const { fs, store } = newStore();
  store.flush();
  fs.writeFile(store.cardListsPath, "{not json");
  const second = new FlashcardStore({ fs, dir: "plugin", flushDelayMs: 0 });
  const report = second.load();
  assert.ok(report.cardListsCorruptBackup, "the bad file is reported");
  assert.equal(second.cardLists.length, 0);
});

test("review entries keep listId and practice, and are readable by the dashboard", () => {
  const { store } = newStore();
  const card = addCard(store);
  const entry = reviewEntry({ cardId: card.id, rating: 3 });
  store.applyReview({
    card,
    entry: { ...entry, listId: "cl-1", practice: true },
    next: null,
  });
  const stored = store.reviewEntries[store.reviewEntries.length - 1];
  assert.equal(stored.listId, "cl-1");
  assert.equal(stored.practice, true);
});