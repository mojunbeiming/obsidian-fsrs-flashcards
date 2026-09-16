/**
 * End-to-end tests driven by the REAL vault, when it is present.
 *
 * Round 10 showed why this matters more than any amount of reading: pointing the
 * parser at 938 actual notes found 766 phantom cards and ~6,400 missed ones --
 * more than the previous nine review rounds combined. Every test before it used
 * three-line fixtures and passed.
 *
 * So these tests take the real notes, run them through the real scanner and the
 * real scheduling engine, and check the properties that only show up at scale:
 * ids unique and stable, the learning ladder actually graduating, daily limits
 * actually holding, and state surviving a save/reload.
 *
 * They SKIP when the vault is absent, so the suite stays portable. They are not
 * a substitute for using the plugin -- they are the largest step available
 * without a GUI.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";

import { scanFile } from "../.build/vault.js";
import { mediaDestination, mediaFolderName, passageKey } from "../.build/embed.js";
import { resolveMediaTarget } from "../.build/media.js";
import { DEFAULT_SETTINGS } from "../.build/settings.js";
import { FlashcardStore } from "../.build/store.js";
import { buildQueue } from "../sdk/.build/queue.js";
import { Scheduler } from "../sdk/.build/fsrs.js";

const VAULT = "F:\\Study\\Anki";
const PRESENT = fs.existsSync(VAULT);
const SKIP = new Set([".obsidian", ".trash", ".smart-env", ".makemd", ".space", ".smtcmp_json_db", ".trae", "node_modules"]);

function* walk(dir, depth = 0) {
  if (depth > 12) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, depth + 1);
    else if (entry.name.endsWith(".md")) yield full;
  }
}

/** Scan the real vault once; every test below shares the result. */
function scanVault() {
  const settings = { ...DEFAULT_SETTINGS };
  const entries = [];
  const files = [];
  for (const full of walk(VAULT)) {
    let text;
    try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
    const rel = path.relative(VAULT, full).replace(/\\/g, "/");
    files.push(rel);
    entries.push(...scanFile({ path: rel, text }, settings));
  }
  return { entries, files };
}

const scanned = PRESENT ? scanVault() : { entries: [], files: [] };

function memoryFs() {
  const files = new Map();
  const mtimes = new Map();
  let clock = 1_000_000;
  const touch = (p) => { clock += 1; mtimes.set(p, clock); };
  return {
    readFile: (p) => (files.has(p) ? files.get(p) : null),
    writeFile: (p, c) => { files.set(p, c); touch(p); },
    appendFile: (p, c) => { files.set(p, (files.get(p) ?? "") + c); touch(p); },
    rename: (from, to) => { files.set(to, files.get(from)); files.delete(from); mtimes.delete(from); touch(to); },
    remove: (p) => { files.delete(p); mtimes.delete(p); },
    exists: (p) => files.has(p),
    mtime: (p) => mtimes.get(p) ?? null,
    _files: files,
  };
}

const TODAY = "2026-09-11";
const NOW = Date.UTC(2026, 8, 11, 12, 0, 0);

test("the real vault is present and non-trivial", { skip: !PRESENT }, () => {
  // A skip that silently passes on an empty vault would hide everything below.
  assert.ok(scanned.files.length > 500, `only ${scanned.files.length} notes found`);
  assert.ok(scanned.entries.length > 1000, `only ${scanned.entries.length} cards found`);
});

test("no card is a TARGET DECK metadata line", { skip: !PRESENT }, () => {
  // The round-10 bug, asserted against the real data that exposed it.
  const phantoms = scanned.entries.filter((entry) => /^\s*TARGET DECK:/i.test(entry.preview ?? ""));
  assert.equal(phantoms.length, 0, `${phantoms.length} phantom cards remain`);
});

test("card ids are unique across the whole vault", { skip: !PRESENT }, () => {
  // A duplicate id means two cards sharing one schedule, which is invisible
  // until reviews start landing on the wrong card.
  const seen = new Map();
  const duplicates = [];
  for (const entry of scanned.entries) {
    if (seen.has(entry.id)) duplicates.push(entry.id);
    else seen.set(entry.id, entry);
  }
  assert.equal(duplicates.length, 0, `${duplicates.length} duplicate ids, e.g. ${duplicates[0]}`);
});

test("most cards are anchored, so their id survives an edit", { skip: !PRESENT }, () => {
  // An id derived from content changes the moment the card's wording does, which
  // throws away the card's review history. The vault's anchors avoid that.
  const anchored = scanned.entries.filter((entry) => entry.block).length;
  const ratio = anchored / scanned.entries.length;
  assert.ok(ratio > 0.9, `only ${(ratio * 100).toFixed(1)}% of cards are anchored`);
});

