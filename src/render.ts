/**
 * Rendering card text into a pane.
 *
 * Card text comes from the user's own notes, which makes it **data, not a
 * template**. Two consequences, and both are the point of this being a separate
 * module:
 *
 * * it is rendered through Obsidian's own Markdown renderer, so links, embeds,
 *   math and code behave exactly as they do in the note -- there is no second,
 *   subtly different Markdown implementation to keep in step; and
 * * **no raw HTML path exists at all.** An earlier design inserted
 *   pre-rendered markup and then tried to filter `<script>` and `on*` handlers
 *   back out. Rendering Markdown removes the entire class of problem instead of
 *   defending against it, which is why this module exposes no `...Html`
 *   function: there is nothing to call by mistake.
 */

import { App, MarkdownRenderer, TFile, type Component } from "obsidian";

/**
 * Render Markdown into `target`.
 *
 * `sourcePath` is the note the card came from, and it is what makes relative
 * links and images resolve against that note rather than against the plugin
 * directory. It is a required argument rather than an option because forgetting
 * it produces broken links with no error.
 *
 * A renderer failure must never take the review loop down, so it degrades to
 * the raw text: a card shown as plain text is always better than a blank card
 * or a thrown error mid-session.
 */
export async function renderMarkdown(
  app: App,
  component: Component,
  target: HTMLElement,
  markdown: string,
  sourcePath: string,
): Promise<void> {
  const text = (markdown ?? "").trim();
  if (!text) {
    target.createSpan({ cls: "sfc-muted", text: "（空）" });
    return;
  }
  try {
    await MarkdownRenderer.render(app, text, target, sourcePath, component);
  } catch (error) {
    target.empty();
    target.createEl("pre", { cls: "sfc-pre", text });
    console.error("[sfc-flashcards] Markdown render failed", error);
  }
}

/** Resolve a vault-relative path to a file, or null. */
export function resolveFile(app: App, path: string): TFile | null {
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFile ? file : null;
}

/**
 * Split `front :: back`.
 *
 * Returns null when either half is missing, so callers cannot accidentally
 * create a card with an empty side -- an empty question is unanswerable and an
 * empty answer is ungradable, and both would sit in the queue forever.
 */
export function splitFrontBack(
  text: string,
  marker = "::",
): { front: string; back: string } | null {
  const at = text.indexOf(marker);
  if (at <= 0) return null;
  const front = text.slice(0, at).trim();
  const back = text.slice(at + marker.length).trim();
  if (!front || !back) return null;
  return { front, back };
}