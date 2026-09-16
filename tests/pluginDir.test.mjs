/**
 * The data-directory decision, and the one-time rescue of the old location.
 *
 * These tests exist because the bug was silent: a relative directory resolved
 * against whatever the process CWD happened to be, so the settings were written
 * somewhere the vault never showed. Nothing about that failure is testable by
 * looking at it -- only by asserting which path comes out.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isAbsolutePath,
  joinPath,
  legacyPluginDir,
  migrateLegacyData,
  resolvePluginDir,
} from "../.build/pluginDir.js";

/** An `FsShim` over a Map, with explicit mtimes so "newer wins" is checkable. */
function memFs(entries = {}) {
  const files = new Map();
  for (const [path, value] of Object.entries(entries)) {
    files.set(path, typeof value === "string" ? { content: value, mtime: 0 } : { ...value });
  }
  return {
    readFile: (path) => (files.has(path) ? files.get(path).content : null),
    writeFile: (path, content) => files.set(path, { content, mtime: 1_000 }),
    appendFile: (path, content) =>
      files.set(path, { content: (files.get(path)?.content ?? "") + content, mtime: 1_000 }),
    rename: (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    },
    remove: (path) => files.delete(path),
    exists: (path) => files.has(path),
    mtime: (path) => (files.has(path) ? files.get(path).mtime : null),
    _files: files,
  };
}

test("joinPath produces exactly one separator", () => {
  assert.equal(joinPath("F:/Vault", "a/b"), "F:/Vault/a/b");
  assert.equal(joinPath("F:/Vault/", "/a"), "F:/Vault/a");
  assert.equal(joinPath("", "a"), "a");
});

test("isAbsolutePath knows drives, UNC shares and POSIX roots", () => {
  for (const value of ["C:\\vault", "c:/vault", "\\\\server\\share", "/home/me"]) {
    assert.equal(isAbsolutePath(value), true, value);
  }
  for (const value of [".obsidian/plugins/x", "plugins/x", "..\\x"]) {
    assert.equal(isAbsolutePath(value), false, value);
  }
});

test("a missing manifest.dir is joined onto the vault, not used relative", () => {
  // This is the bug: the old code handed `.obsidian/plugins/x` straight to fs,
  // and fs resolved it against the application directory.
  assert.equal(
    resolvePluginDir({ manifestDir: undefined, configDir: ".obsidian", vaultBase: "F:/Vault", pluginId: "sfc-todo" }),
    "F:/Vault/.obsidian/plugins/sfc-todo",
  );
});

test("an absolute manifest.dir is trusted and normalised", () => {
  assert.equal(
    resolvePluginDir({
      manifestDir: "C:\\Vault\\.obsidian\\plugins\\sfc-todo",
      configDir: ".obsidian",
      vaultBase: "F:/Vault",
      pluginId: "sfc-todo",
    }),
    "C:/Vault/.obsidian/plugins/sfc-todo",
  );
});

test("a relative manifest.dir is joined onto the vault too", () => {
  assert.equal(
    resolvePluginDir({
      manifestDir: ".obsidian/plugins/sfc-todo",
      configDir: ".obsidian",
      vaultBase: "F:/Vault",
      pluginId: "sfc-todo",
    }),
    "F:/Vault/.obsidian/plugins/sfc-todo",
  );
});

test("without a vault base the relative path is returned, not invented", () => {
  assert.equal(
    resolvePluginDir({ manifestDir: undefined, configDir: ".obsidian", vaultBase: "", pluginId: "sfc-todo" }),
    ".obsidian/plugins/sfc-todo",
  );
});

test("the legacy location is exactly the old CWD-relative spelling", () => {
  assert.equal(
    legacyPluginDir({ configDir: ".obsidian", pluginId: "sfc-todo", cwd: "F:/tools/Obsidian" }),
    "F:/tools/Obsidian/.obsidian/plugins/sfc-todo",
  );
});

test("a newer legacy file is copied over the stale target, which is backed up", () => {
  const fs = memFs({
    "C:/vault/.obsidian/plugins/x/data.json": { content: "old", mtime: 100 },
    "C:/app/.obsidian/plugins/x/data.json": { content: "live", mtime: 200 },
  });
  const moves = migrateLegacyData(
    fs,
    "C:/app/.obsidian/plugins/x",
    "C:/vault/.obsidian/plugins/x",
    ["data.json"],
    42_000,
  );
  assert.equal(moves.length, 1);
  assert.equal(moves[0].replaced, true);
  assert.equal(fs.readFile("C:/vault/.obsidian/plugins/x/data.json"), "live");
  assert.equal(fs.readFile(moves[0].backup), "old", "the replaced copy must survive");
  assert.equal(fs.readFile("C:/app/.obsidian/plugins/x/data.json"), "live", "the source is never deleted");
});

test("a stale legacy file does not overwrite a newer target", () => {
  const fs = memFs({
    "C:/vault/.obsidian/plugins/x/data.json": { content: "new", mtime: 300 },
    "C:/app/.obsidian/plugins/x/data.json": { content: "old", mtime: 100 },
  });
  const moves = migrateLegacyData(fs, "C:/app/.obsidian/plugins/x", "C:/vault/.obsidian/plugins/x", ["data.json"]);
  assert.deepEqual(moves, []);
  assert.equal(fs.readFile("C:/vault/.obsidian/plugins/x/data.json"), "new");
});

test("a target that does not exist yet is filled from the legacy file", () => {
  const fs = memFs({ "C:/app/.obsidian/plugins/x/todos.jsonl": { content: "one\n", mtime: 5 } });
  const moves = migrateLegacyData(fs, "C:/app/.obsidian/plugins/x", "C:/vault/.obsidian/plugins/x", ["data.json", "todos.jsonl"]);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].file, "todos.jsonl");
  assert.equal(moves[0].replaced, false);
  assert.equal(fs.readFile("C:/vault/.obsidian/plugins/x/todos.jsonl"), "one\n");
});

test("a missing legacy file, or the same directory, moves nothing", () => {
  const fs = memFs({ "C:/vault/.obsidian/plugins/x/data.json": { content: "only", mtime: 1 } });
  assert.deepEqual(migrateLegacyData(fs, "C:/app/.obsidian/plugins/x", "C:/vault/.obsidian/plugins/x", ["data.json"]), []);
  assert.deepEqual(migrateLegacyData(fs, "C:/vault/.obsidian/plugins/x", "C:/vault/.obsidian/plugins/x", ["data.json"]), []);
});