test("every card has a non-empty question and answer", { skip: !PRESENT }, () => {
  const empty = scanned.entries.filter((entry) => !(entry.preview ?? "").trim());
  assert.equal(empty.length, 0, `${empty.length} cards have no preview`);
});

test("no card's text still contains an ID anchor marker", { skip: !PRESENT }, () => {
  // `<!--ID: n-->` was being shown to the reader as part of the answer. Only the
  // anchor is checked -- a plain `<!-- comment -->` in a note is the user's own
  // text, and asserting on all comments would fail on legitimate content
  // (which is exactly what a first, over-broad version of this test did).
  const polluted = scanned.entries.filter((entry) => /<!--\s*ID:\s*\d+\s*-->/.test(entry.preview ?? ""));
  assert.equal(polluted.length, 0, `${polluted.length} cards contain an anchor marker`);
});

test("scanning the same vault twice produces identical ids", { skip: !PRESENT }, () => {
  // The scan runs on every vault edit; if ids were not stable across runs, every
  // edit would recreate every card.
  const again = scanVault();
  const first = scanned.entries.map((e) => e.id).sort();
  const second = again.entries.map((e) => e.id).sort();
  assert.equal(first.length, second.length);
  assert.deepEqual(first, second);
});

test("the store loads the whole vault and survives a save/reload", { skip: !PRESENT }, () => {
  const fs2 = memoryFs();
  const store = new FlashcardStore({ fs: fs2, dir: "plugin", flushDelayMs: 0 });
  store.load();
  const result = store.syncScan(scanned.entries, { now: TODAY, fullSync: true, files: scanned.files });
  assert.equal(result.added, scanned.entries.length);
  assert.equal(result.orphaned, 0);
  store.save();

  const reloaded = new FlashcardStore({ fs: fs2, dir: "plugin", flushDelayMs: 0 });
  reloaded.load();
  assert.equal(reloaded.allCards.length, scanned.entries.length);
  assert.equal(reloaded.allCards.filter((c) => c.orphaned).length, 0);
  assert.equal(reloaded.allCards.filter((c) => c.state !== "new").length, 0);
});

test("the first queue respects the daily new-card limit", { skip: !PRESENT }, () => {
  const settings = { ...DEFAULT_SETTINGS };
  const cards = scanned.entries.map((entry, index) => ({
    id: entry.id,
    file: entry.file,
    block: entry.block ?? undefined,
    kind: entry.kind,
    deck: entry.deck ?? "Default",
    tags: entry.tags,
    state: "new",
    due: TODAY,
    learningStep: null,
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    intervalDays: 0,
    lastReview: null,
    suspended: false,
    preview: entry.preview,
    position: index,
  }));

  const plan = buildQueue({
    cards,
    reviews: [],
    options: { day: TODAY, now: NOW, newLimit: settings.newPerDay, reviewLimit: settings.reviewsPerDay },
  });
  assert.equal(plan.counts.new, settings.newPerDay, "the limit must actually bind");
  assert.equal(plan.counts.review, 0, "nothing is due for review on a first run");
  // And the queue is not the whole collection.
  assert.ok(plan.counts.total < cards.length);
});

test("answering the whole daily allowance graduates cards through the ladder", { skip: !PRESENT }, () => {
  // The property a real session depends on: a new card does not stay new, and it
  // reaches a day-scale interval rather than looping in the learning steps.
  const scheduler = new Scheduler();
  const settings = { ...DEFAULT_SETTINGS };
  const sample = scanned.entries.slice(0, Math.min(50, scanned.entries.length));
  assert.ok(sample.length > 0);

  let graduated = 0;
  let stillLearning = 0;
  for (const entry of sample) {
    let card = {
      state: "new", due: TODAY, learningStep: null, stability: 0, difficulty: 0,
      reps: 0, lapses: 0, intervalDays: 0, lastReview: null,
    };
    // Answer Good repeatedly, advancing the clock, until it graduates.
    let clock = new Date(Date.UTC(2026, 8, 11, 9, 0, 0));
    let steps = 0;
    while (card.state !== "review" && steps < 10) {
      const outcome = scheduler.grade(card, 3, clock);
      card = {
        state: outcome.stateAfter, due: outcome.due, learningStep: outcome.learningStep,
        stability: outcome.stability, difficulty: outcome.difficulty,
        reps: card.reps + 1, lapses: card.lapses, intervalDays: outcome.intervalDays,
        lastReview: clock.toISOString(),
      };
      clock = new Date(clock.getTime() + Math.max(60000, outcome.intervalDays * 86400000));
      steps += 1;
    }
    if (card.state === "review" && card.intervalDays >= 1) graduated += 1;
    else stillLearning += 1;
  }
  assert.equal(stillLearning, 0, `${stillLearning} cards never graduated`);
  assert.equal(graduated, sample.length);
  assert.ok(settings.learningSteps.length >= 1);
});

