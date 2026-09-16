/**
 * Where a plugin's own data lives, and how the old location is rescued.
 *
 * ## The bug this exists to fix
 *
 * `this.manifest.dir` is optional, and the fallback was
 * `` `${configDir}/plugins/${id}` `` -- a **relative** path. Obsidian does not
 * promise that a plugin's working directory is the vault, and on this machine it
 * is not: the relative path resolved against the application directory, so both
 * plugins wrote `data.json` next to Obsidian's executable while the vault copy sat
 * unchanged. The symptom is not a crash -- it is "I changed a setting and the
 * vault file never moved", and a reinstall that silently reverts everything.
 *
 * The rule is therefore: resolve once, against the vault root, and never hand a
 * relative path to `fs`.
 *
 * ## Why the migration is a separate pure function
 *
 * The interesting part is the decision -- which files move, which are left alone,
 * what gets backed up -- and that can be tested with an injected `FsShim`. The
 * `fs` call itself is three lines in `main.ts`.
 */

import type { FsShim } from "../sdk/src/persist";

export interface PluginDirInput {
  manifestDir: string | undefined;
  configDir: string;
  vaultBase: string;
  pluginId: string;
}

/** Join two path fragments with exactly one separator. */
export function joinPath(base: string, relative: string): string {
  const left = base.replace(/[\\/]+$/, "");
  const right = relative.replace(/^[\\/]+/, "");
  if (!left) return right;
  if (!right) return left;
  return `${left}/${right}`;
}

/** True for a rooted path on Windows (`C:\`, `\\server`) or POSIX (`/`). */
export function isAbsolutePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/");
}

/**
 * The directory this plugin's `data.json` belongs in.
 *
 * `manifest.dir` wins when it is absolute; anything relative -- including the old
 * `configDir/plugins/id` fallback -- is joined onto the vault base. When the vault
 * base is unavailable the relative value is returned unchanged rather than
 * invented, and the caller reports that it could not write.
 */
export function resolvePluginDir(input: PluginDirInput): string {
  const configDir = (input.configDir || ".obsidian").replace(/[\\/]+$/, "");
  const fallback = `${configDir}/plugins/${input.pluginId}`;
  const raw = input.manifestDir?.trim() ? input.manifestDir.trim() : fallback;
  if (isAbsolutePath(raw)) return raw.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = (input.vaultBase || "").replace(/[\\/]+$/, "");
  if (!base) return raw.replace(/\/+$/, "");
  return joinPath(base, raw);
}

/**
 * The old, CWD-relative location -- kept only so its files can be found once.
 *
 * Deliberately built from the same spelling the buggy code used, so a vault that
 * ran the old build is recognised on the first start after the fix.
 */
export function legacyPluginDir(input: { configDir: string; pluginId: string; cwd: string }): string {
  return joinPath(input.cwd, `${input.configDir || ".obsidian"}/plugins/${input.pluginId}`);
}

export interface MigrationMove {
  file: string;
  from: string;
  to: string;
  /** The target already existed and was backed up before being replaced. */
  replaced: boolean;
  /** Where the previous target copy went, when there was one. */
  backup: string | null;
}

/**
 * Copy the files that are newer in the old location over the new one.
 *
 * Three rules, each of which a simpler migration got wrong:
 *
 * * **Newer wins, not "missing wins".** The vault copy on this machine existed but
 *   was months old, so a copy-only-if-missing rule would have thrown away the live
 *   settings -- the exact data the fix is supposed to rescue.
 * * **The loser is backed up, never deleted.** A timestamped sibling keeps the
 *   other copy readable if the decision was wrong.
 * * **Nothing is invented.** A file absent from the old location is skipped, so an
 *   empty stray directory cannot overwrite real data.
 */
export function migrateLegacyData(
  fs: FsShim,
  from: string,
  to: string,
  files: readonly string[],
  now: number = Date.now(),
): MigrationMove[] {
  const moves: MigrationMove[] = [];
  const sourceDir = from.replace(/[\\/]+$/, "");
  const targetDir = to.replace(/[\\/]+$/, "");
  if (!sourceDir || sourceDir === targetDir) return moves;
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  for (const file of files) {
    const source = joinPath(sourceDir, file);
    const target = joinPath(targetDir, file);
    if (!fs.exists(source)) continue;
    const sourceMtime = fs.mtime(source) ?? 0;
    const targetMtime = fs.mtime(target);
    if (targetMtime !== null && targetMtime >= sourceMtime) continue;
    const content = fs.readFile(source);
    if (content === null) continue;
    let backup: string | null = null;
    if (targetMtime !== null) {
      const existing = fs.readFile(target);
      if (existing !== null) {
        backup = `${target}.pre-migration-${stamp}`;
        fs.writeFile(backup, existing);
      }
    }
    fs.writeFile(target, content);
    moves.push({ file, from: source, to: target, replaced: targetMtime !== null, backup });
  }
  return moves;
}