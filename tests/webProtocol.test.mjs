/**
 * The protocol layer: routing, pairing, request policy and input validation.
 *
 * Everything here is pure, so each rule is one assertion rather than a manual
 * phone test. The security cases matter most: a host header that is neither
 * loopback nor private LAN is how DNS rebinding reaches the API, and a replayed
 * toggle is how a tick silently undoes itself.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COOKIE_NAME,
  DEFAULT_PORT,
  EventCache,
  LanAuth,
  WebError,
  asAnswerResponse,
  asCardId,
  asDuration,
  asEventId,
  asRating,
  asTaskId,
  bodyTooLarge,
  assetCsp,
  clearSessionCookie,
  cookieValue,
  pageCsp,
  isAllowedHost,
  matchRoute,
  originAllowed,
  securityHeaders,
  resolveToken,
  sessionCookie,
  timingSafeEqual,
} from "../.build/web/protocol.js";

test("matchRoute maps every documented route and refuses the rest", () => {
  assert.deepEqual(matchRoute("GET", "/"), { name: "index" });
  assert.deepEqual(matchRoute("GET", "/index.html"), { name: "index" });
  assert.deepEqual(matchRoute("POST", "/api/pair"), { name: "pair" });
  assert.deepEqual(matchRoute("GET", "/api/state"), { name: "state" });
  assert.deepEqual(matchRoute("GET", "/api/queue"), { name: "queue" });
  assert.deepEqual(matchRoute("GET", "/api/card/abc_-1"), { name: "card", id: "abc_-1" });
  assert.deepEqual(matchRoute("POST", "/api/reveal"), { name: "reveal" });
  assert.deepEqual(matchRoute("POST", "/api/grade"), { name: "grade" });
  assert.deepEqual(matchRoute("POST", "/api/answer"), { name: "answer" });
  assert.deepEqual(matchRoute("GET", "/api/tasks"), { name: "tasks" });
  assert.deepEqual(matchRoute("GET", "/api/asset"), { name: "asset" });

  // v0.15: the shell's own files, the dashboard surface, and the offline pack.
  assert.deepEqual(matchRoute("GET", "/client/app.js"), { name: "client-js" });
  // The CA is fetched by a phone *before* it has any cookie, so it is a public
  // GET like /manifest.webmanifest -- and a POST is still refused.
  assert.deepEqual(matchRoute("GET", "/ca.pem"), { name: "ca" });
  assert.deepEqual(matchRoute("GET", "/ca.crt"), { name: "ca" });
  assert.equal(matchRoute("POST", "/ca.pem"), null);
  assert.deepEqual(matchRoute("GET", "/client/app.css"), { name: "client-css" });
  assert.deepEqual(matchRoute("GET", "/client/icon.svg"), { name: "client-icon" });
  assert.deepEqual(matchRoute("GET", "/sw.js"), { name: "sw" });
  assert.deepEqual(matchRoute("GET", "/manifest.webmanifest"), { name: "manifest" });
  assert.deepEqual(matchRoute("GET", "/api/probe"), { name: "probe" });
  assert.deepEqual(matchRoute("GET", "/api/dashboard"), { name: "dashboard" });
  assert.deepEqual(matchRoute("GET", "/api/stats"), { name: "stats" });
  assert.deepEqual(matchRoute("GET", "/api/wrong"), { name: "wrong" });
  assert.deepEqual(matchRoute("GET", "/api/pack"), { name: "pack" });
  assert.deepEqual(matchRoute("POST", "/api/sync/reviews"), { name: "sync-reviews" });
  assert.deepEqual(matchRoute("POST", "/api/sync/tasks"), { name: "sync-tasks" });
  assert.deepEqual(matchRoute("POST", "/api/tasks"), { name: "task-add" });
  assert.equal(matchRoute("GET", "/api/pack/../etc"), null);
  assert.equal(matchRoute("POST", "/client/app.js"), null);
  assert.equal(matchRoute("GET", "/client/secret.txt"), null);

  assert.deepEqual(matchRoute("POST", "/api/tasks/" + encodeURIComponent("笔记/任务.md:12:ab") + "/toggle"), {
    name: "toggle",
    id: "笔记/任务.md:12:ab",
  });
  assert.equal(matchRoute("GET", "/api/answer"), null);
  assert.equal(matchRoute("POST", "/api/state"), null);
  assert.equal(matchRoute("GET", "/api/card/" + "x".repeat(81)), null);
  assert.equal(matchRoute("GET", "/api/tasks/x/toggle"), null);
  assert.equal(matchRoute("POST", "/api/tasks/%E0%A4%A/toggle"), null);
});

test("the offline page and the card-list actions have their own routes", () => {
  assert.deepEqual(matchRoute("GET", "/offline.html"), { name: "offline-page" });
  assert.equal(matchRoute("POST", "/offline.html"), null, "the file is a download, not an API call");

  assert.deepEqual(matchRoute("POST", "/api/lists/create"), { name: "list-create" });

  // A verb on a list only counts for the six the phone actually uses, and the
  // id keeps the same shape as every other id in the API.
  for (const verb of ["update", "delete", "copy", "prune", "add", "remove"]) {
    assert.deepEqual(matchRoute("POST", "/api/lists/cl-1/" + verb), { name: "list-" + verb, id: "cl-1" }, verb);
    assert.equal(matchRoute("GET", "/api/lists/cl-1/" + verb), null, verb + " is a write");
  }
  assert.equal(matchRoute("POST", "/api/lists/cl-1/rename"), null);
  assert.equal(matchRoute("POST", "/api/lists/" + "x".repeat(81) + "/delete"), null);
  assert.equal(matchRoute("POST", "/api/lists/cl-1/delete/extra"), null);

  // Existing routes keep their meaning: order is not a list id, and neither is
  // "order" a verb, which is why the sorts are matched before the id pattern.
  assert.deepEqual(matchRoute("POST", "/api/lists/order"), { name: "lists-order" });
  assert.deepEqual(matchRoute("POST", "/api/lists/cl-1/order"), { name: "list-order", id: "cl-1" });
  assert.deepEqual(matchRoute("POST", "/api/lists/cl-1/move"), { name: "list-move", id: "cl-1" });
  assert.deepEqual(matchRoute("GET", "/api/lists/cl-1"), { name: "list", id: "cl-1" });
});

test("only literal loopback and private LAN host headers are accepted", () => {
  for (const host of ["localhost", "localhost:43117", "127.0.0.1:1", "127.8.9.10", "10.0.0.7:43117", "192.168.1.20", "172.16.0.1", "172.31.255.255", "[::1]:43117", "::1"]) {
    assert.equal(isAllowedHost(host), true, host);
  }
  for (const host of ["", "example.com", "example.com:43117", "172.15.0.1", "172.32.0.1", "8.8.8.8", "192.169.1.1", "127.bad.0.1", "localhost.evil.com"]) {
    assert.equal(isAllowedHost(host), false, host);
  }
  assert.equal(isAllowedHost(undefined), false);
});

test("an Origin must equal this server's address, and its absence is allowed", () => {
  assert.equal(originAllowed(undefined, "192.168.1.5:43117"), true);
  assert.equal(originAllowed("http://192.168.1.5:43117", "192.168.1.5:43117"), true);
  // The same handler answers on the TLS port, so the scheme is not compared --
  // the address is, because that is the part DNS rebinding would change.
  assert.equal(originAllowed("https://192.168.1.5:43118", "192.168.1.5:43118"), true);
  assert.equal(originAllowed("https://192.168.1.5:43117", "192.168.1.5:43117"), true);
  assert.equal(originAllowed("https://evil.test", "192.168.1.5:43117"), false);
  assert.equal(originAllowed("http://evil.test", "192.168.1.5:43117"), false);
  assert.equal(originAllowed("http://192.168.1.5:43118", "192.168.1.5:43117"), false);
  assert.equal(originAllowed("file://192.168.1.5:43117", "192.168.1.5:43117"), false);
  assert.equal(originAllowed("http://192.168.1.5:43117", undefined), false);
});

test("the page CSP allows only this origin, and the asset CSP allows nothing", () => {
  const csp = pageCsp();
  assert.match(csp, /default-src 'none'/);
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("style-src 'self'"));
  assert.ok(csp.includes("worker-src 'self'"), "the offline service worker needs this");
  assert.ok(csp.includes("manifest-src 'self'"));
  assert.ok(csp.includes("connect-src 'self'"));
  assert.ok(csp.includes("img-src 'self' data:"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.equal(/nonce-|unsafe-inline|unsafe-eval/.test(csp), false);

  assert.equal(assetCsp(), "default-src 'none'; frame-ancestors 'none'");

  const headers = securityHeaders();
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["Cache-Control"], "no-store");
  assert.equal(headers["Content-Security-Policy"], csp);
  assert.equal(securityHeaders("public, max-age=60")["Cache-Control"], "public, max-age=60");
});

test("cookies carry the attributes that keep the token away from page scripts", () => {
  assert.ok(sessionCookie("abc").includes(COOKIE_NAME + "=abc"));
  assert.ok(sessionCookie("abc").includes("HttpOnly"));
  assert.ok(sessionCookie("abc").includes("SameSite=Lax"));
  assert.ok(clearSessionCookie().includes("Max-Age=0"));
  assert.equal(cookieValue("a=1; " + COOKIE_NAME + "=tok; b=2", COOKIE_NAME), "tok");
  assert.equal(cookieValue("a=1", COOKIE_NAME), null);
  assert.equal(cookieValue(undefined, COOKIE_NAME), null);
});

test("validation rejects the shapes a phone should never be able to send", () => {
  assert.equal(DEFAULT_PORT, 43117);
  assert.deepEqual([1, 2, 3, 4].map(asRating), [1, 2, 3, 4]);
  assert.equal(asRating(0), null);
  assert.equal(asRating("3"), null);
  assert.equal(asDuration(0), 0);
  assert.equal(asDuration(1234.6), 1235);
  assert.equal(asDuration(-1), null);
  assert.equal(asDuration(600001), null);
  assert.equal(asDuration(Number.NaN), null);
  assert.equal(asEventId("a:b-c_1"), "a:b-c_1");
  assert.equal(asEventId("has space"), null);
  assert.equal(asEventId("x".repeat(121)), null);
  assert.equal(asCardId("abc_-1"), "abc_-1");
  assert.equal(asCardId("a/b"), null);
  assert.equal(asTaskId("笔记.md:1:ab"), "笔记.md:1:ab");
  assert.equal(asTaskId("bad\u0000id"), null);
  assert.equal(bodyTooLarge(1_000_000), false);
  assert.equal(bodyTooLarge(1_000_001), true);
});

test("asAnswerResponse keeps the grader union and strips duplicates", () => {
  assert.deepEqual(asAnswerResponse({ kind: "choice", selected: [2, 0, 2] }), { kind: "choice", selected: [2, 0] });
  assert.deepEqual(asAnswerResponse({ kind: "text", text: "x" }), { kind: "text", text: "x" });
  assert.deepEqual(asAnswerResponse({ kind: "blanks", values: [{ slot: 1, text: "a" }] }), { kind: "blanks", values: [{ slot: 1, text: "a" }] });
  assert.deepEqual(asAnswerResponse({ kind: "boolean", value: false }), { kind: "boolean", value: false });
  assert.deepEqual(asAnswerResponse({ kind: "none" }), { kind: "none" });
  assert.equal(asAnswerResponse({ kind: "choice", selected: [-1] }), null);
  assert.equal(asAnswerResponse({ kind: "choice", selected: "0" }), null);
  assert.equal(asAnswerResponse({ kind: "text", text: 1 }), null);
  assert.equal(asAnswerResponse({ kind: "bogus" }), null);
  assert.equal(asAnswerResponse(null), null);
});

test("resolveToken prefers the durable copy and mirrors it into localStorage", () => {
  // The regression this guards: Obsidian never flushes localStorage on a forced
  // quit, so a start that trusted it alone minted a fresh token and signed
  // every phone out. The file copy must win, and both stores must agree after.
  const stored = new Map();
  const storage = {
    loadLocalStorage: (key) => stored.get(key) ?? null,
    saveLocalStorage: (key, value) => { stored.set(key, value); },
  };
  const durable = "a".repeat(64);
  const first = resolveToken(storage, () => "f".repeat(64), durable);
  assert.equal(first, durable);
  assert.equal(storage.loadLocalStorage("sfc-flashcards:lan-token"), durable);
});

test("resolveToken keeps a stored token and generates one when nothing is known", () => {
  const stored = new Map([["sfc-flashcards:lan-token", "b".repeat(32)]]);
  const storage = {
    loadLocalStorage: (key) => stored.get(key) ?? null,
    saveLocalStorage: (key, value) => { stored.set(key, value); },
  };
  assert.equal(resolveToken(storage, () => "c".repeat(64)), "b".repeat(32));

  const empty = new Map();
  const fresh = {
    loadLocalStorage: (key) => empty.get(key) ?? null,
    saveLocalStorage: (key, value) => { empty.set(key, value); },
  };
  const generated = resolveToken(fresh, () => "d".repeat(64));
  assert.equal(generated, "d".repeat(64));
  assert.equal(fresh.loadLocalStorage("sfc-flashcards:lan-token"), generated);

  // A malformed preferred value is not trusted: it falls back, never persists.
  const bad = resolveToken(fresh, () => "e".repeat(64), "not-a-token");
  assert.equal(bad, "d".repeat(64));
  assert.equal(fresh.loadLocalStorage("sfc-flashcards:lan-token"), "d".repeat(64));
});

test("timingSafeEqual compares the whole string and length", () => {
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});

const makeAuth = (start = 0) => {
  let now = start;
  let seq = 0;
  let saved = "";
  const auth = new LanAuth({
    token: "initial-token",
    saveToken: (value) => { saved = value; },
    now: () => now,
    randomHex: (bytes) => {
      seq += 1;
      return seq.toString(16).padStart(bytes * 2, "0").slice(-bytes * 2);
    },
  });
  return { auth, advance: (ms) => { now += ms; }, saved: () => saved };
};

test("a pairing code is six digits and a wrong code is counted", () => {
  const { auth } = makeAuth();
  const info = auth.ensureCode();
  assert.match(info.code, /^\d{6}$/);
  assert.equal(auth.peekCode().code, info.code);
  const bad = auth.pair("000000" === info.code ? "111111" : "000000");
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "bad_code");
  assert.equal(auth.verify(sessionCookie("initial-token")), true);
});

test("a successful pair keeps the token, so two devices can hold a session", () => {
  const { auth } = makeAuth();
  const first = auth.ensureCode();
  const result = auth.pair(first.code);
  assert.equal(result.ok, true);
  assert.equal(result.token, "initial-token");
  assert.equal(auth.token, "initial-token");
  assert.equal(auth.verify(sessionCookie(result.token)), true);
  assert.equal(auth.pair(first.code).ok, false, "the used code must not pair again");
  // The code rotates on success, so the phone that paired cannot be replayed
  // while the tablet pairs with the fresh one.
  const second = auth.ensureCode();
  assert.notEqual(second.code, first.code);
  assert.equal(auth.pair(second.code).ok, true);
  assert.equal(auth.token, "initial-token", "the second device must not sign the first one out");
});

test("an expired code says so instead of guessing", () => {
  const { auth, advance } = makeAuth();
  const info = auth.ensureCode();
  advance(10 * 60_000 + 1);
  const result = auth.pair(info.code);
  assert.equal(result.ok, false);
  assert.equal(result.code, "expired");
  assert.equal(result.status, 410);
});

test("five bad codes inside a minute lock pairing for ten minutes", () => {
  const { auth, advance } = makeAuth();
  const info = auth.ensureCode();
  const wrong = info.code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i += 1) assert.equal(auth.pair(wrong).code, "bad_code");
  const limited = auth.pair(wrong);
  assert.equal(limited.ok, false);
  assert.equal(limited.code, "rate_limited");
  assert.equal(auth.locked, true);
  advance(10 * 60_000 + 1);
  assert.equal(auth.locked, false);
});

test("reset signs every paired phone out", () => {
  const { auth, saved } = makeAuth();
  const before = auth.token;
  const info = auth.reset();
  assert.match(info.code, /^\d{6}$/);
  assert.notEqual(auth.token, before);
  assert.equal(saved(), auth.token);
  assert.equal(auth.verify(sessionCookie(before)), false);
});

test("EventCache deduplicates retries and forgets them after the ttl", () => {
  let now = 0;
  const cache = new EventCache(1000, 2, () => now);
  cache.set("a", { ok: true });
  assert.deepEqual(cache.get("a"), { ok: true });
  assert.equal(cache.get("b"), null);
  now = 1001;
  assert.equal(cache.get("a"), null);
  cache.set("x", 1);
  cache.set("y", 2);
  cache.set("z", 3);
  assert.equal(cache.get("x"), null, "the oldest entry is evicted at the cap");
  assert.equal(cache.get("z"), 3);
});

test("WebError carries the status the HTTP layer sends", () => {
  const error = new WebError(403, "bad_host", "no");
  assert.equal(error.status, 403);
  assert.equal(error.code, "bad_host");
  assert.equal(error.message, "no");
  assert.equal(error.name, "WebError");
});