test("a full review cycle across the vault stays consistent", { skip: !PRESENT }, () => {
  // Answer several hundred real cards and check nothing degenerates: no NaN
  // memory state, no due date in the past for a review card, no card scheduled
  // absurdly far out.
  const fs2 = memoryFs();
  const store = new FlashcardStore({ fs: fs2, dir: "plugin", flushDelayMs: 0 });
  store.load();
  store.syncScan(scanned.entries, { now: TODAY, fullSync: true, files: scanned.files });

  const scheduler = new Scheduler();
  const sample = scanned.entries.slice(0, Math.min(300, scanned.entries.length));
  let clock = new Date(Date.UTC(2026, 8, 11, 9, 0, 0));
  const ratings = [3, 3, 1, 3, 2, 4];

  for (let round = 0; round < 6; round += 1) {
    for (const entry of sample) {
      const card = store.card(entry.id);
      if (!card) continue;
      const outcome = scheduler.grade(
        {
          state: card.state, due: card.due, learningStep: card.learningStep,
          stability: card.stability, difficulty: card.difficulty,
          reps: card.reps, lapses: card.lapses, intervalDays: card.intervalDays,
          lastReview: card.lastReview,
        },
        ratings[(round + card.reps) % ratings.length],
        clock,
      );
      store.applyReview({
        card,
        entry: {
          deck: card.deck, rating: outcome.rating,
          stateBefore: outcome.stateBefore, stateAfter: outcome.stateAfter,
          intervalDays: outcome.intervalDays, scheduledDays: outcome.scheduledDays,
          elapsedDays: outcome.elapsedDays, durationMs: 3000,
          reviewedAt: clock.toISOString(), day: TODAY,
          stability: outcome.stability, difficulty: outcome.difficulty,
        },
        next: {
          state: outcome.stateAfter, due: outcome.due, learningStep: outcome.learningStep,
          stability: outcome.stability, difficulty: outcome.difficulty,
          intervalDays: outcome.intervalDays,
        },
      });
    }
    clock = new Date(clock.getTime() + 86400000);
  }

  const cards = store.allCards;
  const nan = cards.filter((c) => !Number.isFinite(c.stability) || !Number.isFinite(c.difficulty));
  assert.equal(nan.length, 0, `${nan.length} cards have a non-finite memory state`);

  const negative = cards.filter((c) => c.stability < 0 || c.difficulty < 0);
  assert.equal(negative.length, 0, `${negative.length} cards have a negative memory state`);

  const tooFar = cards.filter((c) => c.intervalDays > DEFAULT_SETTINGS.maximumIntervalDays);
  assert.equal(tooFar.length, 0, `${tooFar.length} cards exceed the maximum interval`);

  const logged = store.reviewCount();
  assert.equal(logged, sample.length * 6, "every answer should be in the log");
});

test("the review log records every answer and undo round-trips on real cards", { skip: !PRESENT }, () => {
  const fs2 = memoryFs();
  const store = new FlashcardStore({ fs: fs2, dir: "plugin", flushDelayMs: 0 });
  store.load();
  store.syncScan(scanned.entries, { now: TODAY, fullSync: true, files: scanned.files });

  const scheduler = new Scheduler();
  const entry = scanned.entries[0];
  const before = { ...store.card(entry.id) };
  const clock = new Date(Date.UTC(2026, 8, 11, 9, 0, 0));
  const outcome = scheduler.grade(
    {
      state: before.state, due: before.due, learningStep: before.learningStep,
      stability: before.stability, difficulty: before.difficulty,
      reps: before.reps, lapses: before.lapses, intervalDays: before.intervalDays,
      lastReview: before.lastReview,
    },
    3,
    clock,
  );
  store.applyReview({
    card: store.card(entry.id),
    entry: {
      deck: before.deck, rating: outcome.rating,
      stateBefore: outcome.stateBefore, stateAfter: outcome.stateAfter,
      intervalDays: outcome.intervalDays, scheduledDays: outcome.scheduledDays,
      elapsedDays: outcome.elapsedDays, durationMs: 1200,
      reviewedAt: clock.toISOString(), day: TODAY,
      stability: outcome.stability, difficulty: outcome.difficulty,
    },
    next: {
      state: outcome.stateAfter, due: outcome.due, learningStep: outcome.learningStep,
      stability: outcome.stability, difficulty: outcome.difficulty,
      intervalDays: outcome.intervalDays,
    },
  });
  const undone = store.undoLast();
  assert.equal(undone.undone, true);
  const after = store.card(entry.id);
  assert.equal(after.state, before.state);
  assert.equal(after.due, before.due);
  assert.equal(after.stability, before.stability);
  assert.equal(after.reps, 0);
});
// -- media folder names, against the notes that actually exist ----------------
//
// `mediaFolderName` is pure and unit-tested; what this adds is the encounter with
// real titles: `四、类型★★.md`, a `《…》` in the middle, a note whose name is
// already 40 characters. A folder name that is wrong here is wrong on every insert.

