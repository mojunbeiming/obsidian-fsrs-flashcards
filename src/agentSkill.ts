/**
 * The installable DSH skill for this plugin.
 *
 * A skill is how the agent learns the domain contract without the user
 * re-explaining it every turn. The text is generated rather than checked in as
 * a second copy: the API version, the data directory and the Obsidian CLI name
 * all have to match the running plugin, and a stale skill is worse than none.
 */

import { AGENT_API_VERSION, CARD_GUIDE, PLAN_GUIDE, TASK_GUIDE } from "./agentGuide";

/** Vault-relative path of the workspace skill DSH loads for this vault. */
export const AGENT_SKILL_RELATIVE = ".dsh/skills/flashcards/SKILL.md";

export interface AgentSkillOptions {
  /** Absolute plugin data directory, used only by the no-CLI fallback. */
  dataDir: string;
  /** The Obsidian CLI command (default `obsidian`). */
  cli: string;
  /** Override for tests; defaults to the current API version. */
  apiVersion?: number;
}

/**
 * Build the skill body.
 *
 * No URL is written here: the bundle verifier treats every absolute URL as a
 * possible remote host, and this text ships inside the plugin bundle.
 */
export function buildAgentSkill(options: AgentSkillOptions): string {
  const version = options.apiVersion ?? AGENT_API_VERSION;
  const cli = options.cli.trim() || "obsidian";
  const output = options.dataDir.replace(/[\\/]+$/, "") + "/agent/out/latest.json";
  return [
    "---",
    "name: flashcards",
    "description: Make flashcard drafts or study plans from vault notes, folders or a selection, using the sfc flashcards plugin API and the Obsidian CLI.",
    "---",
    "<!-- flashcards-agent-skill: generated; edits are overwritten when this marker is present -->",
    "",
    "# Flashcards agent",
    "",
    "Use this skill when the user asks to make flashcards, generate a study plan, or use the flashcards plugin while working in this vault.",
    "The plugin API is version " + version + ". If it is missing or a different version, ask the user to update the plugin; do not write plugin data files directly.",
    "",
    "## How to reach the plugin",
    "",
    "The plugin exposes a small API at `window.sfcFlashcards`; the Obsidian CLI eval context may also see it as `app.sfcFlashcards`. Call it through the CLI:",
    "",
    "```bash",
    cli + " eval code=\"JSON.stringify(window.sfcFlashcards.getContext())\"",
    cli + " eval code=\"JSON.stringify(window.sfcFlashcards.getGuide())\"",
    "```",
    "",
    "Read `getGuide()` once before making cards; it is the schema of record.",
    "Read `getContext()` for the active note, selection, folder, domain, decks and plan.",
    "Context is also supplied by the chat as a `[Vault context]` block: prefer it over asking the user which note they mean.",
    "",
    "### Stage cards",
    "",
    "```bash",
    cli + " eval code=\"window.sfcFlashcards.stageCards({cards:[{kind:'recall',prompt:'...',answer:'...'}],deck:'...',tags:[],sourcePaths:['note.md'],instruction:'from note.md'})\"",
    "```",
    "",
    "The result is `{ok, accepted, rejected, warnings, batchId}`. Rejected entries include an index and a reason; fix them and call again.",
    "A successful call stages drafts only. Tell the user to confirm them in the draft inbox; never save cards yourself.",
    "",
    "### Save a plan",
    "",
    "```bash",
    cli + " eval code=\"window.sfcFlashcards.savePlan({plan:{...}})\"",
    "```",
    "",
    "Use the plan shape in the guide. The result is {ok, errors}.",
    "",
    "### Stage task plans",
    "",
    "Call window.sfcFlashcards.stageTasks({title, instruction, items:[{kind:'task',description:'...',due:'YYYY-MM-DD',priority:'high'}]}).",
    "The result is {ok, accepted, rejected, batchId}. This only stages task drafts; the user confirms them in the task draft inbox. Never write the todo plugin notes directly.",
    "",
    "## Vault operations",
    "",
    "Use the Obsidian CLI for note, folder and vault operations, for example:",
    "",
    "```bash",
    cli + " read file=\"Note\"",
    cli + " search query=\"term\" limit=20",
    cli + " tasks daily todo",
    cli + " property:set name=\"status\" value=\"done\" file=\"Note\"",
    "```",
    "",
    "To invoke an Obsidian plugin command, list commands first and ask before destructive ones:",
    "",
    "```bash",
    cli + " eval code=\"Object.keys(app.commands.commands)\"",
    cli + " eval code=\"app.commands.executeCommandById('command.id')\"", 
    "```",
    "",
    "Operating on a specific note, folder or the whole vault should use the active context and the CLI, not a modal form.",
    "",
    "## No-CLI fallback",
    "",
    "If the CLI or `eval` is unavailable, write the result to:",
    "",
    "`" + output + "`",
    "",
    "Cards: `{\"kind\":\"cards\",\"cards\":[...],\"deck\":\"...\",\"tags\":[],\"sourcePaths\":[],\"instruction\":\"...\"}`",
    "Tasks: `{\"kind\":\"tasks\",\"items\":[{...}],\"title\":\"...\",\"instruction\":\"...\"}`",
    "Plan: `{\"kind\":\"plan\",\"plan\":{...}}`",
    "Then tell the user to run the plugin command `导入 AI 结果` (Import AI result). Do not write `data.json` or `ai-drafts.json`.",
    "",
    "## Guardrails",
    "",
    "- Answers must come from the material. If a page is unreadable, say so in warnings; never invent an answer.",
    "- Do not modify the source note unless the user explicitly asked for a note edit.",
    "- Do not write the card store; the user confirms drafts.",
    "- The plugin owns the schema and validation; use its API rather than a private file format.",
    "",
    CARD_GUIDE,
    "",
    PLAN_GUIDE,
    "",
    TASK_GUIDE,
    "",
  ].join("\n");
}
