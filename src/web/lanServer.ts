/**
 * The one file that opens a socket.
 *
 * It does exactly one thing with node:http: listens on 0.0.0.0 so a phone on
 * the same Wi-Fi can reach it. It never makes an outbound request, which is
 * the property tools/check-no-network.mjs and tools/verify-bundle.cjs assert
 * for this file specifically. Everything about routing, auth, cookies and
 * bodies lives in httpServer.ts, and the rendering lives in service.ts, so
 * this file stays small enough to audit at a glance.
 *
 * The listen is lazy and desktop-only. tools/check-mobile.mjs names this file
 * in LAZY_FILES: a phone-loadable bundle may contain the require, but it must
 * never execute it, and main.ts only starts the server behind
 * Platform.isDesktop.
 */

import { createLanHandler, type LanHandler, type StaticAssets } from "./httpServer";
import {
  AUTO_START_KEY,
  DEFAULT_PORT,
  LanAuth,
  PORT_KEY,
  TOKEN_KEY,
  defaultRandomHex,
  resolveToken,
  type CodeInfo,
  type WebApi,
} from "./protocol";
import { renderLanApp } from "./webApp";

/** The two localStorage calls the server needs from Obsidian's App. */
export interface LanStorage {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}

export interface LanServerOptions {
  api: WebApi;
  storage: LanStorage;
  serverName: string;
  /** The plugin version, used to bust the client cache after an update. */
  serverVersion: string;
  /** The client bundle on disk; absent means the page says it is missing. */
  staticAssets?: StaticAssets;
  /** Injected by tests; production uses WebCrypto. */
  randomHex?: (bytes: number) => string;
  /**
   * A token the caller already loaded from durable storage.
   *
   * It wins over localStorage, which Obsidian does not flush before a forced
   * quit: a hard kill used to leave no token behind, so the next start minted a
   * fresh one and signed every paired phone out. The caller's file survives
   * that, and the format rule is the same one localStorage must satisfy.
   */
  token?: string;
  /** Called with the live token at start and after a reset, so the caller can persist it. */
  saveToken?: (token: string) => void;
  /**
   * PEM material for the HTTPS listener.
   *
   * Optional on purpose: an older caller, or a test, still gets a working HTTP
   * server. Without it there is no secure origin, which only costs the phone
   * the ability to keep the page after the laptop closes -- the LAN page itself
   * works exactly as before.
   */
  tls?: { cert: string; key: string; caPem: string };
}

/** The HTTPS port is the HTTP one plus one, by convention the person can type. */
export const DEFAULT_HTTPS_PORT = DEFAULT_PORT + 1;

interface NodeServer {
  listen(port: number, host: string, callback: () => void): void;
  on(event: string, callback: (error: Error & { code?: string }) => void): void;
  close(callback?: () => void): void;
  address(): { port: number } | string | null;
}

interface NodeHttp {
  createServer(handler: (request: unknown, response: unknown) => void): NodeServer;
}

interface NodeHttps {
  createServer(options: { key: string; cert: string; ca?: string }, handler: (request: unknown, response: unknown) => void): NodeServer;
}

interface NodeOs {
  networkInterfaces(): Record<string, Array<{ family: string | number; address: string; internal: boolean }> | undefined>;
  hostname(): string;
}

function loadHttp(): NodeHttp {
  if (typeof require !== "function") {
    throw new Error("当前平台没有 Node http；局域网复习只能在桌面端启动。");
  }
  return require("node:http") as NodeHttp;
}

function loadHttps(): NodeHttps {
  if (typeof require !== "function") {
    throw new Error("当前平台没有 Node https。");
  }
  return require("node:https") as NodeHttps;
}

function loadOs(): NodeOs | null {
  if (typeof require !== "function") return null;
  try {
    return require("node:os") as NodeOs;
  } catch {
    return null;
  }
}

/**
 * Every name a phone might dial to reach this machine.
 *
 * All of them go into the certificate's SAN: a laptop whose DHCP lease moves
 * from .240 to .241 would otherwise start failing TLS with an error the person
 * cannot act on. Addresses that appear later are handled by the renewal check,
 * which reissues when the current certificate does not cover them.
 */
