/**
 * The one place this plugin loads Node's child_process.
 *
 * Obsidian mobile has no Node runtime. The import is lazy and the platform is
 * checked first, the same rule `obsidianFs.ts` follows for fs: a top-level
 * import would make the plugin fail to load before any UI existed. `tools/
 * check-mobile.mjs` keeps this file on its allowlist, so a second spawn path
 * cannot appear elsewhere without someone editing the guard.
 *
 * Everything here is about *starting and stopping* a local process. Protocol
 * framing lives in `acpClient.ts`; this module knows nothing about ACP.
 */

import { Platform } from "obsidian";
import type { ChildProcess } from "node:child_process";

type ChildProcessModule = typeof import("node:child_process");

let cached: ChildProcessModule | null = null;

/** Load child_process only on desktop, and only when a DSH session is actually started. */
function childProcessModule(): ChildProcessModule {
  if (Platform.isMobile || !Platform.isDesktop) {
    throw new Error("当前平台不支持本地 DSH Agent；它需要桌面端的 Node 进程。");
  }
  if (typeof require !== "function") {
    throw new Error("当前 Obsidian 运行环境没有 require；本地 DSH Agent 不可用。");
  }
  if (!cached) cached = require("child_process") as ChildProcessModule;
  return cached;
}

export interface DshSpawnInput {
  /** The CLI to run, as configured by the user. */
  command: string;
  args: readonly string[];
  /** Working directory for the process; the ACP session may set its own cwd too. */
  cwd: string;
  env?: Record<string, string>;
}

export interface DshProcess {
  child: ChildProcess;
  pid: number;
}

function quoteWindows(value: string): string {
  return /\s/.test(value) ? '"' + value.replace(/"/g, '\"') + '"' : value;
}

/**
 * Spawn `dsh --profile acp`.
 *
 * On Windows the CLI is a `.cmd` shim, which `spawn` cannot execute without a
 * shell. The arguments are fixed (`--profile acp`) and the prompt travels over
 * stdin, so building a shell command here does not put user text on a command
 * line. On POSIX the process is detached so the whole group can be killed.
 */
export function spawnDsh(input: DshSpawnInput): DshProcess {
  const cp = childProcessModule();
  const env = { ...process.env, ...(input.env ?? {}) };
  const windows = process.platform === "win32";
  const child = windows
    ? cp.spawn(
        [quoteWindows(input.command), ...input.args.map(quoteWindows)].join(" "),
        {
          cwd: input.cwd,
          env,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          shell: true,
        },
      )
    : cp.spawn(input.command, [...input.args], {
        cwd: input.cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
  return { child, pid: child.pid ?? 0 };
}

/**
 * Kill a process and everything it started.
 *
 * A DSH agent spawns tool subprocesses. Killing only the parent leaves them
 * running: that is not theoretical, it happened while this integration was
 * being tested, and the leftover process kept the session open. Windows gets
 * `taskkill /T /F`; POSIX gets the detached process group.
 */
export function killTree(pid: number): void {
  if (!Number.isFinite(pid) || pid <= 0) return;
  try {
    if (process.platform === "win32") {
      const cp = childProcessModule();
      cp.spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // The process is already gone, or the platform refused the signal. The
    // caller reports the session state; it must not throw from a cleanup path.
  }
}

/** True when this platform can host a local DSH process at all. */
export function dshSupported(): boolean {
  return Platform.isDesktop && !Platform.isMobile;
}

/** Run `dsh --version` and return its first stdout line. */
export function probeDshVersion(command: string, cwd: string, timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    let handle: DshProcess;
    try {
      handle = spawnDsh({ command, args: ["--version"], cwd });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (error: Error | null, value?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      killTree(handle.pid);
      if (error) reject(error);
      else resolve(value ?? "");
    };
    const timer = setTimeout(() => finish(new Error("dsh --version 超时。")), timeoutMs);
    handle.child.stdout?.setEncoding("utf8");
    handle.child.stderr?.setEncoding("utf8");
    handle.child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    handle.child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    handle.child.on("error", (error) => finish(error instanceof Error ? error : new Error(String(error))));
    handle.child.on("exit", (code) => {
      const line = stdout.split(/\r?\n/).map((entry) => entry.trim()).find(Boolean) ?? "";
      if (line) finish(null, line);
      else finish(new Error(stderr.trim() || `dsh --version 退出码 ${String(code)}`));
    });
  });
}
