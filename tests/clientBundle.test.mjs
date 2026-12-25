// The community release delivers only three files. These checks make the phone
// client travel inside main.js and prove a broken build cannot pass as complete.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLIENT_ASSET_TYPES,
  CLIENT_BUNDLE_PREFIX,
  clientAssetsFromEmbeddedBundle,
  decodeEmbeddedClientBundle,
} from "../.build/web/clientBundle.js";

const require = createRequire(import.meta.url);
const bundle = require("../scripts/client-bundle.cjs");
const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "manifest.json"), "utf8"));
const payload = bundle.buildEmbeddedClientPayload(path.join(HERE, "client"), manifest.version);
const names = Object.keys(CLIENT_ASSET_TYPES);

function rewritePayload(payloadText, mutate) {
  const parsed = JSON.parse(Buffer.from(payloadText.slice(CLIENT_BUNDLE_PREFIX.length), "base64").toString("utf8"));
  mutate(parsed);
  return CLIENT_BUNDLE_PREFIX + Buffer.from(JSON.stringify(parsed), "utf8").toString("base64");
}

test("the versioned bundle serves all five fresh client files byte-for-byte without a disk directory", async () => {
  const assets = clientAssetsFromEmbeddedBundle(payload);
  assert.deepEqual(Object.keys(decodeEmbeddedClientBundle(payload).files), names);
  for (const name of names) {
    const asset = await assets.read(name);
    assert.ok(asset, name);
    assert.equal(asset.contentType, CLIENT_ASSET_TYPES[name]);
    assert.equal(asset.body, fs.readFileSync(path.join(HERE, "client", name), "utf8"));
  }
  assert.equal(await assets.read("../data.json"), null);
  assert.equal(await assets.read("client/app.js"), null);
});

test("the builder rejects a missing or undersized client instead of shipping an incomplete bundle", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "sfc-client-empty-"));
  try {
    assert.throws(() => bundle.buildEmbeddedClientPayload(empty, "0.23.0"), /missing: client\/app\.js/);
    fs.writeFileSync(path.join(empty, "app.js"), "too small");
    assert.throws(() => bundle.buildEmbeddedClientPayload(empty, "0.23.0"), /too small: client\/app\.js/);
    assert.throws(() => bundle.buildEmbeddedClientPayload(path.join(HERE, "client"), ""), /needs a plugin version/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("the decoder rejects truncated, empty, duplicate and mislabelled payloads", () => {
  assert.throws(() => decodeEmbeddedClientBundle(""), /前缀/);
  assert.throws(() => decodeEmbeddedClientBundle(payload.slice(0, -4)), /无法解码|编码无效|文件|无效/);
  const wrongVersion = rewritePayload(payload, (value) => { value.version = "9.9.9"; });
  assert.equal(decodeEmbeddedClientBundle(wrongVersion).version, "9.9.9");
  assert.throws(() => bundle.decodeEmbeddedClientPayload(wrongVersion, manifest.version), /does not match/);
  for (const mutate of [
    (value) => { delete value.files["sw.js"]; },
    (value) => { value.files["app.js"].content = ""; },
    (value) => { value.files["app.js"].contentType = "text/plain"; },
    (value) => { value.files["app.js"].sha256 = "not-a-digest"; },
    (value) => { value.files["extra"] = { ...value.files["app.js"] }; },
  ]) {
    assert.throws(() => decodeEmbeddedClientBundle(rewritePayload(payload, mutate)));
  }
});

test("the Node verifier rejects changed bytes even when the payload remains decodable JSON", () => {
  const changed = rewritePayload(payload, (value) => { value.files["app.js"].content += "// changed"; });
  assert.doesNotThrow(() => decodeEmbeddedClientBundle(changed));
  assert.throws(() => bundle.decodeEmbeddedClientPayload(changed, manifest.version), /content hash/);
  assert.throws(() => bundle.decodeEmbeddedClientPayload(payload, "0.0.0"), /does not match manifest/);
  const extracted = bundle.extractEmbeddedClientPayload("prefix " + payload + " suffix");
  assert.equal(extracted, payload);
  assert.throws(() => bundle.extractEmbeddedClientPayload("no payload here"), /no embedded/);
  assert.throws(() => bundle.extractEmbeddedClientPayload(payload + " " + payload), /2 embedded/);
});
