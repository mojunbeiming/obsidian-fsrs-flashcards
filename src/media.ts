/**
 * Where the media a card is given ends up.
 *
 * This is the branch that *is* the "媒体文件放哪" setting, so it lives in its own
 * pure module rather than inside the view: a decision that can only be observed
 * by inserting a file in Obsidian and looking at the folder is a decision that
 * gets changed by accident. `mediaFolderName` (in `embed.ts`) names the folder;
 * this decides whether there is one at all.
 *
 * Pure: values in, values out. The vault side is in capture.ts.
 */

import { mediaFolderName } from "./embed";

/** Where a medium belongs, and what it is called. */
export interface MediaTarget {
  /** A single path segment under `MEDIA_ROOT`. */
  folder: string;
  /** The field the file went into, which becomes part of its file name. */
  label: string;
}

/** Just enough of a card to say which material its media belongs to. */
export interface MediaSource {
  /** Vault-relative path of the note the card was made from. */
  file: string;
  /** `^block-id` when the card carries one. */
  block?: string;
}

/**
 * The destination for a medium, or `undefined` for "leave my filing alone".
 *
 * `key` is used only when the card has no block id yet -- a card being drafted has
 * none, because the marker is written when it is saved. A saved card's block id is
 * the better key: the folder then survives the note being edited above the
 * passage, which a line number does not.
 */
export function resolveMediaTarget(
  placement: "folder" | "attachment",
  source: MediaSource | null,
  key: string,
  label: string,
): MediaTarget | undefined {
  if (placement !== "folder") return undefined;
  if (!source?.file) return undefined;
  const folder = mediaFolderName(source.file, source.block ?? key);
  return folder ? { folder, label } : undefined;
}