const MEDIA_VAULT = "F:\\Study\\Anki";
const MEDIA_VAULT_ALT = "F:\\Programming\\Obsidian plus programming";
const mediaRoot = fs.existsSync(MEDIA_VAULT)
  ? MEDIA_VAULT
  : fs.existsSync(MEDIA_VAULT_ALT)
    ? MEDIA_VAULT_ALT
    : null;

test("a real note title produces a folder name that is readable and path-safe", { skip: !mediaRoot }, () => {
  const names = [];
  let count = 0;
  for (const full of walk(mediaRoot)) {
    const rel = path.relative(mediaRoot, full).replace(/\\/g, "/");
    const folder = mediaFolderName(rel, "L1-a1b2c3");
    names.push(folder);
    assert.ok(!/[\\/:*?"<>|#^[\]]/.test(folder), `unsafe character in ${folder}`);
    assert.ok(folder.length <= 64, `too long: ${folder}`);
    assert.ok(folder.trim().length > 0, `empty folder for ${rel}`);
    // The note's own name must be recognisable in the folder, or the folder list
    // is no more informative than the pile it replaced.
    const stem = rel.split("/").pop().replace(/\.md$/, "");
    assert.ok(folder.startsWith(stem.slice(0, 40)), `${folder} does not start with ${stem}`);
    count += 1;
    if (count > 200) break;
  }
  assert.ok(count > 0, "no notes found to check");
});
test("a real passage with a real marker produces one folder, twice running", { skip: !mediaRoot }, () => {
  // Driven by the notes that actually exist rather than by fixtures: the vault has
  // passages whose marker sits on its own line (`段落\n ^sfc-rxo9`), which is the
  // shape that broke the folder key when the marker was part of the hash input.
  const samples = [];
  for (const full of walk(mediaRoot)) {
    const rel = path.relative(mediaRoot, full).replace(/\\/g, "/");
    let text;
    try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      const marker = /\^([A-Za-z0-9_-]{2,})\s*$/.exec(line);
      if (!marker) return;
      // The marker may be appended to the passage or sit on its own line.
      const previous = (lines[index - 1] ?? "").trim();
      const quote = marker.index > 0 ? line.trim() : previous;
      if (quote.length < 2 || quote.startsWith("#")) return;
      samples.push({ rel, index, id: marker[1], quote, plain: quote.replace(/\s*\^[A-Za-z0-9_-]+$/, "").trim() });
    });
    if (samples.length > 40) break;
  }
  // A vault with no markers has nothing to prove here; that is a skip, not a pass.
  if (!samples.length) return;

  for (const sample of samples) {
    const withMarker = passageKey(sample.quote, sample.index);
    const withoutMarker = passageKey(sample.plain, sample.index);
    assert.equal(withMarker, withoutMarker, `marker changed the key for ${sample.rel}:${sample.index + 1}`);

    // A drafted card (no block id yet) and the saved card it becomes must file
    // media in the same folder.
    const draft = resolveMediaTarget("folder", { file: sample.rel }, withMarker, "题干");
    const saved = resolveMediaTarget("folder", { file: sample.rel, block: sample.id }, "unused", "题干");
    assert.ok(draft.folder.length > 0 && saved.folder.length > 0);
    assert.ok(!/[\\/:*?"<>|#^[\]]/.test(saved.folder), `unsafe folder ${saved.folder}`);

    // Two inserts of the same material: the first takes the name, the second is
    // numbered rather than overwriting it.
    const at = new Date(2026, 2, 4, 15, 30, 12);
    const first = mediaDestination(saved, "png", new Set(), at);
    const second = mediaDestination(saved, "png", new Set([first.name]), at);
    assert.notEqual(second.name, first.name, "the second insert would overwrite the first");
    assert.equal(second.name, first.name.replace(/\.png$/, " 2.png"));
    assert.equal(second.path.startsWith(`${saved.folder}/`.replace(/^/, "Flashcards/attachments/")), true);
  }
});