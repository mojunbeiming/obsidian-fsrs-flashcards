/**
 * Adapts Node's `fs` to the `FsShim` the store was written against.
 *
 * ## Two ends, one shim
 *
 * Desktop uses this file (`nodeFs`), and mobile uses
 * `createVaultFs` from the SDK, which serves the same synchronous interface from
 * a preloaded vault-adapter cache. The shim is injected precisely so the store
 * never learns which platform it is on.
 *
 * ## Why the require is lazy
 *
 * A top-level `import * as fs from "fs"` is executed when the plugin loads, and
 * Obsidian mobile has no Node builtins -- the plugin would fail before any of
 * its UI existed. `nodeFs()` is only called on desktop (`Platform.isMobile` is
 * false), so loading the module inside the function keeps the mobile bundle
 * free of an executed require while the desktop path is byte-for-byte the same
 * behaviour as before.
 *
 * ## The rename rule
 *
 * `writeSnapshot` writes a temp file and then renames it over the target, which
 * is what makes a snapshot write atomic: a crash mid-write leaves either the old
 * file or the new one, never a half-written one. Desktop `fs.renameSync`
 * replaces an existing target; the mobile bridge has to emulate that because
 * Obsidian's adapter refuses to rename over an existing file (see
 * `sdk/src/vaultFs.ts`).
 *
 * Note for anyone deploying this: **hard links are not used anywhere**, on
 * purpose. The store's atomicity comes from `rename`, which every filesystem
 * including FAT32 supports; `link` does not exist there and would fail with a
 * bare `EISDIR` that says nothing about the real cause.
 */

import { Platform } from "obsidian";
import type { FsShim } from "../sdk/src/persist";

type NodeFs = typeof import("fs");

/**
 * The desktop `fs` module, loaded at call time.
 *
 * The CJS plugin wrapper provides `require`; the check is there so a wrong
 * platform branch reports a readable error instead of a bare
 * `ReferenceError`.
 */
function nodeFsModule(): NodeFs {
  // The literal call is deliberate: tools/check-mobile.mjs uses it to prove
  // that Node loading happens only in the named platform files, and the
  // `typeof` guard keeps the failure readable if this ever runs on mobile.
  if (!Platform.isDesktop) {
    throw new Error("当前平台没有 Node fs；移动端应使用 createVaultFs。");
  }
  if (typeof require !== "function") {
    throw new Error("当前平台没有 Node fs；移动端应使用 createVaultFs。");
  }
  return require("fs") as NodeFs;
}

export function nodeFs(): FsShim {
  const fs = nodeFsModule();
  return {
    readFile(path: string): string | null {
      try {
        return fs.readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    writeFile(path: string, content: string): void {
      fs.writeFileSync(path, content, "utf8");
    },
    appendFile(path: string, content: string): void {
      fs.appendFileSync(path, content, "utf8");
    },
    rename(from: string, to: string): void {
      fs.renameSync(from, to);
    },
    remove(path: string): void {
      try {
        fs.unlinkSync(path);
      } catch {
        /* already gone */
      }
    },
    exists(path: string): boolean {
      try {
        return fs.existsSync(path);
      } catch {
        return false;
      }
    },
    mtime(path: string): number | null {
      try {
        return fs.statSync(path).mtimeMs;
      } catch {
        return null;
      }
    },
  };
}

/** Create a directory if it is missing. Returns false when it cannot be made. */
export function ensureDir(path: string): boolean {
  try {
    nodeFsModule().mkdirSync(path, { recursive: true });
    return true;
  } catch {
    return false;
  }
}