/** An in-memory FsShim, so the store can be tested without Obsidian or a disk. */
export function memoryFs() {
  const files = new Map();
  const mtimes = new Map();
  let clock = 1_000_000;
  const touch = (path) => {
    clock += 1;
    mtimes.set(path, clock);
  };
  return {
    files,
    readFile: (path) => (files.has(path) ? files.get(path) : null),
    writeFile: (path, content) => {
      files.set(path, content);
      touch(path);
    },
    appendFile: (path, content) => {
      files.set(path, (files.get(path) ?? "") + content);
      touch(path);
    },
    rename: (from, to) => {
      if (!files.has(from)) throw new Error(`rename: missing ${from}`);
      files.set(to, files.get(from));
      files.delete(from);
      mtimes.delete(from);
      touch(to);
    },
    remove: (path) => {
      files.delete(path);
      mtimes.delete(path);
    },
    exists: (path) => files.has(path),
    mtime: (path) => mtimes.get(path) ?? null,
  };
}

/** A scan entry as vault/scan.ts would produce it. */
export function seen(id, overrides = {}) {
  return {
    id,
    file: "notes/a.md",
    kind: "basic",
    deck: null,
    tags: [],
    preview: id,
    ...overrides,
  };
}

export const NOW = "2026-03-04";

export function reviewEntry(overrides = {}) {
  return {
    deck: "Default",
    rating: 3,
    stateBefore: "new",
    stateAfter: "learning",
    intervalDays: 1 / 1440,
    scheduledDays: 0,
    elapsedDays: 0,
    durationMs: 3000,
    reviewedAt: "2026-03-04T12:00:00Z",
    day: NOW,
    stability: 2,
    difficulty: 5,
    ...overrides,
  };
}