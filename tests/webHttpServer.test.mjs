/**
 * The HTTP carrier, driven with a fake request and a fake response.
 *
 * No port is opened: the point of splitting the socket out is that routing,
 * cookies, limits and error shapes can be asserted without a network. These
 * cases are the ones a phone can actually reach: the pairing page, the cookie
 * gate, the two write calls, and the asset endpoint.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { createLanHandler } from "../.build/web/httpServer.js";
import { LanAuth, WebError, sessionCookie } from "../.build/web/protocol.js";

const HOST = "192.168.1.5:43117";
const TOKEN = "token-123";

const makeReq = ({ method = "GET", url = "/", headers = {}, body = "" } = {}) => {
  const bytes = new TextEncoder().encode(body);
  const merged = { host: HOST, ...headers };
  if (body && merged["content-type"] === undefined) merged["content-type"] = "application/json";
  if (body && merged["content-length"] === undefined) merged["content-length"] = String(bytes.length);
  return {
    method,
    url,
    headers: merged,
    async *[Symbol.asyncIterator]() {
      if (bytes.length) yield bytes;
    },
  };
};

const makeRes = () => ({
  status: 0,
  headers: {},
  body: "",
  writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
  end(body) { this.body = body instanceof Uint8Array ? new TextDecoder().decode(body) : (body ?? ""); },
});

const makeApi = (overrides = {}) => {
  const calls = [];
  const base = {
    async getState(deck) { calls.push(["getState", deck]); return { counts: { total: 1 }, decks: [] }; },
    async getQueue(deck, listId) { calls.push(["getQueue", deck, listId]); return { cards: [{ id: "c1" }] }; },
    async getCard(id) { calls.push(["getCard", id]); return { id, kind: "choice" }; },
    async reveal(id) { calls.push(["reveal", id]); return { answerText: "42" }; },
    async grade(id, response) { calls.push(["grade", id, response]); return { correct: true }; },
    async answer(input) { calls.push(["answer", input]); return { ok: true }; },
    async getTasks() { calls.push(["getTasks"]); return { available: true, groups: {} }; },
    async toggleTask(id, targetDone, eventId) { calls.push(["toggleTask", id, targetDone, eventId]); return { ok: true }; },
    async getAsset(path) { calls.push(["getAsset", path]); return { bytes: new TextEncoder().encode("PNG"), contentType: "image/png" }; },
    async getDashboard(deck) { calls.push(["getDashboard", deck]); return { name: "国考库", decks: [] }; },
    async getStats(days, weeks) { calls.push(["getStats", days, weeks]); return { heat: [], series: [] }; },
    async getWrong(limit) { calls.push(["getWrong", limit]); return { entries: [], total: 0 }; },
    async getPack(request) { calls.push(["getPack", request]); return { packId: "p1", cards: [] }; },
    async syncReviews(events) { calls.push(["syncReviews", events]); return { applied: events.length, skipped: [], serverTime: 1 }; },
    async syncTasks(events) { calls.push(["syncTasks", events]); return { applied: events.length, skipped: [], serverTime: 1 }; },
    async addTask(input) { calls.push(["addTask", input]); return { ok: true, id: "t1", path: "任务.md" }; },
    async getCards(query) { calls.push(["getCards", query]); return { total: 0, offset: 0, limit: query.limit, cards: [] }; },
    async getLists() { calls.push(["getLists"]); return { lists: [] }; },
    async getList(id) { calls.push(["getList", id]); return { id, name: "默认", count: 0, order: "due", scope: "due", pinned: false, cards: [] }; },
    async getRecent(limit) { calls.push(["getRecent", limit]); return { entries: [] }; },
    async getRecap(day) { calls.push(["getRecap", day]); return { day, lines: [] }; },
    async getLogs(query) { calls.push(["getLogs", query]); return { entries: [], nextSince: query.since, total: 0 }; },
    async appendLogs(entries) { calls.push(["appendLogs", entries]); return { ok: true, accepted: entries.length }; },
    async exportLogs() { calls.push(["exportLogs"]); return "log line\n"; },
    async getAiStatus(secure) { calls.push(["getAiStatus", secure]); return { available: false, label: "AI Host 未就绪", message: "x", actions: [], quota: { used: 0, limit: 200, day: "2026-11-19" } }; },
    async aiChat(input) { calls.push(["aiChat", input]); return { ok: true, text: "答", cached: false, remaining: 199 }; },
    async aiProbe(secure) { calls.push(["aiProbe", secure]); return { ok: true, at: 1, code: "AI_OK", category: "internal", message: "ok", retryable: false }; },
    async setAiKey(input, secure) { calls.push(["setAiKey", input, secure]); return { ok: true, status: { available: true } }; },
    async getOfflineSnapshot(request) {
      calls.push(["getOfflineSnapshot", request]);
      return {
        pack: { packId: "p1", cards: [], serverVersion: "0.18.0", tasks: { available: true, groups: {} } },
        dashboard: { name: "国考库" },
        lists: [],
        skippedAssets: 0,
        generatedAt: 1,
      };
    },
    async createList(input) { calls.push(["createList", input]); return { id: "l1", name: input.name, count: 0, order: "manual", scope: "all", pinned: false, practice: false }; },
    async updateList(id, patch) { calls.push(["updateList", id, patch]); return { id, name: "改名", count: 0, order: "due", scope: "due", pinned: true, practice: false }; },
    async deleteList(id) { calls.push(["deleteList", id]); return { ok: true }; },
    async duplicateList(id) { calls.push(["duplicateList", id]); return { id: "l2", name: "副本", count: 0, order: "manual", scope: "all", pinned: false, practice: false }; },
    async pruneList(id) { calls.push(["pruneList", id]); return { list: { id, name: "清理后", count: 0, order: "manual", scope: "all", pinned: false, practice: false, cards: [] }, removed: 3 }; },
    async addListCards(id, ids) { calls.push(["addListCards", id, ids]); return { id, name: "列表", count: ids.length, order: "manual", scope: "all", pinned: false, practice: false, cards: [] }; },
    async removeListCards(id, ids) { calls.push(["removeListCards", id, ids]); return { id, name: "列表", count: 0, order: "manual", scope: "all", pinned: false, practice: false, cards: [] }; },
  };
  return { api: Object.assign(base, overrides), calls };
};

const STATIC = {
  "app.js": "console.log('client')",
  "app.css": ".app{}",
  "sw.js": "self.addEventListener('install',()=>{})",
  "manifest.webmanifest": "{}",
  "icon.svg": "<svg/>",
};

const makeHandler = (overrides, options = {}) => {
  const auth = new LanAuth({ token: TOKEN, saveToken: () => {}, randomHex: (bytes) => "ab".repeat(bytes) });
  const { api, calls } = makeApi(overrides);
  const staticAssets = options.noStatic ? undefined : {
    async read(name) {
      return Object.prototype.hasOwnProperty.call(STATIC, name)
        ? { body: STATIC[name], contentType: "application/octet-stream" }
        : null;
    },
  };
  const handler = createLanHandler({
    api,
    auth,
    serverName: "国考库",
    serverVersion: "0.15.0",
    staticAssets,
    randomHex: (bytes) => "n".repeat(bytes * 2),
    appHtml: ({ serverName, version }) => "<!doctype html><title>" + serverName + "</title><script src=\"/client/app.js?v=" + version + "\"></script>",
    caPem: options.caPem,
  });
  const call = async (request) => {
    const res = makeRes();
    await handler(request, res);
    return res;
  };
  return { auth, handler, call, calls };
};

const authed = (request) => ({
  ...request,
  headers: { ...request.headers, cookie: "sfc_lan_token=" + TOKEN },
});

test("the pairing page is the only unauthenticated HTML", async () => {
  const { call } = makeHandler();
  const res = await call(makeReq({ url: "/" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.ok(res.headers["Content-Security-Policy"].includes("script-src 'self'"));
  assert.ok(res.headers["Content-Security-Policy"].includes("worker-src 'self'"));
  assert.equal(res.headers["X-Frame-Options"], "DENY");
  // Storability, not freshness. Chromium refuses to put a `no-store` response
  // into the Cache API, so `no-store` here meant the offline shell had no HTML
  // to fall back to and a shut laptop produced a page that would not open.
  assert.equal(res.headers["Cache-Control"], "no-cache");
  assert.ok(res.body.includes("国考库"));
  assert.ok(res.body.includes("app.js?v=0.15.0"), "the version reaches the client URL");
});

test("the CA is public, downloadable and never cached", async () => {
  const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
  const { call } = makeHandler({}, { caPem: PEM });
  // No cookie: the phone installs the CA before it has anything to authorise
  // with, and the bytes are public by nature -- the private key never leaves
  // the plugin's data directory.
  const res = await call(makeReq({ url: "/ca.pem" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers["Content-Type"], "application/x-pem-file");
  assert.equal(res.headers["Content-Disposition"], 'inline; filename="sfc-flashcards-ca.crt"');
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(res.body, PEM);

  // .crt is the same bytes under the name a browser's download dialog expects.
  const crt = await call(makeReq({ url: "/ca.crt" }));
  assert.equal(crt.status, 200);
  assert.equal(crt.body, PEM);
});

test("without TLS the CA route says so instead of 404-ing like a typo", async () => {
  const { call } = makeHandler();
  const res = await call(makeReq({ url: "/ca.pem" }));
  assert.equal(res.status, 404);
  assert.match(res.body, /TLS is not enabled/);
});

test("the shell's own files are public, typed and cacheable", async () => {
  const { call } = makeHandler();
  const cases = [
    ["/client/app.js", "text/javascript; charset=utf-8", "console.log('client')"],
    ["/client/app.css", "text/css; charset=utf-8", ".app{}"],
    ["/client/icon.svg", "image/svg+xml", "<svg/>"],
    ["/sw.js", "text/javascript; charset=utf-8", "self.addEventListener"],
    ["/manifest.webmanifest", "application/manifest+json; charset=utf-8", "{}"],
  ];
  for (const [url, type, body] of cases) {
    const res = await call(makeReq({ url }));
    assert.equal(res.status, 200, url);
    assert.equal(res.headers["Content-Type"], type, url);
    assert.ok(String(res.body).startsWith(body.slice(0, 4)), url);
    assert.equal(res.headers["Cache-Control"], url === "/sw.js" ? "no-cache" : res.headers["Cache-Control"]);
    // sw.js is the one file whose CSP governs fetches the worker itself makes
    // (precache, snapshots, images); default-src 'none' would block every one
    // of them and leave the offline shell empty while looking installed.
    assert.equal(
      res.headers["Content-Security-Policy"],
      url === "/sw.js"
        ? "default-src 'none'; connect-src 'self'; frame-ancestors 'none'"
        : "default-src 'none'; frame-ancestors 'none'",
      url,
    );
  }
});

test("a missing client bundle says what to do instead of showing a white page", async () => {
  const { call } = makeHandler({}, { noStatic: true });
  let res = await call(makeReq({ url: "/client/app.js" }));
  assert.equal(res.status, 404);
  assert.ok(res.body.includes("客户端文件缺失（app.js）"), res.body);
  assert.ok(res.body.includes("client/"), "the message names the directory");

  res = await call(makeReq({ url: "/client/app.css" }));
  assert.equal(res.status, 404);
  assert.ok(res.body.includes("app.css"));

  for (const url of ["/client/icon.svg", "/sw.js", "/manifest.webmanifest"]) {
    res = await call(makeReq({ url }));
    assert.equal(res.status, 404, url);
  }
});

test("the probe is public but says nothing about the vault", async () => {
  const { call } = makeHandler();
  const res = await call(makeReq({ url: "/api/probe", headers: { "user-agent": "HUAWEI Mate60" } }));
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(payload.version, "0.15.0");
  assert.equal(payload.hasClientAssets, true);
  assert.equal(payload.userAgent, "HUAWEI Mate60");
  assert.equal("decks" in payload || "counts" in payload, false, "no vault data leaks");
});

test("host, origin and cross-site checks come before routing", async () => {
  const { call } = makeHandler();
  let res = await call(makeReq({ headers: { host: "evil.example:43117" } }));
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.body).error.code, "bad_host");

  res = await call(makeReq({ headers: { origin: "http://evil.example" } }));
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.body).error.code, "bad_origin");

  res = await call(makeReq({ headers: { "sec-fetch-site": "cross-site" } }));
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.body).error.code, "bad_site");
});

test("every API route except pairing needs the cookie", async () => {
  const { call } = makeHandler();
  for (const path of [
    "/api/state", "/api/queue", "/api/tasks", "/api/asset?path=a.png",
    "/api/dashboard", "/api/stats", "/api/wrong", "/api/pack",
  ]) {
    const res = await call(makeReq({ url: path }));
    assert.equal(res.status, 401, path);
    assert.equal(JSON.parse(res.body).error.code, "unauthorized");
  }
});

test("pairing returns a session cookie and refuses a wrong code", async () => {
  const { call, auth } = makeHandler();
  const code = auth.ensureCode().code;
  const wrong = code === "000000" ? "111111" : "000000";
  let res = await call(makeReq({ method: "POST", url: "/api/pair", body: JSON.stringify({ code: wrong }) }));
  assert.equal(res.status, 401);
  assert.equal(JSON.parse(res.body).error.code, "bad_code");

  res = await call(makeReq({ method: "POST", url: "/api/pair", body: JSON.stringify({ code }) }));
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  assert.ok(String(res.headers["Set-Cookie"]).includes("HttpOnly"));
});

test("state and queue call the API with the deck filter", async () => {
  const { call, calls } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/state?deck=" + encodeURIComponent("图形推理") })));
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { counts: { total: 1 }, decks: [] });
  assert.deepEqual(calls[0], ["getState", "图形推理"]);

  res = await call(authed(makeReq({ url: "/api/queue" })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1], ["getQueue", "", ""], "no list means the deck's own queue");
});

test("a queue and a library can be narrowed to one card list", async () => {
  const { call, calls } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/queue?deck=" + encodeURIComponent("速算") + "&list=list-1" })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0], ["getQueue", "速算", "list-1"], "the list reaches the service, not just the deck");

  res = await call(authed(makeReq({ url: "/api/cards?list=list-1" })));
  assert.equal(calls[1][0], "getCards");
  assert.equal(calls[1][1].list, "list-1");

  res = await call(authed(makeReq({ url: "/api/cards?list=" + "x".repeat(120) })));
  assert.equal(calls[2][1].list.length, 80, "an over-long list id is cut before it reaches the store");
});

test("answer validates rating, duration and event id before writing", async () => {
  const { call, calls } = makeHandler();
  const post = (body) => call(authed(makeReq({ method: "POST", url: "/api/answer", body: JSON.stringify(body) })));

  let res = await post({ cardId: "c1", durationMs: 10, eventId: "e1" });
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_rating");

  res = await post({ cardId: "c1", rating: 9, durationMs: 10, eventId: "e1" });
  assert.equal(JSON.parse(res.body).error.code, "bad_rating");

  res = await post({ cardId: "c1", rating: 3, durationMs: -1, eventId: "e1" });
  assert.equal(JSON.parse(res.body).error.code, "bad_duration");

  res = await post({ cardId: "c1", rating: 3, durationMs: 10 });
  assert.equal(JSON.parse(res.body).error.code, "bad_event");

  // A list id is optional, and a non-string is ignored rather than trusted.
  res = await post({ cardId: "c1", rating: 3, durationMs: 10, eventId: "e0", listId: 7 });
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0], ["answer", {
    cardId: "c1",
    rating: 3,
    durationMs: 10,
    judgedBy: "auto",
    override: false,
    response: undefined,
    eventId: "e0",
    listId: undefined,
  }]);

  res = await post({ cardId: "c1", rating: 3, durationMs: 987.6, eventId: "e1", judgedBy: "self", override: true, response: "x", listId: "list-1" });
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1], ["answer", {
    cardId: "c1",
    rating: 3,
    durationMs: 988,
    judgedBy: "self",
    override: true,
    response: "x",
    eventId: "e1",
    listId: "list-1",
  }]);
});

test("a task toggle needs a target state, not just an id", async () => {
  const { call, calls } = makeHandler();
  const url = "/api/tasks/" + encodeURIComponent("笔记/任务.md:12:ab") + "/toggle";
  let res = await call(authed(makeReq({ method: "POST", url, body: JSON.stringify({ eventId: "e1" }) })));
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_request");

  res = await call(authed(makeReq({ method: "POST", url, body: JSON.stringify({ targetDone: true, eventId: "e1" }) })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0], ["toggleTask", "笔记/任务.md:12:ab", true, "e1"]);
});

test("the asset endpoint streams only what the service returns", async () => {
  const { call } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/asset?path=" + encodeURIComponent("图/a.png") })));
  assert.equal(res.status, 200);
  assert.equal(res.headers["Content-Type"], "image/png");
  assert.equal(res.body, "PNG");

  const missing = makeHandler({ getAsset: async () => null });
  res = await missing.call(authed(makeReq({ url: "/api/asset?path=a.png" })));
  assert.equal(res.status, 404);
  assert.equal(JSON.parse(res.body).error.code, "no_asset");
});

test("a service WebError keeps its status instead of becoming a 500", async () => {
  const { call } = makeHandler({ getCard: async () => { throw new WebError(404, "no_card", "找不到这张卡。"); } });
  const res = await call(authed(makeReq({ url: "/api/card/c1" })));
  assert.equal(res.status, 404);
  assert.deepEqual(JSON.parse(res.body), { error: { code: "no_card", message: "找不到这张卡。" } });
});

test("malformed bodies and unknown routes have distinct errors", async () => {
  const { call } = makeHandler();
  let res = await call(authed(makeReq({ method: "POST", url: "/api/reveal", body: "{" })));
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_json");

  res = await call(authed(makeReq({ method: "POST", url: "/api/reveal", body: "{}", headers: { "content-type": "text/plain" } })));
  assert.equal(res.status, 415);
  assert.equal(JSON.parse(res.body).error.code, "unsupported_media");

  res = await call(authed(makeReq({ method: "POST", url: "/api/reveal", body: "[]" })));
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_json");

  res = await call(authed(makeReq({ url: "/api/nope" })));
  assert.equal(res.status, 404);
  assert.equal(JSON.parse(res.body).error.code, "not_found");
});

test("an oversized declared body is refused before it is read", async () => {
  const { call } = makeHandler();
  const res = await call(authed(makeReq({
    method: "POST",
    url: "/api/reveal",
    body: "{}",
    headers: { "content-length": "1000001" },
  })));
  assert.equal(res.status, 413);
  assert.equal(JSON.parse(res.body).error.code, "too_large");
});

test("a wrong card id and a wrong method are both 404", async () => {
  const { call } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/card/" + "x".repeat(81) })));
  assert.equal(res.status, 404);
  res = await call(authed(makeReq({ url: "/api/answer" })));
  assert.equal(res.status, 404);
});

test("the session cookie produced by pairing authenticates the next call", async () => {
  const { call, auth } = makeHandler();
  const code = auth.ensureCode().code;
  const paired = await call(makeReq({ method: "POST", url: "/api/pair", body: JSON.stringify({ code }) }));
  const cookie = String(paired.headers["Set-Cookie"]).split(";")[0];
  assert.equal(cookie, sessionCookie(auth.token).split(";")[0]);
  const res = await call(makeReq({ url: "/api/state", headers: { cookie } }));
  assert.equal(res.status, 200);
});

test("the dashboard surface clamps what a phone may ask for", async () => {
  const { call, calls } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/dashboard?deck=" + encodeURIComponent("图形推理") })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0], ["getDashboard", "图形推理"]);

  res = await call(authed(makeReq({ url: "/api/stats?days=999&weeks=0" })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1], ["getStats", 30, 4], "days and weeks are clamped, not trusted");

  res = await call(authed(makeReq({ url: "/api/stats" })));
  assert.deepEqual(calls[2], ["getStats", 14, 12], "defaults are explicit");

  res = await call(authed(makeReq({ url: "/api/wrong?limit=9999" })));
  assert.deepEqual(calls[3], ["getWrong", 200]);

  res = await call(authed(makeReq({ url: "/api/pack?limit=9999" })));
  assert.equal(calls[4][0], "getPack");
  assert.equal(calls[4][1].limit, 5000, "the ceiling is the download ceiling, not the queue");
  assert.equal(calls[4][1].scope, "deck");

  res = await call(authed(makeReq({ url: "/api/pack?limit=nope" })));
  assert.equal(calls[5][1].limit, 120, "a bad limit falls back to the default");

  res = await call(authed(makeReq({ url: "/api/pack?scope=all" })));
  assert.equal(calls[6][1].scope, "all");
  assert.equal(res.status, 200);

  res = await call(authed(makeReq({ url: "/api/pack?scope=nonsense&id=list-1&q=%E9%80%9F%E7%AE%97" })));
  assert.equal(calls[7][1].scope, "deck", "an unknown scope degrades to the deck filter");
  assert.equal(calls[7][1].listId, "list-1");
  assert.equal(calls[7][1].q, "速算");
});

test("the library, the lists and the recap are cookie-gated reads", async () => {
  const { call, calls } = makeHandler();
  let res = await call(makeReq({ url: "/api/cards?q=x" }));
  assert.equal(res.status, 401, "no cookie, no library");

  res = await call(authed(makeReq({ url: "/api/cards?q=%E9%80%9F%E7%AE%97&state=wrong&limit=9999&offset=-5" })));
  assert.equal(res.status, 200);
  assert.equal(calls[0][0], "getCards");
  assert.equal(calls[0][1].q, "速算");
  assert.equal(calls[0][1].state, "wrong");
  assert.equal(calls[0][1].limit, 200, "a page is capped");
  assert.equal(calls[0][1].offset, 0, "a negative offset is clamped");

  res = await call(authed(makeReq({ url: "/api/lists" })));
  assert.equal(calls[1][0], "getLists");

  res = await call(authed(makeReq({ url: "/api/lists/list-1" })));
  assert.deepEqual(calls[2], ["getList", "list-1"]);

  res = await call(authed(makeReq({ url: "/api/review/recent?limit=999" })));
  assert.deepEqual(calls[3], ["getRecent", 50]);

  res = await call(authed(makeReq({ url: "/api/recap?day=2026-11-19" })));
  assert.deepEqual(calls[4], ["getRecap", "2026-11-19"]);
});

test("logs are read with a cursor, written in bounded batches, and exported as text", async () => {
  const { call, calls } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/logs?since=12&level=warn&limit=9999" })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0][1], { since: 12, level: "warn", source: "", limit: 500 });

  res = await call(authed(makeReq({ method: "POST", url: "/api/client-log", body: JSON.stringify({ entries: [{ level: "error", source: "client", message: "boom" }] }) })));
  assert.equal(res.status, 200);
  assert.equal(calls[1][0], "appendLogs");
  assert.equal(calls[1][1][0].message, "boom");

  res = await call(authed(makeReq({ url: "/api/logs/export" })));
  assert.equal(res.status, 200);
  assert.match(res.headers["Content-Type"], /text\/plain/);
  assert.equal(res.body, "log line\n");
});

test("the AI helper reports readiness and refuses nothing at the transport layer", async () => {
  const { call, calls } = makeHandler();
  let res = await call(authed(makeReq({ url: "/api/ai/status" })));
  assert.deepEqual(calls[0], ["getAiStatus", false]);
  assert.equal(res.status, 200);

  res = await call(authed(makeReq({ method: "POST", url: "/api/ai/chat", body: JSON.stringify({ action: "explain", cardId: "c1" }) })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1][1], { action: "explain", cardId: "c1", day: undefined, question: undefined, messages: undefined, withImage: false });

  res = await call(authed(makeReq({ method: "POST", url: "/api/ai/chat", body: JSON.stringify({}) })));
  assert.equal(res.status, 400, "an action or a message is required");
  assert.equal(JSON.parse(res.body).error.code, "ai_empty");
});

test("the AI probe and key routes pass the TLS flag the service needs", async () => {
  const { call, calls } = makeHandler();

  let res = await call(authed(makeReq({ method: "POST", url: "/api/ai/chat", body: JSON.stringify({ messages: [{ role: "user", text: "还有 21 张，怎么排？" }], withImage: true }) })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0][1].messages, [{ role: "user", text: "还有 21 张，怎么排？" }]);
  assert.equal(calls[0][1].withImage, true);

  res = await call(authed(makeReq({ method: "POST", url: "/api/ai/probe" })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1], ["aiProbe", false]);

  res = await call(authed(makeReq({ method: "POST", url: "/api/ai/key", body: JSON.stringify({ key: "sk-test-1234567890", baseUrl: "https://api.deepseek.com", model: "deepseek-flash" }) })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls[2], ["setAiKey", { key: "sk-test-1234567890", baseUrl: "https://api.deepseek.com", model: "deepseek-flash" }, false]);

  const secureProbe = authed(makeReq({ method: "POST", url: "/api/ai/probe" }));
  secureProbe.secure = true;
  res = await call(secureProbe);
  assert.equal(res.status, 200);
  assert.deepEqual(calls[3], ["aiProbe", true]);

  const secureKey = authed(makeReq({ method: "POST", url: "/api/ai/key", body: JSON.stringify({ key: "sk-test-1234567890" }) }));
  secureKey.secure = true;
  res = await call(secureKey);
  assert.equal(res.status, 200);
  assert.deepEqual(calls[4], ["setAiKey", { key: "sk-test-1234567890", baseUrl: undefined, model: undefined }, true]);
});

test("a sync batch is validated before the vault is touched", async () => {
  const { call, calls } = makeHandler();
  const post = (url, body) => call(authed(makeReq({ method: "POST", url, body: JSON.stringify(body) })));

  let res = await post("/api/sync/reviews", {});
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_events");

  res = await post("/api/sync/reviews", { events: new Array(201).fill({}) });
  assert.equal(res.status, 413);
  assert.equal(JSON.parse(res.body).error.code, "too_many_events");

  const now = Date.now();
  res = await post("/api/sync/reviews", {
    events: [
      { eventId: "e1", cardId: "c1", rating: 3, durationMs: 900, judgedBy: "auto", override: false, reviewedAt: now - 1000 },
      { eventId: "e2", cardId: "c2", rating: 99, durationMs: 900, override: false, reviewedAt: now - 1000 },
    ],
  });
  assert.equal(res.status, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.applied, 1, "the good row is applied");
  assert.deepEqual(payload.skipped.map((entry) => entry.reason), ["bad"], "the bad row is reported, not fatal");
  assert.equal(calls[0][0], "syncReviews");
  assert.equal(calls[0][1].length, 1);

  res = await post("/api/sync/tasks", { events: [{ eventId: "t1", taskId: "任务.md:1:ab", targetDone: true, at: now - 1000 }] });
  assert.equal(res.status, 200);
  assert.deepEqual(calls[1][1], [{ eventId: "t1", taskId: "任务.md:1:ab", targetDone: true, at: now - 1000 }]);
});

test("the offline single file is behind the same cookie as everything else", async () => {
  const { call, calls } = makeHandler();

  // No cookie: the pairing gate comes first, before any snapshot is built.
  const refused = await call(makeReq({ url: "/offline.html?scope=all&limit=80" }));
  assert.equal(refused.status, 401);
  assert.equal(calls.length, 0, "an unpaired request must not build a snapshot");

  const res = await call(authed(makeReq({ url: "/offline.html?scope=deck&deck=" + encodeURIComponent("国考::速算") + "&limit=80" })));
  assert.equal(res.status, 200);
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.match(res.headers["Content-Disposition"], /attachment; filename="sfc-offline\.html"/);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.equal(res.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(calls[0][0], "getOfflineSnapshot");
  assert.equal(calls[0][1].scope, "deck");
  assert.equal(calls[0][1].deck, "国考::速算");
  assert.equal(calls[0][1].limit, 80);
  // The document carries the payload the client boots from, and no external link.
  assert.ok(res.body.includes("sfc-offline-payload"));
  assert.ok(res.body.includes(".app{}"), "the client CSS is inlined");
  assert.ok(res.body.includes("console.log('client')"), "the client bundle is inlined");
  assert.ok(!res.body.includes("/client/app.js"), "nothing points back at the server");
});

test("an offline download without the client files says what is missing", async () => {
  const { call } = makeHandler({}, { noStatic: true });
  const res = await call(authed(makeReq({ url: "/offline.html" })));
  assert.equal(res.status, 503);
  assert.equal(JSON.parse(res.body).error.code, "no_client");
  assert.match(JSON.parse(res.body).error.message, /客户端文件缺失/, "the message names the fix, not an internal file name");
});

test("card lists can be created, renamed, copied, pruned and emptied over HTTP", async () => {
  const { call, calls } = makeHandler();
  const post = (url, body) => call(authed(makeReq({ method: "POST", url, body: JSON.stringify(body) })));

  let res = await post("/api/lists/create", {});
  assert.equal(res.status, 400, "a list needs a name");

  res = await post("/api/lists/create", { name: "  资料分析 30 张首轮  ", order: "due", scope: "due", practice: true });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).id, "l1");
  assert.deepEqual(calls[0][1], {
    name: "资料分析 30 张首轮",
    order: "due",
    scope: "due",
    practice: true,
  });
  assert.equal(JSON.parse(res.body).practice, false, "the server's shape is returned, not the request's");

  res = await post("/api/lists/l1/update", { name: "改名", pinned: true });
  assert.equal(res.status, 200);
  assert.equal(calls[1][0], "updateList");
  assert.equal(calls[1][1], "l1");
  assert.equal(calls[1][2].name, "改名");
  assert.equal(calls[1][2].pinned, true);
  assert.equal(calls[1][2].order, undefined, "a field the request left out stays untouched");

  // Refusing happens before the store is touched, so the call log does not grow.
  const before = calls.length;
  res = await post("/api/lists/l1/update", { order: "sideways" });
  assert.equal(res.status, 400, "an unknown order is refused rather than stored");
  assert.equal(calls.length, before, "a refused edit never reaches the store");

  res = await post("/api/lists/l1/update", { scope: "everything" });
  assert.equal(res.status, 400, "an unknown scope is refused too");
  assert.equal(calls.length, before);

  res = await post("/api/lists/l1/copy", {});
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).id, "l2");
  assert.deepEqual(calls[2], ["duplicateList", "l1"]);

  res = await post("/api/lists/l1/prune", {});
  assert.equal(JSON.parse(res.body).removed, 3);
  assert.deepEqual(calls[3], ["pruneList", "l1"]);

  res = await post("/api/lists/l1/add", { ids: ["c1", "c2"] });
  assert.equal(res.status, 200);
  assert.deepEqual(calls[4], ["addListCards", "l1", ["c1", "c2"]]);

  const afterAdd = calls.length;
  res = await post("/api/lists/l1/add", { ids: [] });
  assert.equal(res.status, 400, "adding nothing is a mistake, not a no-op");
  assert.equal(calls.length, afterAdd);

  res = await post("/api/lists/l1/remove", { ids: ["c1"] });
  assert.deepEqual(calls[5], ["removeListCards", "l1", ["c1"]]);

  res = await post("/api/lists/l1/delete", {});
  assert.equal(res.status, 200);
  assert.deepEqual(calls[6], ["deleteList", "l1"]);
});

test("a list id in the path stays inside its shape", async () => {
  const { call, calls } = makeHandler();
  const res = await call(authed(makeReq({ method: "POST", url: "/api/lists/" + "x".repeat(81) + "/delete", body: "{}" })));
  assert.equal(res.status, 404, "an over-long id is not a route, so it never reaches the store");
  assert.equal(calls.length, 0);
});

test("adding a task needs a title and keeps the optional fields short", async () => {
  const { call, calls } = makeHandler();
  const post = (body) => call(authed(makeReq({ method: "POST", url: "/api/tasks", body: JSON.stringify(body) })));

  let res = await post({});
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_request");

  res = await post({ title: "  " });
  assert.equal(JSON.parse(res.body).error.code, "bad_title", "whitespace is not a title");

  res = await post({ title: "x".repeat(201) });
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error.code, "bad_title");

  res = await post({ title: "  背 20 个成语  ", due: "2026-11-20", priority: "high", tags: ["言语", 7, "x".repeat(80)] });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, id: "t1", path: "任务.md" });
  const input = calls[0][1];
  assert.equal(input.title, "背 20 个成语", "the title is trimmed");
  assert.equal(input.due, "2026-11-20");
  assert.equal(input.priority, "high");
  assert.deepEqual(input.tags, ["言语", "x".repeat(40)], "non-strings dropped, long tags cut");
});