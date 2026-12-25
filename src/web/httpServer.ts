/**
 * The HTTP carrier, with no socket in sight.
 *
 * This file owns routing, authentication, cookies, JSON, body limits and the
 * response headers. It talks to structural request/response types rather than
 * node:http, so node --test can drive it with a fake request and a fake
 * response without opening a port, and so the only file that knows about
 * node:http is lanServer.ts.
 *
 * Two kinds of route live here now:
 *
 * * **the shell and its files** -- public, because a browser asks for them
 *   before it has a cookie, and none of them reads the vault;
 * * **the API** -- behind the pairing cookie, exactly as before.
 */

import {
  asAnswerResponse,
  asCardId,
  asListOrder,
  asListScope,
  asDuration,
  asEventId,
  asRating,
  asTaskId,
  assetCsp,
  workerCsp,
  bodyTooLarge,
  isAllowedHost,
  matchRoute,
  originAllowed,
  isWebError,
  securityHeaders,
  sessionCookie,
  WebError,
  type AppHtmlFactory,
  type LanAuth,
  type WebAiMessage,
  type WebApi,
  type WebCardQuery,
  type WebLogInput,
  type WebTaskInput,
} from "./protocol";
import { DEFAULT_PACK_CARDS, asPackLimit, asPackScope } from "./pack";
import { buildOfflineHtml } from "./offline";
import { asLogQuery } from "./log";
import {
  MAX_SYNC_EVENTS,
  parseReviewEvents,
  parseTaskEvents,
  type SyncReviewEvent,
  type SyncTaskEvent,
} from "./sync";

export type HeaderBag = Record<string, string | string[] | undefined>;

/** The parts of IncomingMessage this layer uses. */
export interface LanRequest extends AsyncIterable<Uint8Array> {
  method?: string;
  url?: string;
  headers: HeaderBag;
  /** Set by the HTTPS listener; the plain HTTP one leaves it false. */
  secure?: boolean;
}

/** The parts of ServerResponse this layer uses. */
export interface LanResponse {
  writeHead(status: number, headers?: Record<string, string | number>): void;
  end(body?: string | Uint8Array): void;
}

/** A file the phone page loads: read by the plugin, served verbatim. */
export interface StaticAsset {
  body: string | Uint8Array;
  contentType: string;
}

export interface StaticAssets {
  /** Read one of app.js, app.css, sw.js, manifest.webmanifest; null when absent. */
  read(name: string): Promise<StaticAsset | null>;
}

export interface LanHandlerOptions {
  api: WebApi;
  auth: LanAuth;
  appHtml: AppHtmlFactory;
  serverName: string;
  serverVersion: string;
  /** Client files on disk. Missing files degrade to a page that says so. */
  staticAssets?: StaticAssets;
  /**
   * The CA the phone has to install before HTTPS is trusted.
   *
   * Served over plain HTTP on purpose: this is the bootstrap, and a phone that
   * already trusted the certificate would not need the file at all.
   */
  caPem?: string;
  /** Injected by tests; production uses WebCrypto. */
  randomHex?: (bytes: number) => string;
}

export type LanHandler = (req: LanRequest, res: LanResponse) => Promise<void>;

const JSON_TYPE = "application/json; charset=utf-8";
const HTML_TYPE = "text/html; charset=utf-8";
const JS_TYPE = "text/javascript; charset=utf-8";
const CSS_TYPE = "text/css; charset=utf-8";

