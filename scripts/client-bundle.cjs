// Build-time and verification half of the self-contained LAN client bundle.
//
// The official Obsidian release workflow only uploads main.js, manifest.json and
// styles.css.  The five browser files therefore travel *inside* main.js; the
// payload is versioned, type-checked and content-addressed so a truncated build
// or one made from a stale client/ directory fails verification.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const FORMAT = "sfc-embedded-client-v1";
const PREFIX = "SFC_CLIENT_BUNDLE_V1:";
const ASSETS = [
  ["app.js", "text/javascript; charset=utf-8", 20_000, 4 * 1024 * 1024],
  ["app.css", "text/css; charset=utf-8", 5_000, 2 * 1024 * 1024],
  ["sw.js", "text/javascript; charset=utf-8", 500, 256 * 1024],
  ["manifest.webmanifest", "application/manifest+json; charset=utf-8", 100, 64 * 1024],
  ["icon.svg", "image/svg+xml", 100, 256 * 1024],
];
const ASSET_NAMES = ASSETS.map(([name]) => name);

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Encode a just-built client/ folder as the versioned payload embedded in main.js. */
function buildEmbeddedClientPayload(clientDir, version) {
  if (typeof version !== "string" || !version.trim()) throw new Error("embedded client payload needs a plugin version");
  const files = {};
  for (const [name, contentType, minimum, maximum] of ASSETS) {
    const file = path.join(clientDir, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`embedded client asset missing: client/${name} (run npm run build:client first)`);
    }
    const content = fs.readFileSync(file, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes < minimum) throw new Error(`embedded client asset too small: client/${name} (${bytes} bytes, expected at least ${minimum})`);
    if (bytes > maximum) throw new Error(`embedded client asset too large: client/${name} (${bytes} bytes, limit ${maximum})`);
    files[name] = { contentType, sha256: sha256(Buffer.from(content, "utf8")), content };
  }
  const encoded = Buffer.from(JSON.stringify({ format: FORMAT, version, files }), "utf8").toString("base64");
  return PREFIX + encoded;
}

/** Find the one payload literal in a built bundle, without executing it. */
function extractEmbeddedClientPayload(mainSource) {
  const matches = [...mainSource.matchAll(/SFC_CLIENT_BUNDLE_V1:[A-Za-z0-9+/]+={0,2}/g)].map((match) => match[0]);
  if (matches.length === 0) throw new Error("main.js has no embedded client payload");
  if (matches.length > 1) throw new Error(`main.js has ${matches.length} embedded client payloads; expected one`);
  return matches[0];
}

/** Decode and validate the payload; returns the files for byte-for-byte checks. */
function decodeEmbeddedClientPayload(payload, expectedVersion) {
  if (typeof payload !== "string" || !payload.startsWith(PREFIX)) throw new Error("embedded client payload prefix is missing");
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload.slice(PREFIX.length), "base64").toString("utf8"));
  } catch (error) {
    throw new Error(`embedded client payload is not valid encoded JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || parsed.format !== FORMAT) throw new Error("embedded client payload format is not supported");
  if (expectedVersion !== undefined && parsed.version !== expectedVersion) {
    throw new Error(`embedded client payload version ${String(parsed.version)} does not match manifest ${expectedVersion}`);
  }
  if (typeof parsed.version !== "string" || !parsed.version) throw new Error("embedded client payload has no version");
  const actual = parsed.files && typeof parsed.files === "object" ? Object.keys(parsed.files) : [];
  if (actual.length !== ASSET_NAMES.length || ASSET_NAMES.some((name) => !actual.includes(name))) {
    throw new Error(`embedded client payload files must be exactly: ${ASSET_NAMES.join(", ")}`);
  }
  for (const [name, contentType, minimum, maximum] of ASSETS) {
    const entry = parsed.files[name];
    if (!entry || typeof entry !== "object" || typeof entry.content !== "string") throw new Error(`embedded client/${name} has no text content`);
    if (entry.contentType !== contentType) throw new Error(`embedded client/${name} has an unexpected content type`);
    const bytes = Buffer.byteLength(entry.content, "utf8");
    if (bytes < minimum || bytes > maximum) throw new Error(`embedded client/${name} fails its size bounds (${bytes} bytes)`);
    if (entry.sha256 !== sha256(Buffer.from(entry.content, "utf8"))) throw new Error(`embedded client/${name} fails its content hash`);
  }
  return parsed;
}

module.exports = { ASSETS, ASSET_NAMES, FORMAT, PREFIX, buildEmbeddedClientPayload, decodeEmbeddedClientPayload, extractEmbeddedClientPayload, sha256 };