export function lanHosts(): string[] {
  const os = loadOs();
  const hosts = new Set<string>(["localhost", "127.0.0.1"]);
  if (os) {
    try {
      // Only an ASCII hostname can go into a dNSName SAN; a machine named with
      // non-ASCII characters would produce a field no browser can match, so it
      // is skipped and the IP addresses carry the connection instead.
      const name = os.hostname();
      if (name && /^[a-zA-Z0-9._-]+$/.test(name)) hosts.add(name);
    } catch {
      // A hostname lookup is a nicety; the IPs are what the phone uses.
    }
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        const family = String(entry.family);
        if (entry.internal) continue;
        if (family !== "IPv4" && family !== "4") continue;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.address)) hosts.add(entry.address);
      }
    }
  }
  return [...hosts];
}

export function readSavedPort(storage: LanStorage): number {
  const value = storage.loadLocalStorage(PORT_KEY);
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535
    ? value
    : DEFAULT_PORT;
}

export function readAutoStart(storage: LanStorage): boolean {
  const value = storage.loadLocalStorage(AUTO_START_KEY);
  return typeof value === "boolean" ? value : true;
}

export function writeAutoStart(storage: LanStorage, enabled: boolean): void {
  storage.saveLocalStorage(AUTO_START_KEY, enabled);
}

export interface LanStatus {
  running: boolean;
  port: number;
  code: CodeInfo;
  expiresAt: number;
  locked: boolean;
  lockedUntil: number;
  addresses: string[];
  /** Null when the HTTPS listener could not start; the HTTP one still works. */
  httpsPort: number | null;
  httpsAddresses: string[];
  /** Where the phone fetches the CA it has to trust. Empty when there is none. */
  caUrl: string;
}

/**
 * Owns the Node server, the port and the pairing session.
 *
 * Port fallback is intentionally small: if the preferred port is taken the
 * server tries the next twenty, then gives up with a readable error. A silent
 * random port would make the address impossible to type on a phone.
 */
export class LanWebServer {
  private server: NodeServer | null = null;
  private httpsServer: NodeServer | null = null;
  private httpsPortValue: number | null = null;
  private portValue: number;
  private readonly auth: LanAuth;
  private readonly handler: LanHandler;

  constructor(private readonly options: LanServerOptions) {
    const randomHex = options.randomHex ?? defaultRandomHex;
    this.portValue = readSavedPort(options.storage);
    const initialToken = resolveToken(options.storage, randomHex, options.token);
    this.auth = new LanAuth({
      token: initialToken,
      saveToken: (token) => {
        options.storage.saveLocalStorage(TOKEN_KEY, token);
        options.saveToken?.(token);
      },
      randomHex,
    });
    // Persist the starting token too: a vault that has never paired a device
    // still gets its file written, so the next hard kill has nothing to lose.
    options.saveToken?.(initialToken);
    this.handler = createLanHandler({
      api: options.api,
      auth: this.auth,
      appHtml: renderLanApp,
      serverName: options.serverName,
      serverVersion: options.serverVersion,
      staticAssets: options.staticAssets,
      caPem: options.tls?.caPem,
      randomHex,
    });
  }

  get running(): boolean {
    return this.server !== null;
  }

  get port(): number {
    return this.portValue;
  }

  get token(): string {
    return this.auth.token;
  }

  ensureCode(): CodeInfo {
    return this.auth.ensureCode();
  }

  reset(): CodeInfo {
    return this.auth.reset();
  }

