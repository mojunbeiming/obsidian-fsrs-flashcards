/**
 * Local permission policy for the DSH chat.
 *
 * ACP asks per tool call; it has no session permission mode. DSH's composer
 * exposes Read Only / Workspace Write / Full access presets, so this module
 * maps those presets onto ACP permission requests. It is deliberately
 * conservative: a path it cannot prove inside the vault is an ask, never an
 * allow. The UI labels the control as a local policy.
 */

import type { AcpPermissionRequest } from "./dsh/acpEvents";

export type DshPermissionMode = "read-only" | "workspace-write" | "danger-full-access";

export const DEFAULT_PERMISSION_MODE: DshPermissionMode = "workspace-write";

export const PERMISSION_LABELS: Record<DshPermissionMode, string> = {
  "read-only": "仅可查看",
  "workspace-write": "工作区内修改",
  "danger-full-access": "完全权限",
};

export interface PermissionDecision {
  action: "allow" | "ask" | "deny";
  reason: string;
}

type ToolClass = "read" | "edit" | "execute" | "network" | "unknown";

function classify(request: AcpPermissionRequest): ToolClass {
  const call = request.toolCall;
  const text = ((call?.kind ?? "") + " " + (call?.title ?? "")).toLowerCase();
  if (/execute|shell|terminal|bash|pwsh|powershell|command|run/.test(text)) return "execute";
  if (/fetch|web|http|browser|network|download/.test(text)) return "network";
  if (/edit|write|patch|create|delete|move|rename|mkdir|touch|save/.test(text)) return "edit";
  if (/read|search|list|glob|grep|inspect|stat/.test(text)) return "read";
  return "unknown";
}

function pathValues(value: unknown, out: string[], depth = 0): void {
  if (depth > 5 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const text = value.trim();
    if (text && looksLikePath(text)) out.push(text);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) pathValues(entry, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const pathish = /path|file|dir|target|cwd|root/i.test(key);
    if (typeof child === "string") {
      const text = child.trim();
      if (text && (pathish || looksLikePath(text))) out.push(text);
    } else if (pathish && Array.isArray(child)) {
      for (const entry of child) {
        if (typeof entry === "string" && entry.trim()) out.push(entry.trim());
        else pathValues(entry, out, depth + 1);
      }
    } else if (child && typeof child === "object") {
      pathValues(child, out, depth + 1);
    }
  }
}
function looksLikePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("./") || value.startsWith("../") || /[\\/]/.test(value);
}

export function normalizePath(value: string): string {
  const clean = value.replace(/\\/g, "/").replace(/\/+$/, "");
  const absolute = /^[a-zA-Z]:\//.test(clean) || clean.startsWith("/");
  const parts: string[] = [];
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length) parts.pop();
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (/^[a-zA-Z]:/.test(clean)) return clean.slice(0, 2).toLowerCase() + "/" + joined.replace(/^[^/]+\//, "");
  return (absolute ? "/" : "") + joined;
}

export function isInsideVault(target: string, vaultRoot: string): boolean {
  if (!vaultRoot.trim()) return false;
  const normalizedTarget = normalizePath(target);
  const normalizedRoot = normalizePath(vaultRoot);
  if (!normalizedTarget) return false;
  if (!/^[a-zA-Z]:\//.test(normalizedTarget) && !normalizedTarget.startsWith("/")) return true;
  const targetLower = normalizedTarget.toLowerCase();
  const rootLower = normalizedRoot.toLowerCase();
  return targetLower === rootLower || targetLower.startsWith(rootLower + "/");
}

export function permissionPaths(request: AcpPermissionRequest): string[] {
  const out: string[] = [];
  pathValues(request.toolCall?.rawInput, out);
  return [...new Set(out)];
}

export function decidePermission(
  request: AcpPermissionRequest,
  mode: DshPermissionMode,
  vaultRoot: string,
): PermissionDecision {
  const tool = classify(request);
  if (mode === "danger-full-access") return { action: "allow", reason: "完全权限：已按本地策略自动允许" };
  if (mode === "read-only") {
    if (tool === "read") return { action: "allow", reason: "仅可查看：读取类工具" };
    return { action: "deny", reason: "仅可查看：拒绝修改或执行" };
  }
  // workspace-write
  if (tool === "read") return { action: "allow", reason: "工作区内修改：读取类工具" };
  if (tool === "edit") {
    const paths = permissionPaths(request);
    if (paths.length && paths.every((path) => isInsideVault(path, vaultRoot))) {
      return { action: "allow", reason: "工作区内修改：路径在 vault 内" };
    }
    return { action: "ask", reason: "工作区内修改：无法确认路径在 vault 内" };
  }
  return { action: "ask", reason: "需要手动确认该工具调用" };
}

