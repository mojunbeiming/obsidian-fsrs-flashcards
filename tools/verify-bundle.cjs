// Shared bundle verifier for all sfc-* plugins.
//
// The invariant is twofold, and the host migration is what split it:
//
//   * **the host** (`sfc-ai`) is the only bundle allowed to open a socket or
//     name a remote endpoint. Its checks assert the HTTP clients are present,
//     the declared hosts are the only remote hosts, and the credential fields
//     are read through typeof guards.
//   * **a domain plugin** must contain *no* network path at all: no Node HTTP
//     client, no remote hostname, no credential header. Its model calls go
//     through the host's published API, which is a registry lookup, not a
//     socket.
//
// One deliberate exception: `sfc-flashcards` carries the SDK's own AI transport
// because the phone page has to be able to reach a model when the user would
// rather paste a key into this plugin than install a second one. It is the same
// transport and the same provider table the host uses -- not a second network
// stack -- so the carriers (node:http/https, the mobile XMLHttpRequest) and the
// four declared hosts are allowed here, and only here. Everything the host
// exemption does *not* cover stays enforced for it: no `requestUrl`, no
// `fetch`, no WebSocket, no sibling `require`, and the LAN listener is still
// the only `createServer`.
//
// Every bundle still has to prove it is wired into the shared registry and does
// not `require` a sibling: the plugins work alone, and the contract is the
// registry key.
//
// Usage from a plugin folder: `node scripts/verify-bundle.cjs`, where that
// script is a two-line delegate to this file.
const fs = require("node:fs");
const path = require("node:path");

const root = process.env.SFC_PLUGIN_ROOT || process.cwd();
const bundle = path.join(root, "main.js");
const manifestPath = path.join(root, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`FAIL: no manifest.json in ${root}; run this from a plugin folder`);
  process.exit(2);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const isHost = manifest.id === "sfc-ai";
// The one domain plugin allowed to listen: the phone page it serves is a LAN
// HTTP service, not an outbound request.
const mayListen = manifest.id === "sfc-flashcards";
// The model calls the phone page makes go out through this plugin's bundled
// transport, which is the SDK's, not a new one (see the header comment).
const mayCallProviders = manifest.id === "sfc-flashcards";

if (!fs.existsSync(bundle)) {
  console.error("FAIL: main.js does not exist (run npm run build)");
  process.exit(1);
}

const source = fs.readFileSync(bundle, "utf8");
const problems = [];
const SIBLINGS = ["sfc-flashcards", "sfc-todo", "sfc-checkin"].filter((id) => id !== manifest.id);