function headerValue(headers: HeaderBag, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

function sendJson(res: LanResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": JSON_TYPE,
    "Content-Length": String(byteLength(body)),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendError(res: LanResponse, error: WebError): void {
  sendJson(res, error.status, { error: { code: error.code, message: error.message } });
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function sendAsset(res: LanResponse, asset: StaticAsset, cacheControl: string, csp = assetCsp()): void {
  res.writeHead(200, {
    "Content-Type": asset.contentType,
    "Content-Length": String(typeof asset.body === "string" ? byteLength(asset.body) : asset.body.length),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": cacheControl,
    "Content-Security-Policy": csp,
    "Referrer-Policy": "no-referrer",
  });
  res.end(asset.body);
}

async function readJson(req: LanRequest): Promise<Record<string, unknown>> {
  const length = Number(headerValue(req.headers, "content-length") ?? "0");
  if (bodyTooLarge(length)) {
    throw new WebError(413, "too_large", "请求体过大。");
  }
  const type = (headerValue(req.headers, "content-type") ?? "").toLowerCase();
  if (!type.includes("application/json")) {
    throw new WebError(415, "unsupported_media", "请求必须是 JSON。");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1_000_000) throw new WebError(413, "too_large", "请求体过大。");
    chunks.push(chunk);
  }
  if (total === 0) return {};
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new WebError(400, "bad_json", "请求 JSON 格式不对。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new WebError(400, "bad_json", "请求 JSON 必须是一个对象。");
  }
  return value as Record<string, unknown>;
}

function requireString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value) throw new WebError(400, "bad_request", "缺少 " + key + "。");
  return value;
}

/** A list of ids from a JSON body: strings only, and bounded like the rest. */
function asIdList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new WebError(400, "bad_ids", "缺少" + label + "顺序。");
  if (value.length > 5000) throw new WebError(413, "too_many_ids", "一次最多调整 5000 项的顺序。");
  const ids = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= 80);
  if (ids.length !== value.length) throw new WebError(400, "bad_ids", label + "顺序里有不合法的编号。");
  return ids;
}

/**
 * A list order or scope from the request body.
 *
 * Absent is fine (leave it alone), but a value that is present and not one of
 * the accepted words is a client bug: refusing it tells the phone its edit did
 * not take effect, where ignoring it would look like the change stuck.
 */
function asListOrderArg(value: unknown): "manual" | "due" | "random" | undefined {
  if (value === undefined || value === null) return undefined;
  const order = asListOrder(value);
  if (!order) throw new WebError(400, "bad_order", "卡列表顺序只能是 manual / due / random。");
  return order;
}

