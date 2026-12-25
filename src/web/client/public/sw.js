/*
 * The offline shell.
 *
 * Three rules, in order of how often they matter:
 *
 * 1. A navigation request goes to the network first, so a running Obsidian is
 *    always the freshest copy, and falls back to the cached shell when the
 *    laptop is shut. Without this the page would not even open offline.
 * 2. The page's own files (app.js, app.css, icon) are cache-first: they only
 *    change when the plugin is updated, and the query string carries the
 *    version, so a new bundle is a new URL.
 * 3. Images go to the cache first and are stored on the way through, because a
 *    figure-heavy card is exactly what is useless offline otherwise.
 *
 * 4. Four read-only API calls (dashboard, tasks, lists, stats) are kept as a
 *    last-known snapshot. They are network-first, so a running laptop always
 *    wins; the copy is only served when the network fails, and it is labelled
 *    with X-SFC-Offline so the page can say it is showing stale numbers. Writes
 *    are never cached -- a queued answer must not look like a sent one.
 */

const VERSION = new URL(self.location.href).searchParams.get("v") || "1";
const SHELL = "sfc-shell-" + VERSION;
const ASSETS = "sfc-assets-" + VERSION;
const SNAPSHOT = "sfc-snapshot-" + VERSION;

/** Read-only, harmless to show a little stale, and enough for the home screen. */
const SNAPSHOT_PATHS = ["/api/dashboard", "/api/tasks", "/api/lists", "/api/stats"];

async function offlineCopy(cached) {
  const body = await cached.blob();
  const headers = new Headers(cached.headers);
  headers.set("X-SFC-Offline", "1");
  return new Response(body, { status: cached.status, statusText: cached.statusText, headers });
}

// Absolute URLs on purpose: inside a worker `new Request("/")` throws (a relative
// URL has no base for the constructor), and a throw here left the shell cache
// empty -- the installed worker then answered every offline navigation with
// "no cached page" while looking perfectly healthy.
const SHELL_PATHS = [
  "/",
  "/client/app.js",
  "/client/app.css",
  "/client/icon.svg",
  "/manifest.webmanifest",
  // The document asks for `app.js?v=<版本>`. A fresh install that cached only the
  // unversioned URL would miss offline and leave a page with no script at all.
  "/client/app.js?v=" + VERSION,
  "/client/app.css?v=" + VERSION,
];
const SHELL_FILES = SHELL_PATHS.map((path) => new URL(path, self.location.origin).href);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      const failures = [];
      await Promise.all(
        SHELL_FILES.map(async (file) => {
          try {
            // Explicit fetch + put instead of `cache.add`: `add` rejects the whole
            // call on any non-2xx or opaque answer, and swallows why. This keeps the
            // status and stores a self-check note when something is missing.
            const response = await fetch(new Request(file, { cache: "reload" }));
            if (!response.ok) {
              failures.push(file + " -> HTTP " + response.status);
              return;
            }
            await cache.put(new Request(file), response);
          } catch (error) {
            failures.push(file + " -> " + String(error));
          }
        }),
      );
      // Prune what this build no longer ships, but only after the new copies are
      // in place. Clearing first meant an interrupted install left no shell at
      // all -- a page that would not open offline, which is the one thing this
      // file exists to prevent.
      const keep = new Set(SHELL_FILES);
      for (const stale of await cache.keys()) {
        if (!keep.has(stale.url)) await cache.delete(stale);
      }
      if (failures.length) {
        await cache.put(
          new Request(self.location.origin + "/__sfc-sw-install"),
          new Response(failures.join("\n"), { headers: { "Content-Type": "text/plain" } }),
        );
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name !== SHELL && name !== ASSETS && name !== SNAPSHOT).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cached = await caches.match("/", { cacheName: SHELL });
          return cached || new Response("离线，且没有缓存的页面。", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/api/asset")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSETS);
        const hit = await cache.match(request);
        if (hit) return hit;
        try {
          const response = await fetch(request);
          if (response.ok) await cache.put(request, response.clone());
          return response;
        } catch {
          return new Response("", { status: 504 });
        }
      })(),
    );
    return;
  }

  if (SNAPSHOT_PATHS.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(SNAPSHOT);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cached = await caches.match(request, { cacheName: SNAPSHOT });
          if (cached) return offlineCopy(cached);
          return new Response(JSON.stringify({ error: { code: "offline", message: "离线，且没有缓存的数据。" } }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/client/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      (async () => {
        const hit = await caches.match(request, { cacheName: SHELL });
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(SHELL);
          await cache.put(request, response.clone());
        }
        return response;
      })(),
    );
  }
});
