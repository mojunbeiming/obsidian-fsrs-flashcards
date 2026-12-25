// The service worker, run in a sandbox with a fake Cache and fetch.
//
// This is the file that decides what "offline" means, and it is the one piece
// of the plugin that cannot be exercised by the HTTP tests: no port, no
// browser, just an event object. So `sw.js` is executed in a vm context with
// real Request/Response objects and two fakes -- the cache store and the
// network -- and the four promises it makes are asserted one by one.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "src/web/client/public/sw.js"), "utf8");
const ORIGIN = "https://192.168.1.240:43118";

function fakeCache(network) {
  const store = new Map();
  return {
    store,
    async put(request, response) {
      store.set(request.url, response);
    },
    async match(request) {
      const key = typeof request === "string" ? request : request.url;
      return store.get(key);
    },
    async add(request) {
      // `add` fetches for us -- but through the sandbox's network, not node's,
      // so an install never quietly reaches out to a real address in a test.
      const url = typeof request === "string" ? request : request.url;
      const response = await network(request);
      if (!response.ok) throw new TypeError("add failed");
      store.set(url, response);
    },
    async keys() {
      return [...store.keys()].map((url) => ({ url }));
    },
    async delete(request) {
      return store.delete(typeof request === "string" ? request : request.url);
    },
  };
}