  private ipv4s(): string[] {
    const os = loadOs();
    if (!os) return [];
    const out: string[] = [];
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        const family = String(entry.family);
        if (entry.internal) continue;
        if (family !== "IPv4" && family !== "4") continue;
        if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.address)) continue;
        out.push(entry.address);
      }
    }
    return out;
  }

  addresses(): string[] {
    return this.ipv4s().map((address) => "http://" + address + ":" + this.portValue);
  }

  /**
   * The same addresses over TLS.
   *
   * These are the ones that make the phone keep the shell: a service worker
   * needs a secure origin, and a private CA the person installed is what buys
   * that on a LAN.
   */
  httpsAddresses(): string[] {
    if (this.httpsPortValue === null) return [];
    return this.ipv4s().map((address) => "https://" + address + ":" + this.httpsPortValue);
  }

  caUrl(): string {
    if (!this.options.tls) return "";
    const host = this.ipv4s()[0];
    return host ? "http://" + host + ":" + this.portValue + "/ca.pem" : "";
  }

  status(): LanStatus {
    const code = this.auth.ensureCode();
    return {
      running: this.running,
      port: this.portValue,
      code,
      expiresAt: code.expiresAt,
      locked: this.auth.locked,
      lockedUntil: this.auth.lockedUntilMs,
      addresses: this.addresses(),
      httpsPort: this.httpsPortValue,
      httpsAddresses: this.httpsAddresses(),
      caUrl: this.caUrl(),
    };
  }

  async start(): Promise<number> {
    if (this.server) return this.portValue;
    const http = loadHttp();
    const wanted = this.portValue;
    let attempt = 0;
    return new Promise<number>((resolve, reject) => {
      const listen = (): void => {
        const port = wanted + attempt;
        if (port > 65535) {
          reject(new Error("端口 " + wanted + " 附近都被占用，请先关闭占用端口的程序。"));
          return;
        }
        const server = http.createServer((request, response) => {
          try {
            (request as unknown as { secure?: boolean }).secure = false;
          } catch {
            // A frozen request is not a reason to refuse the page; HTTPS-only
            // routes simply stay closed because the flag reads as absent.
          }
          void this.handler(request as never, response as never).catch(() => {
            try {
              (response as { writeHead: (status: number, headers: Record<string, string>) => void }).writeHead(500, {
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "no-store",
              });
              (response as { end: (body?: string) => void }).end("internal error");
            } catch {
              // The response is already gone; nothing useful can be written.
            }
          });
        });
        server.on("error", (error) => {
          if (error.code === "EADDRINUSE" && attempt < 20) {
            attempt += 1;
            listen();
            return;
          }
          reject(new Error("无法在端口 " + port + " 启动局域网复习服务：" + error.message));
        });
        server.listen(port, "0.0.0.0", () => {
          this.server = server;
          this.portValue = port;
          this.options.storage.saveLocalStorage(PORT_KEY, port);
          // HTTPS is a bonus for the service worker; a failure here must not
          // take the working HTTP server down with it.
          void this.startHttps().then(() => resolve(port), () => resolve(port));
        });
      };
      listen();
    });
  }

  private startHttps(): Promise<number | null> {
    const tls = this.options.tls;
    if (!tls) return Promise.resolve(null);
    const https = loadHttps();
    const wanted = DEFAULT_HTTPS_PORT;
    let attempt = 0;
    return new Promise<number | null>((resolve) => {
      const listen = (): void => {
        const port = wanted + attempt;
        if (port > 65535) {
          resolve(null);
          return;
        }
        const server = https.createServer({ key: tls.key, cert: tls.cert, ca: tls.caPem }, (request, response) => {
          try {
            (request as unknown as { secure?: boolean }).secure = true;
          } catch {
            // Same as HTTP: no flag means no key replacement.
          }
          void this.handler(request as never, response as never).catch(() => {
            try {
              (response as { writeHead: (status: number, headers: Record<string, string>) => void }).writeHead(500, {
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "no-store",
              });
              (response as { end: (body?: string) => void }).end("internal error");
            } catch {
              // Already answered by the handler.
            }
          });
        });
        server.on("error", (error) => {
          if (error.code === "EADDRINUSE" && attempt < 20) {
            attempt += 1;
            listen();
            return;
          }
          void this.options.api
            .appendLogs([{ level: "warn", source: "server", message: "HTTPS 端口 " + port + " 启动失败：" + error.message }])
            .catch(() => undefined);
          resolve(null);
        });
        server.listen(port, "0.0.0.0", () => {
          this.httpsServer = server;
          this.httpsPortValue = port;
          resolve(port);
        });
      };
      listen();
    });
  }

  stop(): Promise<void> {
    const https = this.httpsServer;
    this.httpsServer = null;
    this.httpsPortValue = null;
    if (https) https.close();
    const server = this.server;
    if (!server) return Promise.resolve();
    this.server = null;
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      server.close(done);
      window.setTimeout(done, 1500);
    });
  }
}