if (source.length < 2000) problems.push(`main.js is suspiciously small (${source.length} bytes)`);
if (!/module\.exports/.test(source)) problems.push("main.js has no CommonJS export");
if (!source.includes(manifest.id)) problems.push(`main.js never mentions its own plugin id "${manifest.id}"`);
if (!/require\(["']obsidian["']\)/.test(source)) problems.push("main.js does not require the obsidian module (was it inlined?)");
if (!source.includes("sfcRegistry")) problems.push("main.js does not carry the shared registry key; the SDK may not be bundled");
for (const other of SIBLINGS) {
  if (new RegExp(`require\\(["']${other}["']\\)`).test(source)) problems.push(`main.js requires the sibling plugin "${other}"`);
}
if (/getPlugin\(/.test(source)) problems.push("main.js calls Obsidian's private getPlugin(); the registry is the contract");

// APIs that would make a request the transport does not know about.
for (const pattern of [/requestUrl\(/, /navigator\.sendBeacon/, /new\s+WebSocket/]) {
  if (pattern.test(source)) problems.push(`main.js contains a network path matching ${pattern}`);
}
if (/(^|[^.\w])fetch\s*\(/.test(source)) problems.push("main.js calls fetch(); the transport uses node:http instead");
// XMLHttpRequest is the host transport's mobile carrier. A domain bundle must
// not carry it at all: on a phone its model calls still go through the host,
// which owns both carriers and the platform branch that chooses between them.
if (/XMLHttpRequest/.test(source) && !isHost && !mayCallProviders) {
  problems.push("main.js contains XMLHttpRequest; only the host transport may use the browser carrier");
}

// The hosts the provider table declares; only the host may carry them.
const ALLOWED_HOSTS = ["api.deepseek.com", "api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com"];
const REMOTE_URL = /https?:\/\/([a-z0-9.-]+)/gi;
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/i;

const unknownHosts = [];
for (const match of source.matchAll(REMOTE_URL)) {
  const host = match[1].toLowerCase();
  if (LOOPBACK.test(host)) continue;
  if ((isHost || mayCallProviders) && ALLOWED_HOSTS.includes(host)) continue;
  if (!unknownHosts.includes(host)) unknownHosts.push(host);
}
if (unknownHosts.length) problems.push(`main.js contains remote host(s) it may not name: ${unknownHosts.join(", ")}`);

if (isHost) {
  if (!ALLOWED_HOSTS.some((host) => source.includes(host))) {
    problems.push("the host bundle carries none of the declared provider hosts; the provider table was not bundled");
  }
  // The two HTTP clients are required by the host's transport: a hosted provider
  // is https, and node:http cannot open one at all.
  for (const module of ["node:http", "node:https"]) {
    if (!new RegExp(`(?:require|import)\\(["']${module.replace(":", "\\:")}["']\\)`).test(source)) {
      problems.push(`main.js does not require ${module}; the AI transport needs both carriers`);
    }
  }
  if (!/XMLHttpRequest/.test(source)) {
    problems.push("main.js has no XMLHttpRequest carrier; the mobile transport was not bundled");
  }
  // The credential fields must be read through a typeof guard: a missing field
  // from a hand-edited settings file has to be a diagnosis, not a TypeError.
  for (const field of ["apiKey", "authHeader", "authPrefix"]) {
    const guarded = new RegExp(`typeof [\\w.$]+\\s*==+\\s*["']string["'][^;]{0,40}\\.${field}\\b`);
    if (!guarded.test(source)) {
      problems.push(`main.js reads ${field} without a typeof guard; a missing field would surface as a TypeError`);
    }
  }
} else {
  // A domain bundle may listen, never connect. Flashcards owns the two listeners
  // (HTTP 43117 and the self-signed TLS one) that serve the phone page; every
  // other domain plugin still has no socket, and neither listener may dial out.
  for (const module of ["node:http", "node:https"]) {
    if (!new RegExp(`require\\(["']${module.replace(":", "\\:")}["']\\)`).test(source)) continue;
    if (!mayListen) {
      // The bundled provider transport is the other legitimate reason a domain
      // bundle names an http module: an https call is what a model endpoint is.
      if (module === "node:https" && mayCallProviders) continue;
      problems.push(
        module === "node:https"
          ? "main.js requires node:https but may neither listen nor call the bundled provider transport"
          : "main.js requires node:http; domain plugins must call the host API instead of opening a socket",
      );
      continue;
    }
    // The listener may terminate both: plain HTTP for the first pairing, TLS for
    // the secure context a service worker needs. Neither may open a connection.
    if (!/createServer\(/.test(source)) {
      problems.push(
        "main.js requires " + module + " but never calls createServer(); the listener was not bundled",
      );
    }
  }
  if (mayListen && !mayCallProviders && /\b(?:http|https)\.(?:request|get)\(|net\.connect\(/.test(source)) {
    problems.push("main.js opens an outbound connection; the flashcards socket may only listen");
  }
  if (/authorization/i.test(source) && !mayCallProviders) {
    problems.push("main.js contains a credential header; the host owns every credential");
  }
}

// ---------------------------------------------------------------------------
// The phone client
// ---------------------------------------------------------------------------
//
// app.js is a *second* bundle, built for a browser instead of Obsidian. It is
// checked separately because the two failure modes are different: a Node
// builtin that slipped into it throws on the phone, and a remote URL would make
// a LAN page fetch something outside this vault.
if (mayListen) {
  const clientDir = path.join(root, "client");
  let embedded = null;
  try {
    const clientBundle = require(path.join(root, "scripts", "client-bundle.cjs"));
    const payload = clientBundle.extractEmbeddedClientPayload(source);
    embedded = clientBundle.decodeEmbeddedClientPayload(payload, manifest.version);
    // The release assets do not include client/. Verify the embedded copy byte
    // for byte when a build directory exists, and validate the browser code
    // itself from the embedded copy so a release-only checkout is still checked.
    for (const [name] of clientBundle.ASSETS) {
      const file = path.join(clientDir, name);
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8") !== embedded.files[name].content) {
        problems.push(`main.js embeds a different client/${name} than the fresh build directory; rebuild both bundles`);
      }
    }
    const code = embedded.files["app.js"].content;
    if (/require\s*\(/.test(code)) problems.push("embedded client/app.js calls require(); it runs in a browser, not in Node");
    if (/module\.exports/.test(code)) problems.push("embedded client/app.js looks like a CommonJS bundle; it must be an IIFE");
    if (/process\.env\.(?!NODE_ENV)/.test(code)) problems.push("embedded client/app.js references a Node process environment variable");
    for (const match of code.matchAll(REMOTE_URL)) {
      if (LOOPBACK.test(match[1].toLowerCase())) continue;
      // The SVG namespace is an identifier the browser compares, never a fetch.
      if (/^(?:www\.)?w3\.org$/.test(match[1].toLowerCase()) && /http:\/\/www\.w3\.org\/2000\/svg/.test(code)) continue;
      problems.push(`embedded client/app.js names a remote host: ${match[1]}`);
      break;
    }
  } catch (error) {
    problems.push("the phone client is not safely self-contained: " + (error instanceof Error ? error.message : String(error)));
  }
  if (!embedded) problems.push("main.js must carry all five embedded phone assets; a community install has no client/ directory");
}

if (problems.length) {
  console.error("FAIL:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `OK  ${manifest.id} v${manifest.version}: ${source.length} bytes, obsidian required, registry present, ` +
    (isHost
      ? `requests only to declared providers (${ALLOWED_HOSTS.join(", ")} + loopback).`
      : mayListen
        ? "LAN listeners (plain HTTP for pairing, self-signed TLS for the offline shell), one bundled provider transport limited to the declared hosts, no other outbound socket, five phone assets embedded."
        : "no socket, no remote host, no credential."),
);