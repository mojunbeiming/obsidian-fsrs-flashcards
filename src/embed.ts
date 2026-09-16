/**
 * Embed syntax, and the index file format.
 *
 * Both are small and both are the kind of small that quietly breaks things. An
 * attachment called `图 1|x.png` inside an embed splits the link at the pipe, so
 * the card renders an image that does not exist and says nothing about why. The
 * index block is the one thing standing between a user and losing every card
 * schedule when they change machines, so the encoding has to be exact rather than
 * approximately right.
 *
 * Pure: strings in, strings out. The file I/O lives in capture.ts.
 */

import { hash32 } from "../sdk/src/ids";

/** Image and audio extensions Obsidian renders inline; anything else is a link. */
const MEDIA_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp",
  "mp3", "m4a", "wav", "ogg", "oga", "opus", "flac", "webm", "3gp", "mp4", "mov", "mkv",
  "pdf", "canvas",
]);

/** The extension of a path, lowercased, or an empty string. */
export function extensionOf(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** True when Obsidian renders this file inline rather than as a link. */
export function isEmbeddable(path: string): boolean {
  return MEDIA_EXTENSIONS.has(extensionOf(path));
}

/**
 * A wikilink target that survives the characters a filename may contain.
 *
 * The pipe, the hash and the caret are syntax rather than part of the name, and a
 * bracket or a newline in a name would end the link early. None of them can be
 * escaped inside a wikilink, so the honest answer is to refuse and let the caller
 * ask for a rename -- a broken embed that looks like a working one is worse than
 * a file the user was asked to rename.
 */
export function embedTarget(path: string): string | null {
  const normalized = path.replace(/\\/g, "/").trim();
  if (!normalized) return null;
  if (/[|#^[\]]/.test(normalized)) return null;
  if (/\r|\n/.test(normalized)) return null;
  return normalized;
}

export interface EmbedOptions {
  /** Shown after the embed, so an image-only card can still be answered. */
  caption?: string;
  /** Width or height hint: `![[x.png|300]]`. */
  size?: number;
  /** Start and end seconds for audio or video: `![[x.mp3#t=10,20]]`. */
  range?: { from: number; to?: number };
}

/**
 * The Markdown for a file in the vault.
 *
 * Returns null instead of a broken link when the path cannot be embedded, which
 * is the only outcome that leaves the user able to fix it.
 */
export function embedMarkdown(path: string, options: EmbedOptions = {}): string | null {
  const target = embedTarget(path);
  if (!target) return null;
  const size = options.size ? String(Math.max(1, Math.round(options.size))) : "";
  let inner = target;
  if (options.range) {
    const from = Math.max(0, Math.round(options.range.from));
    const to =
      options.range.to === undefined ? undefined : Math.max(from, Math.round(options.range.to));
    // Obsidian reads the fragment as the time range and the field after the pipe
    // as the size, so the two only coexist in this order.
    inner += `#t=${from}${to === undefined ? "" : `,${to}`}`;
  }
  if (size) inner += `|${size}`;
  const embed = `${isEmbeddable(target) ? "!" : ""}[[${inner}]]`;
  const caption = (options.caption ?? "").trim();
  return caption ? `${embed}\n${caption}` : embed;
}

/**
 * Put an insertion into text at a character offset.
 *
 * Adds the newlines the surrounding text needs: an embed glued to the end of a
 * sentence does not render as a block, and it reads as a typo.
 */
export function insertAt(text: string, offset: number, insert: string): { text: string; caret: number } {
  const at = Math.max(0, Math.min(text.length, offset));
  const before = text.slice(0, at);
  const after = text.slice(at);
  const padBefore = before.length && !/\n\s*$/.test(before) ? "\n\n" : "";
  const padAfter = after.length && !/^\s*\n/.test(after) ? "\n\n" : "\n";
  const inserted = `${padBefore}${insert}${padAfter}`;
  return { text: `${before}${inserted}${after}`, caret: before.length + inserted.length };
}

/**
 * A file name for a recording or an imported attachment.
 *
 * Timestamped rather than numbered because Obsidian resolves a collision by
 * appending a counter to this name, and a counter is not what a user wants to see
 * on a recording made in class. Colons and dots are stripped: Windows allows
 * neither in a file name.
 */
export function attachmentName(prefix: string, extension: string, at: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  const ext = extension.replace(/^\./, "").toLowerCase() || "bin";
  return `${prefix} ${stamp}.${ext}`;
}

/**
 * Where the media this plugin saves belongs, and what it is called.
 *
 * The problem this solves is not "can an image be inserted" (it could) but "what
 * happens to the folder afterwards". Every screenshot pasted into a card used to
 * land in the attachment folder under whatever name the clipboard gave it
 * (`Pasted image 20260910153012.png`), every recording under `录音 2026….webm`,
 * and nothing anywhere said which card either of them belonged to. A term of
 * studying turned that folder into a pile nobody could safely clean up: no file
 * could be deleted without opening every card to see whether it was still used.
 *
 * So media is filed by **the material it belongs to** -- the note plus the
 * passage -- rather than by the card. Two cards made from one paragraph share a
 * folder, which is correct: a picture of the passage is not owned by the
 * question about it, and making a second card must not duplicate the file.
 *
 * The name inside the folder is the one thing the folder cannot say: which field
 * the file went into. `题干 20260304-153012.png` is readable at a glance and
 * still collision-free when a second image is added in the same minute.
 *
 * Pure: paths in, paths out. The vault side is in capture.ts.
 */

/** The folder every saved card medium lives under, relative to the vault root. */
export const MEDIA_ROOT = "Flashcards/attachments";

/** Windows forbids these in a name, and a `/` would silently become a folder. */
const ILLEGAL_IN_NAME = /[\\/:*?"<>|#^[\]]/g;

/** Longest folder-name stem taken from a note's basename. */
const NOTE_STEM_LIMIT = 40;

/**
 * A readable folder name for one card's material.
 *
 * `file` is the note path and `key` the block id (`^a1b2`) or, failing that, the
 * card id. The card id is a fallback rather than the primary key on purpose: it
 * is stable but opaque (`b:笔记#a1b2`), and a folder nobody can read is only
 * marginally better than the pile this replaces.
 */
export function mediaFolderName(file: string, key: string, fallback = "未命名笔记"): string {
  const base = (file ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  const withoutExt = base.replace(/\.md$/i, "");
  const stem = cleanNamePart(withoutExt).slice(0, NOTE_STEM_LIMIT) || fallback;
  const suffix = cleanNamePart((key ?? "").trim()).replace(/^-+|-+$/g, "").slice(-24);
  return suffix ? `${stem}-${suffix}` : stem;
}

/**
 * A file name for one inserted medium.
 *
 * `label` is the field it went into (`题干` / `答案`), so the name answers the
 * question a folder listing raises: which card is this from?
 */
export function mediaFileName(label: string, extension: string, at: Date = new Date()): string {
  return attachmentName(cleanNamePart(label) || "媒体", extension, at);
}

/** The vault path one medium should be saved to. */
export function mediaPath(folder: string, name: string): string {
  // Both ends of the folder are stripped. A leading slash would make the path
  // absolute; a trailing one survives into the folder form below, and
  // `saveAttachment` uses that form as a `startsWith` prefix when listing what is
  // already in the folder -- a prefix ending in `//` matches nothing, so the
  // collision check would see an empty folder and a second insert in the same
  // second would overwrite the first.
  const dir = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!dir) return name ? `${MEDIA_ROOT}/${name}` : MEDIA_ROOT;
  return name ? `${MEDIA_ROOT}/${dir}/${name}` : `${MEDIA_ROOT}/${dir}`;
}

/**
 * The same name, made unique against the names already taken.
 *
 * `getAvailablePathForAttachment` is not used for these files: it resolves
 * against the vault's *configured* attachment folder, which would put a folder
 * named `Flashcards` inside `attachments/` for users who set one. The plugin
 * writes its own folder, so it does its own collision handling -- and a counter
 * only appears when two files really do share a second.
 */
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${stem} ${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${stem} ${Date.now()}${ext}`;
}

/** Strip the characters that cannot appear in a path segment, and trim spaces. */
function cleanNamePart(value: string): string {
  return (value ?? "").replace(ILLEGAL_IN_NAME, "").replace(/\s+/g, " ").trim();
}

/** One saved medium, as the cleaner needs to see it. */
export interface MediaFile {
  path: string;
  name: string;
  size: number;
}

/**
 * The part of a note that counts as "using" a file.
 *
 * Code is excluded, and that is the whole reason this function exists: the
 * exported card index is a ```json block full of embed paths, and a naive scan
 * would read every file it mentions as still in use -- which is every file the
 * user ever inserted, so the cleanup would always report "0 orphans" and look
 * broken rather than cautious.
 *
 * The rule is "a reference is text that renders as a link", so inline code and
 * fenced blocks come out, and the fence handling follows the same shape as the
 * card marker scan: a fence ends only on a line that starts with a fence of at
 * least the same length, because ``` inside a ```` block is content.
 */
export function referencedText(markdown: string): string {
  const lines = (markdown ?? "").split(/\r?\n/);
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (match) {
        fence = match[1];
        continue;
      }
      out.push(stripInlineCode(line));
      continue;
    }
    if (match && match[1][0] === fence[0] && match[1].length >= fence.length) fence = null;
  }
  return out.join("\n");
}

/** Remove `` `code` `` spans, leaving the rest of the line alone. */
function stripInlineCode(line: string): string {
  return line.replace(/`[^`]*`/g, " ");
}

/**
 * Find the media nobody points at any more.
 *
 * Two decisions, both about not deleting the wrong thing:
 *
 * 1. **A file is referenced if *any* note (or card) mentions it, not only the
 *    card that inserted it.** The same picture can be quoted in the note it came
 *    from, or in a card made from another passage; treating "this card moved on"
 *    as "nobody wants this" would delete a file that is still on screen
 *    somewhere else.
 * 2. **It reports rather than deletes.** A file whose only reference is a
 *    *broken* link still counts as referenced (the text is there), so the report
 *    is a list to look at, never a verdict to act on automatically.
 *
 * Both the wikilink form and the explicit `![](path)` form are checked: Obsidian
 * accepts either, and a scan that only understood one of them would report every
 * markdown-style link as an orphan.
 */
export function findOrphanMedia(
  files: MediaFile[],
  references: string,
): MediaFile[] {
  const named = mediaNamesIn(references);
  return files.filter((file) => {
    if (named.has(file.path.replace(/\\/g, "/"))) return false;
    // A bare file name is enough for Obsidian to resolve a wikilink, and users
    // write those by hand.
    return !named.has(file.name);
  });
}

/**
 * Every file name or path the text points at.
 *
 * Extracted once and looked up in a Set, rather than searched per file, and the
 * difference is not micro-optimisation: the substring version was O(notes x
 * files), so on a vault with a thousand notes and a thousand saved media files it
 * did a million `includes` calls -- each of which scans the whole haystack --
 * to answer a question with a thousand answers. The extraction is also the more
 * honest description of the rule: a file is in use if a link *names* it, not if
 * its name happens to appear somewhere in the text.
 *
 * Both forms are read. `[[target]]` covers `![[target]]` and `[[target|alias]]`;
 * `](target)` covers `![](path)`. A target that is percent-encoded is decoded,
 * because that is what Obsidian does when it follows the link.
 */
export function mediaNamesIn(text: string): Set<string> {
  const out = new Set<string>();
  const source = (text ?? "").replace(/\\/g, "/");
  const add = (raw: string): void => {
    let target = raw.split("|")[0].split("#")[0].trim();
    if (!target) return;
    try {
      target = decodeURIComponent(target);
    } catch {
      // A malformed escape is not a reason to drop the reference: keep the raw
      // form, which is what the user sees in the note.
    }
    out.add(target.replace(/^\.\//, ""));
  };
  for (const match of source.matchAll(/\[\[([^\]]+)\]\]/g)) add(match[1]);
  for (const match of source.matchAll(/\]\(([^)\s]+)/g)) add(match[1]);
  return out;
}

/**
 * The folder key for the passage a card is being made from.
 *
 * Two cards made from one paragraph have to land in the same folder, and the
 * obvious implementation -- hash the opening of the selected text -- quietly
 * fails at exactly the moment the user does the natural thing. Making the first
 * card appends a `^sfc-xxxx` marker to the end of the passage; selecting the
 * same paragraph again therefore quotes it *with the marker*, and for a passage
 * shorter than the hash window that changes the hash. Two cards from one
 * paragraph, two folders, one duplicated picture.
 *
 * So the marker and the whitespace around it come off first, and the line number
 * is the fallback when there is no text at all.
 */
export function passageKey(quote: string, line: number): string {
  const text = (quote ?? "")
    .replace(/\s*\^[A-Za-z0-9_-]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return `L${line + 1}`;
  const head = text.slice(0, 24);
  return `L${line + 1}-${hash32(head)}`;
}

/**
 * Where a medium goes when it is moved, and what it is called afterwards.
 *
 * Two reasons this is a pure function rather than three lines inside the vault
 * call:
 *
 * 1. `getAvailablePathForAttachment` is *not* used for these files. It resolves
 *    against the vault's configured attachment folder, so a user who set one
 *    would get `attachments/Flashcards/attachments/…`. The plugin writes its own
 *    folder, so it owns the collision handling.
 * 2. A counter is the visible symptom of the old mess (`录音 2.webm`), so the
 *    rule for when one appears -- only when two files really do share a second
 *    -- is worth pinning with a test.
 */
export function mediaDestination(
  target: { folder: string; label: string },
  extension: string,
  taken: ReadonlySet<string>,
  at: Date = new Date(),
): { path: string; name: string } {
  const name = uniqueName(mediaFileName(target.label, extension, at), taken);
  return { path: mediaPath(target.folder, name), name };
}

/** The extension a recorded MIME type should be saved under. */
export function extensionForMime(mime: string): string {
  const base = (mime.split(";")[0] ?? "").trim().toLowerCase();
  switch (base) {
    case "audio/webm":
      return "webm";
    case "audio/ogg":
      return "ogg";
    case "audio/mp4":
    case "audio/aac":
      return "m4a";
    case "audio/mpeg":
      return "mp3";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    default:
      return "bin";
  }
}

/**
 * The recording format machinery lives in the SDK now.
 *
 * It moved when the task planner grew a microphone: two plugins asking the same
 * Electron build "which encoder do you have?" must not be able to disagree, and
 * the drift between two copies of a candidate list is silent until a recording
 * fails to play. Re-exported rather than re-declared, so `embed.ts` keeps the
 * surface its own callers and tests were written against while there stays
 * exactly one definition.
 */
export { RECORDING_LIMIT_MS, RECORDING_MIME_CANDIDATES, pickRecordingMime } from "../sdk/src/recorder";

// -- the index file ---------------------------------------------------------

/** The code-block language of the exportable card index. */
export const INDEX_BLOCK_LANGUAGE = "sfc-index";

export interface IndexPayload {
  schemaVersion: number;
  exportedAt: string;
  cards: unknown;
}

/**
 * Serialise the index into a note.
 *
 * A fenced JSON block rather than a file inside the plugin folder, because that
 * folder is exactly what does not travel: it is excluded from Obsidian Sync and
 * ignored by every sane gitignore, so an index stored only there is lost on the
 * second machine. A note in the vault goes wherever the vault goes.
 */
export function encodeIndex(payload: IndexPayload): string {
  return ["```" + INDEX_BLOCK_LANGUAGE, JSON.stringify(payload), "```", ""].join("\n");
}

export type IndexDecode =
  | { ok: true; payload: IndexPayload }
  | { ok: false; reason: "no-block" | "bad-json" | "bad-shape" };

/** Read an index back out of a note, wherever the block sits in it. */
export function decodeIndex(text: string): IndexDecode {
  const fence = new RegExp("```" + INDEX_BLOCK_LANGUAGE + "\\s*\\n([\\s\\S]*?)\\n?```");
  const match = fence.exec(text ?? "");
  if (!match) return { ok: false, reason: "no-block" };
  let payload: unknown;
  try {
    payload = JSON.parse(match[1]);
  } catch {
    return { ok: false, reason: "bad-json" };
  }
  if (!payload || typeof payload !== "object") return { ok: false, reason: "bad-shape" };
  const candidate = payload as Partial<IndexPayload>;
  if (!candidate.cards || typeof candidate.cards !== "object") return { ok: false, reason: "bad-shape" };
  return {
    ok: true,
    payload: {
      schemaVersion: typeof candidate.schemaVersion === "number" ? candidate.schemaVersion : 1,
      exportedAt: typeof candidate.exportedAt === "string" ? candidate.exportedAt : "",
      cards: candidate.cards,
    },
  };
}

/**
 * What importing an index would do, before it does it.
 *
 * Counted rather than merged, because the merge is a decision the user has to
 * make: a card that is newer locally must not be silently replaced by an older
 * export, and a card that only exists in the export is one they made on another
 * machine. Reporting the three numbers is what lets them choose.
 */
export interface ImportPreview {
  added: string[];
  newer: string[];
  kept: string[];
}

export function previewImport(
  incoming: Record<string, { updatedAt?: string }>,
  existing: Record<string, { updatedAt?: string }>,
): ImportPreview {
  const added: string[] = [];
  const newer: string[] = [];
  const kept: string[] = [];
  for (const [id, card] of Object.entries(incoming)) {
    const mine = existing[id];
    if (!mine) {
      added.push(id);
      continue;
    }
    if ((card?.updatedAt ?? "") > (mine.updatedAt ?? "")) newer.push(id);
    else kept.push(id);
  }
  return { added, newer, kept };
}
