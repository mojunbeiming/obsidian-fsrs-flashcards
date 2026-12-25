/**
 * A minimal ACP client over stdio.
 *
 * DSH's ACP profile is JSON-RPC on stdin/stdout. This module owns framing,
 * request ids and process lifetime; it deliberately does not know what a
 * flashcard is. A notification is never answered (only requests are), because
 * sending a response without an id produced an "Invalid message" from the
 * server while this was being tested.
 */

import { killTree, spawnDsh, type DshProcess } from "./dshNode";
import type { AcpPermissionAnswer, AcpPermissionRequest } from "./acpEvents";

export interface AcpClientOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: Record<string, string>;
  onUpdate(update: unknown, sessionId: string): void;
  onPermission(request: AcpPermissionRequest): Promise<AcpPermissionAnswer>;
  onStderr(text: string): void;
  onExit(code: number | null, signal: string | null): void;
  onError(message: string): void;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  type?: string;
  currentValue?: string;
  options?: unknown;
  [key: string]: unknown;
}

export interface AcpSession {
  sessionId: string;
  configOptions?: AcpConfigOption[];
}

export interface AcpPromptResult {
  stopReason?: string;
  [key: string]: unknown;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | null;
}

const SETUP_TIMEOUT_MS = 30_000;
const STDERR_TAIL = 8_000;

export class AcpClient {
  private handle: DshProcess | null = null;
  private buffer = "";
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private stderr = "";

  constructor(private readonly options: AcpClientOptions) {}

  get running(): boolean {
    return !!this.handle && !this.closed;
  }

  get stderrTail(): string {
    return this.stderr;
  }

  async start(): Promise<void> {
    if (this.handle) return;
    this.closed = false;
    const handle = spawnDsh({
      command: this.options.command,
      args: this.options.args,
      cwd: this.options.cwd,
      ...(this.options.env ? { env: this.options.env } : {}),
    });
    this.handle = handle;
    handle.child.stdout?.setEncoding("utf8");
    handle.child.stderr?.setEncoding("utf8");
    handle.child.stdout?.on("data", (chunk: string) => this.feed(chunk));
    handle.child.stderr?.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL);
      this.options.onStderr(chunk);
    });
    handle.child.on("error", (error) => {
      this.options.onError(error instanceof Error ? error.message : String(error));
    });
    handle.child.on("exit", (code, signal) => {
      this.handle = null;
      this.closed = true;
      this.rejectPending("DSH ACP 进程已退出。");
      this.options.onExit(code, signal);
    });
    await this.initialize();
  }

  async initialize(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
  }

  async newSession(input: { cwd: string; mcpServers?: unknown[] }): Promise<AcpSession> {
    return this.request<AcpSession>("session/new", {
      cwd: input.cwd,
      mcpServers: input.mcpServers ?? [],
    });
  }

  async resumeSession(input: {
    sessionId: string;
    cwd: string;
    mcpServers?: unknown[];
  }): Promise<AcpSession> {
    return this.request<AcpSession>("session/resume", {
      sessionId: input.sessionId,
      cwd: input.cwd,
      mcpServers: input.mcpServers ?? [],
    });
  }

  /** A prompt can run for minutes; it has no client timeout, only Stop. */
  async sendPrompt(sessionId: string, text: string): Promise<AcpPromptResult> {
    return this.request<AcpPromptResult>("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }],
    });
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  async setConfigOption(sessionId: string, configId: string, value: unknown): Promise<unknown> {
    return this.request("session/set_config_option", { sessionId, configId, value });
  }

  async listSessions(): Promise<unknown> {
    return this.request("session/list", {});
  }

  async closeSession(sessionId: string): Promise<void> {
    try {
      await this.request("session/close", { sessionId });
    } catch {
      // A close failure must not prevent the process from being killed.
    }
  }

  stop(): void {
    this.closed = true;
    const handle = this.handle;
    this.handle = null;
    this.rejectPending("会话已停止。");
    if (handle) killTree(handle.pid);
  }

  private feed(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const index = this.buffer.indexOf("\n");
      if (index < 0) break;
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      this.handleLine(line);
    }
  }

  private handleLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!parsed || typeof parsed !== "object") return;
      message = parsed as Record<string, unknown>;
    } catch {
      // ACP owns stdout, but a stray diagnostic must not kill the chat.
      this.stderr = (this.stderr + line + "\n").slice(-STDERR_TAIL);
      return;
    }

    const method = typeof message.method === "string" ? message.method : "";
    const id = message.id;
    if (method && id !== undefined) {
      void this.serverRequest(method, id, message.params);
      return;
    }
    if (method) {
      if (method === "session/update") {
        const params = message.params as Record<string, unknown> | undefined;
        const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
        if (sessionId && params) this.options.onUpdate(params.update, sessionId);
      }
      return;
    }
    if (typeof id === "number" && this.pending.has(id)) {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (!pending) return;
      if (pending.timer) clearTimeout(pending.timer);
      if ("error" in message) {
        const error = message.error as Record<string, unknown> | undefined;
        pending.reject(new Error(String(error?.message ?? "ACP 请求失败")));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  private async serverRequest(method: string, id: unknown, params: unknown): Promise<void> {
    if (method === "session/request_permission") {
      const request = (params ?? {}) as AcpPermissionRequest;
      let answer: AcpPermissionAnswer;
      try {
        answer = await this.options.onPermission(request);
      } catch {
        answer = { outcome: { outcome: "cancelled" } };
      }
      this.respond(id, answer);
      return;
    }
    // The client declared fs/terminal unsupported; anything else is not part of
    // the surface this integration implements.
    this.respondError(id, -32601, `不支持的方法：${method}`);
  }

  private request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (!this.handle || this.closed) return Promise.reject(new Error("DSH ACP 未连接。"));
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    try {
      this.handle.child.stdin?.write(JSON.stringify(message) + "\n");
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return new Promise<T>((resolve, reject) => {
      const timer = method === "session/prompt"
        ? null
        : setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`ACP ${method} 超时。`));
          }, SETUP_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.handle || this.closed) return;
    try {
      this.handle.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    } catch {
      // The exit handler will report the broken connection.
    }
  }

  private respond(id: unknown, result: unknown): void {
    if (!this.handle || this.closed) return;
    try {
      this.handle.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    } catch {
      // handled by exit
    }
  }

  private respondError(id: unknown, code: number, message: string): void {
    if (!this.handle || this.closed) return;
    try {
      this.handle.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
    } catch {
      // handled by exit
    }
  }

  private rejectPending(message: string): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }
}