function asListScopeArg(value: unknown): "due" | "all" | undefined {
  if (value === undefined || value === null) return undefined;
  const scope = asListScope(value);
  if (!scope) throw new WebError(400, "bad_scope", "卡列表范围只能是 due / all。");
  return scope;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function contentTypeForAsset(contentType: string): string {
  return contentType || "application/octet-stream";
}

/** How many days/weeks a stats request may ask for. */
function clampInt(value: string | null, min: number, max: number, fallback: number): number {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/** Record a failed request without letting the recorder fail the request. */
async function logFailure(options: LanHandlerOptions, where: string, message: string): Promise<void> {
  try {
    await options.api.appendLogs([{ level: "error", source: "server", message: where + " → " + message }]);
  } catch {
    // The ring log is a debugging aid; losing a line must not mask the 500.
  }
}

/**
 * Build the request handler.
 *
 * The order is intentional: host and origin are checked before any routing, and
 * authentication is checked before any handler can touch the vault. The shell
 * and its files are the deliberate exception, because a browser has to be able
 * to load a pairing page before it has a cookie.
 */
export function createLanHandler(options: LanHandlerOptions): LanHandler {
  return async function handler(req, res) {
    // Set once the route is known, so the catch branch below can say which
    // request failed. A phone error with no route is nearly unactionable.
    let where = (req.method ?? "GET").toUpperCase() + " " + (req.url ?? "/");
    try {
      const host = headerValue(req.headers, "host");
      if (!isAllowedHost(host)) {
        throw new WebError(403, "bad_host", "只能通过局域网地址访问。");
      }
      const origin = headerValue(req.headers, "origin");
      if (!originAllowed(origin, host)) {
        throw new WebError(403, "bad_origin", "跨站请求已拒绝。");
      }
      const site = headerValue(req.headers, "sec-fetch-site");
      if (site && site !== "same-origin" && site !== "none") {
        throw new WebError(403, "bad_site", "跨站请求已拒绝。");
      }

      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://" + (host ?? "localhost"));
      const route = matchRoute(method, url.pathname);
      if (!route) throw new WebError(404, "not_found", "没有这个接口。");
      where = method + " " + url.pathname;

      const readStatic = async (name: string): Promise<StaticAsset | null> => {
        if (!options.staticAssets) return null;
        return options.staticAssets.read(name);
      };

      if (route.name === "index") {
        const html = options.appHtml({ serverName: options.serverName, version: options.serverVersion });
        // `no-cache`, not `no-store`: the service worker has to be able to keep a
        // copy of this exact document, or a shut laptop means a page that cannot
        // open at all. Revalidation still wins whenever the server answers.
        res.writeHead(200, {
          "Content-Type": HTML_TYPE,
          "Content-Length": String(byteLength(html)),
          ...securityHeaders("no-cache"),
        });
        res.end(html);
        return;
      }

      if (route.name === "client-js" || route.name === "client-css") {
        const name = route.name === "client-js" ? "app.js" : "app.css";
        const asset = await readStatic(name);
        if (!asset) {
          // A missing file is not a 404: the browser would show a blank page
          // with a console error and the person would have no idea why. This
          // body says what happened and what to do about it.
          const message = "客户端文件缺失（" + name + "）。请把插件目录下的 client/ 一起复制，或重新安装插件后重启 Obsidian。";
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end(message);
          return;
        }
        // Revalidate rather than cache: the offline copy is the service worker's
        // job, and a day-long browser cache means a plugin update can keep
        // serving yesterday's page with no way for the person to tell.
        sendAsset(res, { body: asset.body, contentType: route.name === "client-js" ? JS_TYPE : CSS_TYPE }, "no-cache");
        return;
      }

      if (route.name === "client-icon") {
        const asset = await readStatic("icon.svg");
        if (!asset) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("icon missing");
          return;
        }
        sendAsset(res, { body: asset.body, contentType: "image/svg+xml" }, "public, max-age=86400");
        return;
      }

      if (route.name === "sw") {
        const asset = await readStatic("sw.js");
        if (!asset) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("service worker missing");
          return;
        }
        // The worker's own fetches are governed by this policy, so it needs
        // connect-src 'self'; assetCsp would block the offline cache entirely.
        sendAsset(res, { body: asset.body, contentType: JS_TYPE }, "no-cache", workerCsp());
        return;
      }

      if (route.name === "manifest") {
        const asset = await readStatic("manifest.webmanifest");
        if (!asset) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("manifest missing");
          return;
        }
        sendAsset(res, { body: asset.body, contentType: "application/manifest+json; charset=utf-8" }, "public, max-age=3600");
        return;
      }

      if (route.name === "ca") {
        const pem = options.caPem;
        if (!pem) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
          res.end("TLS is not enabled on this server.");
          return;
        }
        const body = pem;
        res.writeHead(200, {
          "Content-Type": "application/x-pem-file",
          "Content-Length": String(byteLength(body)),
          "Content-Disposition": 'inline; filename="sfc-flashcards-ca.crt"',
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(body);
        return;
      }

      if (route.name === "probe") {
        // Public by design: it reports what the browser can do, and nothing
        // about the vault. It is the "why doesn't this phone work" screen.
        const asset = await readStatic("app.js");
        sendJson(res, 200, {
          ok: true,
          serverTime: Date.now(),
          version: options.serverVersion,
          hasClientAssets: Boolean(asset),
          userAgent: headerValue(req.headers, "user-agent") ?? "",
        });
        return;
      }

      if (route.name === "pair") {
        const body = await readJson(req);
        const result = options.auth.pair(requireString(body, "code"));
        if (!result.ok) throw new WebError(result.status, result.code, result.message);
        const payload = JSON.stringify({ ok: true });
        res.writeHead(200, {
          "Content-Type": JSON_TYPE,
          "Content-Length": String(byteLength(payload)),
          "Set-Cookie": sessionCookie(result.token),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(payload);
        return;
      }

      if (!options.auth.verify(headerValue(req.headers, "cookie"))) {
        throw new WebError(401, "unauthorized", "请先配对。");
      }

      const deck = (url.searchParams.get("deck") ?? "").trim();

      if (route.name === "state") {
        sendJson(res, 200, await options.api.getState(deck));
        return;
      }
      if (route.name === "queue") {
        // A saved card list can be reviewed on its own; the id travels as a
        // query parameter because a list is a filter, not a route segment.
        const listId = (url.searchParams.get("list") ?? "").slice(0, 80);
        sendJson(res, 200, await options.api.getQueue(deck, listId));
        return;
      }
      if (route.name === "card") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_card", "卡片编号不对。");
        sendJson(res, 200, await options.api.getCard(id));
        return;
      }
      if (route.name === "reveal") {
        const body = await readJson(req);
        const id = asCardId(body.cardId);
        if (!id) throw new WebError(400, "bad_card", "卡片编号不对。");
        sendJson(res, 200, await options.api.reveal(id));
        return;
      }
      if (route.name === "grade") {
        const body = await readJson(req);
        const id = asCardId(body.cardId);
        if (!id) throw new WebError(400, "bad_card", "卡片编号不对。");
        const response = asAnswerResponse(body.response);
        if (!response) throw new WebError(400, "bad_response", "答案格式不对。");
        sendJson(res, 200, await options.api.grade(id, response));
        return;
      }
      if (route.name === "answer") {
        const body = await readJson(req);
        const id = asCardId(body.cardId);
        const rating = asRating(body.rating);
        const durationMs = asDuration(body.durationMs);
        const eventId = asEventId(body.eventId);
        if (!id) throw new WebError(400, "bad_card", "卡片编号不对。");
        if (!rating) throw new WebError(400, "bad_rating", "评分必须是 1 到 4。");
        if (durationMs === null) throw new WebError(400, "bad_duration", "答题用时不对。");
        if (!eventId) throw new WebError(400, "bad_event", "缺少事件编号。");
        const judgedBy = body.judgedBy === "self" ? "self" : "auto";
        const response = typeof body.response === "string" ? body.response.slice(0, 10_000) : undefined;
        const override = asBoolean(body.override) ?? false;
        const listId = typeof body.listId === "string" ? body.listId.slice(0, 80) : "";
        sendJson(res, 200, await options.api.answer({
          cardId: id,
          rating,
          durationMs,
          judgedBy,
          override,
          response,
          listId: listId || undefined,
          eventId,
        }));
        return;
      }
      if (route.name === "tasks") {
        sendJson(res, 200, await options.api.getTasks());
        return;
      }
      if (route.name === "toggle") {
        const body = await readJson(req);
        const id = asTaskId(route.id);
        const targetDone = asBoolean(body.targetDone);
        const eventId = asEventId(body.eventId);
        if (!id) throw new WebError(400, "bad_task", "任务编号不对。");
        if (targetDone === null) throw new WebError(400, "bad_request", "缺少 targetDone。");
        if (!eventId) throw new WebError(400, "bad_event", "缺少事件编号。");
        sendJson(res, 200, await options.api.toggleTask(id, targetDone, eventId));
        return;
      }
      if (route.name === "asset") {
        const requested = url.searchParams.get("path") ?? "";
        const asset = await options.api.getAsset(requested);
        if (!asset) throw new WebError(404, "no_asset", "找不到这个文件。");
        res.writeHead(200, {
          "Content-Type": contentTypeForAsset(asset.contentType),
          "Content-Length": String(asset.bytes.length),
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          // An SVG opened as a document would otherwise run script on this
          // origin, with the pairing cookie attached. As an image it still
          // renders; as a document the sandbox removes scripting.
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "Referrer-Policy": "no-referrer",
        });
        res.end(asset.bytes);
        return;
      }

      if (route.name === "dashboard") {
        sendJson(res, 200, await options.api.getDashboard(deck));
        return;
      }
      if (route.name === "stats") {
        const days = clampInt(url.searchParams.get("days"), 7, 30, 14);
        const weeks = clampInt(url.searchParams.get("weeks"), 4, 26, 12);
        sendJson(res, 200, await options.api.getStats(days, weeks));
        return;
      }
      if (route.name === "wrong") {
        const limit = clampInt(url.searchParams.get("limit"), 1, 200, 50);
        sendJson(res, 200, await options.api.getWrong(limit));
        return;
      }
      if (route.name === "pack") {
        const raw = url.searchParams.get("limit");
        const limit = raw === null ? DEFAULT_PACK_CARDS : asPackLimit(Number(raw));
        const listId = (url.searchParams.get("id") ?? "").trim().slice(0, 80);
        const cardId = asCardId(url.searchParams.get("card") ?? "");
        sendJson(res, 200, await options.api.getPack({
          scope: asPackScope(url.searchParams.get("scope")),
          deck,
          limit,
          listId: listId || undefined,
          cardId: cardId || undefined,
          q: (url.searchParams.get("q") ?? "").slice(0, 120),
          state: (url.searchParams.get("state") ?? "").slice(0, 20),
          kind: (url.searchParams.get("kind") ?? "").slice(0, 20),
          tag: (url.searchParams.get("tag") ?? "").slice(0, 40),
          sort: (url.searchParams.get("sort") ?? "due").slice(0, 20),
        }));
        return;
      }
      if (route.name === "offline-page") {
        // One finished document, served as a download: the point is that it is
        // saved to the phone and opened later, when nothing is listening here.
        const raw = url.searchParams.get("limit");
        const limit = raw === null ? DEFAULT_PACK_CARDS : asPackLimit(Number(raw));
        const listId = (url.searchParams.get("id") ?? "").trim().slice(0, 80);
        const cardId = asCardId(url.searchParams.get("card") ?? "");
        const snapshot = await options.api.getOfflineSnapshot({
          scope: asPackScope(url.searchParams.get("scope")),
          deck,
          limit,
          listId: listId || undefined,
          cardId: cardId || undefined,
          q: (url.searchParams.get("q") ?? "").slice(0, 120),
          state: (url.searchParams.get("state") ?? "").slice(0, 20),
          kind: (url.searchParams.get("kind") ?? "").slice(0, 20),
          tag: (url.searchParams.get("tag") ?? "").slice(0, 40),
          sort: (url.searchParams.get("sort") ?? "due").slice(0, 20),
        });
        const css = await readStatic("app.css");
        const js = await readStatic("app.js");
        if (!css || !js) {
          throw new WebError(503, "no_client", "客户端文件缺失，无法生成离线页。请重新安装插件后重启 Obsidian。");
        }
        const html = buildOfflineHtml({
          title: options.serverName + " · 离线复习",
          css: typeof css.body === "string" ? css.body : new TextDecoder().decode(css.body),
          js: typeof js.body === "string" ? js.body : new TextDecoder().decode(js.body),
          payload: snapshot,
        });
        res.writeHead(200, {
          "Content-Type": HTML_TYPE,
          "Content-Length": String(byteLength(html)),
          "Content-Disposition": "attachment; filename=\"sfc-offline.html\"",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(html);
        return;
      }
      if (route.name === "sync-reviews") {
        const body = await readJson(req);
        if (!Array.isArray(body.events)) throw new WebError(400, "bad_events", "缺少 events 数组。");
        if (body.events.length > MAX_SYNC_EVENTS) {
          throw new WebError(413, "too_many_events", "一次最多同步 " + MAX_SYNC_EVENTS + " 条。");
        }
        const now = Date.now();
        const parsed = parseReviewEvents(body.events, now);
        const events: SyncReviewEvent[] = parsed.events;
        const result = await options.api.syncReviews(events);
        sendJson(res, 200, {
          applied: result.applied,
          skipped: [...parsed.invalid, ...result.skipped],
          serverTime: result.serverTime,
        });
        return;
      }
      if (route.name === "sync-tasks") {
        const body = await readJson(req);
        if (!Array.isArray(body.events)) throw new WebError(400, "bad_events", "缺少 events 数组。");
        if (body.events.length > MAX_SYNC_EVENTS) {
          throw new WebError(413, "too_many_events", "一次最多同步 " + MAX_SYNC_EVENTS + " 条。");
        }
        const now = Date.now();
        const parsed = parseTaskEvents(body.events, now);
        const events: SyncTaskEvent[] = parsed.events;
        const result = await options.api.syncTasks(events);
        sendJson(res, 200, {
          applied: result.applied,
          skipped: [...parsed.invalid, ...result.skipped],
          serverTime: result.serverTime,
        });
        return;
      }
      if (route.name === "cards") {
        const query: WebCardQuery = {
          q: (url.searchParams.get("q") ?? "").slice(0, 120),
          deck,
          state: (url.searchParams.get("state") ?? "").slice(0, 20),
          kind: (url.searchParams.get("kind") ?? "").slice(0, 20),
          tag: (url.searchParams.get("tag") ?? "").slice(0, 40),
          sort: (url.searchParams.get("sort") ?? "due").slice(0, 20),
          list: (url.searchParams.get("list") ?? "").slice(0, 80),
          offset: clampInt(url.searchParams.get("offset"), 0, 100_000, 0),
          limit: clampInt(url.searchParams.get("limit"), 1, 200, 50),
        };
        sendJson(res, 200, await options.api.getCards(query));
        return;
      }
      if (route.name === "lists") {
        sendJson(res, 200, await options.api.getLists());
        return;
      }
      if (route.name === "list") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        sendJson(res, 200, await options.api.getList(id));
        return;
      }
      if (route.name === "list-move") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        const body = await readJson(req);
        const cardId = requireString(body, "cardId");
        // A drop position arrives as JSON, not a query string, so it is already a
        // number; anything else is a client bug and moves the card to the front.
        const to = typeof body.to === "number" && Number.isFinite(body.to)
          ? Math.max(0, Math.min(100_000, Math.trunc(body.to)))
          : 0;
        sendJson(res, 200, await options.api.moveListCard(id, cardId, to));
        return;
      }
      if (route.name === "list-order") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        const body = await readJson(req);
        sendJson(res, 200, await options.api.reorderList(id, asIdList(body.ids, "卡")));
        return;
      }
      if (route.name === "lists-order") {
        const body = await readJson(req);
        sendJson(res, 200, await options.api.reorderLists(asIdList(body.ids, "卡列表")));
        return;
      }
      if (route.name === "list-create") {
        const body = await readJson(req);
        sendJson(res, 200, await options.api.createList({
          // A name is a label, not a document: the cap keeps one request from
          // writing a kilobyte into every list summary.
          name: requireString(body, "name").trim().slice(0, 120),
          order: asListOrderArg(body.order),
          scope: asListScopeArg(body.scope),
          practice: asBoolean(body.practice) ?? undefined,
        }));
        return;
      }
      if (route.name === "list-update") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        const body = await readJson(req);
        sendJson(res, 200, await options.api.updateList(id, {
          name: typeof body.name === "string" ? body.name.trim().slice(0, 120) : undefined,
          order: asListOrderArg(body.order),
          scope: asListScopeArg(body.scope),
          practice: asBoolean(body.practice) ?? undefined,
          pinned: asBoolean(body.pinned) ?? undefined,
        }));
        return;
      }
      if (route.name === "list-delete") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        sendJson(res, 200, await options.api.deleteList(id));
        return;
      }
      if (route.name === "list-copy") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        sendJson(res, 200, await options.api.duplicateList(id));
        return;
      }
      if (route.name === "list-prune") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        sendJson(res, 200, await options.api.pruneList(id));
        return;
      }
      if (route.name === "list-add" || route.name === "list-remove") {
        const id = asCardId(route.id);
        if (!id) throw new WebError(400, "bad_list", "卡列表编号不对。");
        const body = await readJson(req);
        const ids = asIdList(body.ids, "卡");
        // An empty edit is almost always a lost selection in the phone UI; say
        // so instead of answering 200 to a request that changes nothing.
        if (!ids.length) throw new WebError(400, "bad_cards", "没有选中任何卡。");
        sendJson(
          res,
          200,
          route.name === "list-add"
            ? await options.api.addListCards(id, ids)
            : await options.api.removeListCards(id, ids),
        );
        return;
      }
      if (route.name === "recent") {
        const limit = clampInt(url.searchParams.get("limit"), 1, 50, 10);
        sendJson(res, 200, await options.api.getRecent(limit));
        return;
      }
      if (route.name === "recap") {
        const day = (url.searchParams.get("day") ?? "").trim().slice(0, 10);
        sendJson(res, 200, await options.api.getRecap(day));
        return;
      }
      if (route.name === "logs") {
        sendJson(res, 200, await options.api.getLogs(asLogQuery({
          since: url.searchParams.get("since"),
          level: url.searchParams.get("level"),
          source: url.searchParams.get("source"),
          limit: url.searchParams.get("limit"),
        })));
        return;
      }
      if (route.name === "logs-export") {
        // A plain-text download: the person attaches it to a bug report, so it
        // must not also require knowing how to read JSON.
        const text = await options.api.exportLogs();
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": String(byteLength(text)),
          "Content-Disposition": "attachment; filename=\"sfc-lan-logs.txt\"",
          "Cache-Control": "no-store",
        });
        res.end(text);
        return;
      }
      if (route.name === "client-log") {
        const body = await readJson(req);
        if (!Array.isArray(body.entries)) throw new WebError(400, "bad_entries", "缺少 entries 数组。");
        const entries: WebLogInput[] = body.entries.slice(0, 50).map((raw) => {
          const record = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          return {
            level: typeof record.level === "string" ? record.level : "info",
            source: typeof record.source === "string" ? record.source : "client",
            message: typeof record.message === "string" ? record.message : "",
            meta: typeof record.meta === "string" ? record.meta : undefined,
          };
        });
        sendJson(res, 200, await options.api.appendLogs(entries));
        return;
      }
      if (route.name === "ai-status") {
        sendJson(res, 200, await options.api.getAiStatus(req.secure === true));
        return;
      }
      if (route.name === "ai-probe") {
        sendJson(res, 200, await options.api.aiProbe(req.secure === true));
        return;
      }
      if (route.name === "ai-chat") {
        const body = await readJson(req);
        const messages: WebAiMessage[] | undefined = Array.isArray(body.messages)
          ? body.messages.slice(-12).flatMap((raw) => {
              const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
              const role = item.role === "assistant" ? "assistant" : item.role === "user" ? "user" : null;
              if (!role || typeof item.text !== "string") return [];
              const text = item.text.trim();
              if (!text) return [];
              return [{ role, text: text.slice(0, 4000) }];
            })
          : undefined;
        if (typeof body.action !== "string" && (!messages || messages.length === 0)) {
          throw new WebError(400, "ai_empty", "先写一句要问的话。");
        }
        sendJson(res, 200, await options.api.aiChat({
          action: typeof body.action === "string" ? body.action.slice(0, 40) : undefined,
          cardId: typeof body.cardId === "string" ? body.cardId.slice(0, 80) : undefined,
          day: typeof body.day === "string" ? body.day.slice(0, 10) : undefined,
          question: typeof body.question === "string" ? body.question.slice(0, 2000) : undefined,
          messages,
          withImage: body.withImage === true,
        }));
        return;
      }
      if (route.name === "ai-key") {
        const body = await readJson(req);
        const key = requireString(body, "key");
        sendJson(res, 200, await options.api.setAiKey({
          key: key.slice(0, 400),
          baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.slice(0, 300) : undefined,
          model: typeof body.model === "string" ? body.model.slice(0, 120) : undefined,
        }, req.secure === true));
        return;
      }
      if (route.name === "task-add") {
        const body = await readJson(req);
        const title = requireString(body, "title").trim();
        if (!title || title.length > 200) throw new WebError(400, "bad_title", "任务标题要在 1 到 200 字之间。");
        const due = typeof body.due === "string" && body.due.trim() ? body.due.trim().slice(0, 40) : undefined;
        const priority = typeof body.priority === "string" ? body.priority : undefined;
        const tags = Array.isArray(body.tags)
          ? body.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 8).map((tag) => tag.slice(0, 40))
          : undefined;
        const input: WebTaskInput = { title, due, priority, tags };
        sendJson(res, 200, await options.api.addTask(input));
        return;
      }

      throw new WebError(404, "not_found", "没有这个接口。");
    } catch (error) {
      if (isWebError(error)) {
        if (error.status >= 500) await logFailure(options, where, error.message);
        sendError(res, error);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      await logFailure(options, where, message);
      sendError(res, new WebError(500, "internal", message));
    }
  };
}