/** Runs sw.js in a context whose network behaviour the test controls. */
function load({ fetchImpl } = {}) {
  const handlers = {};
  const buckets = new Map();
  const network = fetchImpl ?? ((request) => globalThis.fetch(request));
  const cacheOf = (name) => {
    if (!buckets.has(name)) buckets.set(name, fakeCache(network));
    return buckets.get(name);
  };
  const caches = {
    async open(name) {
      return cacheOf(name);
    },
    async keys() {
      return [...buckets.keys()];
    },
    async delete(name) {
      buckets.delete(name);
    },
    async match(request, options = {}) {
      const bucketsToTry = options.cacheName ? [cacheOf(options.cacheName)] : [...buckets.values()];
      for (const bucket of bucketsToTry) {
        const hit = await bucket.match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const self = {
    location: { href: ORIGIN + "/sw.js?v=7", origin: ORIGIN },
    addEventListener(type, handler) {
      handlers[type] = handler;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const sandbox = {
    self,
    caches,
    fetch: network,
    URL,
    Request,
    Response,
    Headers,
    setTimeout,
    console,
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: "sw.js" });

  /** Dispatches a fetch event and resolves with what respondWith saw. */
  async function dispatch(request) {
    let responded;
    const event = {
      request,
      respondWith(promise) {
        responded = promise;
      },
      waitUntil() {},
    };
    handlers.fetch(event);
    if (!responded) return { handled: false };
    return { handled: true, response: await responded };
  }

  return { handlers, dispatch, buckets, cacheOf };
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };

test("install precaches the shell under absolute URLs", async () => {
  // A relative URL in `new Request("/")` throws inside a worker, and the
  // per-file try/catch then hides it: the worker installs, controls the page,
  // and yet answers every offline navigation with "no cached page".
  const seen = [];
  const { handlers, cacheOf } = load({
    fetchImpl: async (request) => {
      seen.push(request.url ?? String(request));
      return new Response("ok", { status: 200 });
    },
  });
  let done;
  handlers.install({ waitUntil: (p) => { done = p; } });
  await done;

  const cached = [...cacheOf("sfc-shell-7").store.keys()];
  assert.equal(cached.length, 7);
  for (const url of cached) assert.match(url, /^https:\/\/192\.168\.1\.240:43118\//);
  assert.ok(cached.includes(ORIGIN + "/"));
  assert.ok(cached.includes(ORIGIN + "/client/app.js"));
  // The document requests app.js?v=7; caching only the bare URL would leave an
  // offline page with no script.
  assert.ok(cached.includes(ORIGIN + "/client/app.js?v=7"));
  assert.ok(cached.includes(ORIGIN + "/client/app.css?v=7"));
});

test("an install replaces the cached shell instead of stacking on it", async () => {
  // A leftover entry from an older build answers the same URL with old code,
  // which looks exactly like "the deploy did nothing".
  const { handlers, cacheOf } = load({ fetchImpl: async () => new Response("ok", { status: 200 }) });
  const cache = cacheOf("sfc-shell-7");
  cache.store.set(ORIGIN + "/client/app.js", new Response("stale"));
  cache.store.set(ORIGIN + "/client/app.js?v=7", new Response("stale"));
  let done;
  handlers.install({ waitUntil: (p) => { done = p; } });
  await done;
  assert.equal(cache.store.size, 7);
  assert.notEqual(await cache.store.get(ORIGIN + "/client/app.js").text(), "stale");
});

test("a successful dashboard call is cached and forwarded unchanged", async () => {
  const network = new Response(JSON.stringify({ name: "国考库" }), { status: 200, headers: JSON_HEADERS });
  const { dispatch, cacheOf } = load({ fetchImpl: async () => network });
  const request = new Request(ORIGIN + "/api/dashboard");
  const { handled, response } = await dispatch(request);

  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-SFC-Offline"), null, "a live answer is not marked stale");
  assert.equal((await response.json()).name, "国考库");
  assert.equal(cacheOf("sfc-snapshot-7").store.size, 1);
});

test("when the network is gone the last snapshot is served, labelled stale", async () => {
  let online = true;
  const fetchImpl = async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ due: 543 }), { status: 200, headers: JSON_HEADERS });
  };
  const { dispatch } = load({ fetchImpl });
  const request = new Request(ORIGIN + "/api/dashboard");

  await dispatch(request);
  online = false;
  const { response } = await dispatch(new Request(ORIGIN + "/api/dashboard"));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-SFC-Offline"), "1", "the page must be able to say it is stale");
  assert.equal((await response.json()).due, 543);
});

test("offline with no snapshot says so instead of pretending to be empty", async () => {
  const { dispatch } = load({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  const { response } = await dispatch(new Request(ORIGIN + "/api/tasks"));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error.code, "offline");
});

test("writes are never intercepted, so a queued answer cannot look sent", async () => {
  const { dispatch } = load({ fetchImpl: async () => new Response("{}", { status: 200 }) });
  const grade = new Request(ORIGIN + "/api/grade", { method: "POST", body: "{}" });
  assert.equal((await dispatch(grade)).handled, false);
  const toggle = new Request(ORIGIN + "/api/tasks/t1/toggle", { method: "POST", body: "{}" });
  assert.equal((await dispatch(toggle)).handled, false);
});

test("another origin is left to the browser", async () => {
  const { dispatch } = load({});
  const request = new Request("https://example.com/api/dashboard");
  assert.equal((await dispatch(request)).handled, false);
});

test("a card image is kept for the trip back", async () => {
  let calls = 0;
  const { dispatch, cacheOf } = load({
    fetchImpl: async () => {
      calls += 1;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "image/png" } });
    },
  });
  const request = new Request(ORIGIN + "/api/asset?path=" + encodeURIComponent("图/a.png"));
  await dispatch(request);
  const second = await dispatch(new Request(ORIGIN + "/api/asset?path=" + encodeURIComponent("图/a.png")));
  assert.equal(calls, 1, "the second request is served from the cache");
  assert.equal(second.response.status, 200);
  assert.equal(cacheOf("sfc-assets-7").store.size, 1);
});

test("activate drops old versions but keeps the shell, assets and snapshots", async () => {
  const { handlers, buckets } = load({});
  buckets.set("sfc-shell-6", fakeCache());
  buckets.set("sfc-shell-7", fakeCache());
  buckets.set("sfc-snapshot-7", fakeCache());
  let done;
  handlers.activate({ waitUntil: (p) => { done = p; } });
  await done;
  const names = [...buckets.keys()].sort();
  assert.deepEqual(names, ["sfc-shell-7", "sfc-snapshot-7"]);
});
