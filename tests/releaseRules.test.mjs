import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
const rules = await import(new URL("../scripts/release-rules.mjs", import.meta.url).href);
const { DESCRIPTION_MAX, manifestProblems, mergeVersions } = rules;

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(here, "..", "manifest.json"), "utf8"));

test("the flashcard manifest passes the same description constraints the community scanner enforces", () => {
  assert.deepEqual(manifestProblems(manifest), []);
  assert.ok(manifest.description.length <= DESCRIPTION_MAX);
  assert.doesNotMatch(manifest.description, /obsidian/i);
});

test("release preflight rejects overly long, branded, unpunctuated or self-referential descriptions", () => {
  const cases = [
    ["x".repeat(251), /limit is 250/],
    ["Cards inside Obsidian.", /brand name/],
    ["Cards without a full stop", /terminal punctuation/],
    ["This is a plugin for cards.", /call itself/],
  ];
  for (const [description, expected] of cases) {
    assert.match(manifestProblems({ ...manifest, description }).join("\n"), expected);
  }
  assert.match(manifestProblems({ ...manifest, version: "next" }).join("\n"), /semantic version/);
});

test("version history keeps released mappings and replaces only the target version", () => {
  const previous = { "0.4.0": "1.7.0", "0.4.1": "1.7.2" };
  const merged = mergeVersions(previous, { version: "0.23.0", minAppVersion: "1.7.2" });
  assert.deepEqual(merged, { "0.4.0": "1.7.0", "0.4.1": "1.7.2", "0.23.0": "1.7.2" });
  assert.deepEqual(previous, { "0.4.0": "1.7.0", "0.4.1": "1.7.2" });
  assert.deepEqual(mergeVersions({ "0.23.0": "1.6.0" }, { version: "0.23.0", minAppVersion: "1.7.2" }), { "0.23.0": "1.7.2" });
});
