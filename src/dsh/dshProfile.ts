/**
 * Finding and describing the local DSH CLI.
 *
 * The plugin does not ship DSH and does not manage its profiles: `dsh --profile
 * acp` is a first-class DSH entry point, so the only things to discover are the
 * command, its version and the working directory. A missing CLI is a normal
 * state, not an error: the chat view explains what to install instead of
 * failing at load time.
 */

import { probeDshVersion } from "./dshNode";

/** The shipped ACP profile; no custom profile is created. */
export const DSH_PROFILE = "acp";
export const DSH_ARGS: readonly string[] = ["--profile", DSH_PROFILE];
/** The version this integration was tested against. A mismatch warns, it does not block. */
export const TESTED_DSH_VERSION = "0.2.2-rc.1";
export const DEFAULT_DSH_COMMAND = "dsh";

export interface DshCheck {
  ok: boolean;
  command: string;
  version: string;
  /** A non-blocking sentence when the version differs from the tested one. */
  warning: string;
  error: string;
}

export function resolveDshCommand(configured: string): string {
  const value = (configured ?? "").trim();
  return value || DEFAULT_DSH_COMMAND;
}

export function resolveDshCwd(vaultRoot: string, configured: string): string {
  const value = (configured ?? "").trim();
  return value || vaultRoot;
}

/** `$DSH_HOME` when the environment sets it, otherwise `<home>/.dsh`. */
export function dshHome(configured: string): string {
  const explicit = (configured ?? "").trim();
  if (explicit) return trimSlashes(explicit);
  const env = (process.env.DSH_HOME ?? "").trim();
  if (env) return trimSlashes(env);
  const home = (process.env.USERPROFILE ?? process.env.HOME ?? "").trim();
  return home ? trimSlashes(home) + "/.dsh" : "";
}

export function credentialsPath(home: string): string {
  return home ? trimSlashes(home) + "/.credentials.yaml" : "";
}

/** Compare against the tested version; a patch difference is a warning only. */
export function versionWarning(version: string): string {
  const clean = version.trim();
  if (!clean) return "";
  if (clean === TESTED_DSH_VERSION) return "";
  const tested = TESTED_DSH_VERSION.split(".");
  const current = clean.split(".");
  if (current[0] !== tested[0] || current[1] !== tested[1]) {
    return `DSH ${clean} 与本插件测试过的 ${TESTED_DSH_VERSION} 不同；协议变化时可能读取不到新事件。`;
  }
  return `DSH ${clean} 与本插件测试过的 ${TESTED_DSH_VERSION} 是不同补丁版本；如遇异常请先升级 DSH。`;
}

/** Run the version probe and fold every failure into a readable result. */
export async function checkDsh(command: string, cwd: string): Promise<DshCheck> {
  const resolved = resolveDshCommand(command);
  try {
    const version = await probeDshVersion(resolved, cwd);
    return {
      ok: true,
      command: resolved,
      version,
      warning: versionWarning(version),
      error: "",
    };
  } catch (error) {
    return {
      ok: false,
      command: resolved,
      version: "",
      warning: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function trimSlashes(value: string): string {
  return value.replace(/[\\/]+$/, "");
}
