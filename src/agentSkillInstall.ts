/**
 * Installs or refreshes the workspace DSH skill from the running plugin.
 *
 * The skill lives in the vault (not in the plugin folder) because DSH loads
 * `.dsh/skills` relative to the session's cwd, and the ACP session's cwd is the
 * vault root. It is written only after the user has enabled and consented to
 * the local agent, and it is never allowed to break the chat: a failure is a
 * Notice, not a thrown error.
 */

import { Platform, normalizePath, type DataAdapter } from "obsidian";
import type SfcFlashcards from "./main";
import { AGENT_SKILL_RELATIVE, buildAgentSkill } from "./agentSkill";

export type SkillInstallResult = "installed" | "updated" | "unchanged" | "skipped" | "failed";

async function ensureFolder(adapter: DataAdapter, folder: string): Promise<void> {
  const parts = normalizePath(folder).split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? current + "/" + part : part;
    if (!(await adapter.exists(current))) await adapter.mkdir(current);
  }
}

/**
 * Write the skill if it is missing or stale.
 *
 * `force` is for the explicit "install/update" command: without it a matching
 * file is left untouched, so a user's hand edit is not overwritten by an
 * ordinary chat open. The command is the one place that intentionally replaces.
 */
export async function ensureAgentSkill(
  plugin: SfcFlashcards,
  options: { force?: boolean } = {},
): Promise<SkillInstallResult> {
  if (Platform.isMobile) return "skipped";
  if (!plugin.store.settings.dshEnabled || !plugin.store.settings.dshConsentAt) return "skipped";
  const path = normalizePath(AGENT_SKILL_RELATIVE);
  const adapter = plugin.app.vault.adapter;
  try {
    const content = buildAgentSkill({
      dataDir: plugin.dataDir,
      cli: plugin.store.settings.obsidianCli,
    });
    const exists = await adapter.exists(path);
    if (exists) {
      const current = await adapter.read(path);
      if (current === content) return "unchanged";
      // Only replace files we generated. A hand-written skill without the marker
      // is the user's; an explicit install is the one way to replace it.
      const generated = current.includes("flashcards-agent-skill: generated");
      if (!options.force && !generated) return "unchanged";
    }
    await ensureFolder(adapter, ".dsh/skills/flashcards");
    await adapter.write(path, content);
    return exists ? "updated" : "installed";
  } catch (error) {
    console.warn("[sfc-flashcards] 安装 Agent 技能失败", error);
    return "failed";
  }
}
