/**
 * Files in, attachments out: images, audio and the exportable card index.
 *
 * The syntax lives in `embed.ts` and is tested there; this module is the part
 * that cannot be, because it touches the vault, the microphone and the clock. It
 * is kept as thin as it can be for that reason, and every function either returns
 * a value or throws with a sentence a user can act on -- never a silent no-op.
 *
 * Three decisions worth knowing:
 *
 * 1. **Attachments go to the vault folder Obsidian is configured for**, via
 *    `getAvailablePathForAttachment`, rather than into the plugin folder. Media
 *    is the thing most painful to lose, and the plugin folder is exactly what
 *    neither Sync nor git carries.
 * 2. **Recording asks the environment what it supports** instead of assuming.
 *    A codec that is missing fails at start rather than at construction, and
 *    which one is missing depends on the Electron build.
 * 3. **The microphone is always released**, including on the error paths. A
 *    stream left open keeps the system recording indicator lit, which looks
 *    exactly like a plugin that is spying on you.
 */

import { App, TFile, TFolder, Notice, normalizePath } from "obsidian";
import {
  INDEX_BLOCK_LANGUAGE,
  RECORDING_LIMIT_MS,
  attachmentName,
  decodeIndex,
  embedMarkdown,
  encodeIndex,
  extensionForMime,
  extensionOf,
  mediaDestination,
  mediaFileName,
  mediaPath,
  pickRecordingMime,
  previewImport,
  type EmbedOptions,
} from "./embed";
import type { Card } from "../sdk/src/types";
import type { MediaTarget } from "./media";

export type { MediaTarget, MediaSource } from "./media";

/** Open the system file picker and resolve with the chosen files. */
export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    // Not attached to the document: a hidden input that is never mounted still
    // opens the picker in Electron, and leaving it mounted would leave a stray
    // control behind if the modal closes first.
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/**
 * Save a blob or file into the vault and return its path.
 *
 * Two destinations, and the default one is the point of this module:
 *
 * * **`folder`** (default) files the medium under `Flashcards/attachments/` in a
 *   folder named after the material it belongs to. `getAvailablePathForAttachment`
 *   is deliberately *not* consulted here -- it resolves against the vault's
 *   configured attachment folder, so a user who set one would get
 *   `attachments/Flashcards/attachments/…`. This folder is the plugin's own, so
 *   the plugin owns the collision handling (`uniqueName`).
 * * **`attachment`** is the old behaviour (`getAvailablePathForAttachment`, i.e.
 *   the vault's attachment folder), kept as an escape hatch for anyone who has
 *   their own filing scheme and would rather the plugin not invent one.
 */
export async function saveAttachment(
  app: App,
  name: string,
  data: ArrayBuffer,
  sourcePath: string,
  media?: MediaTarget,
): Promise<string> {
  if (media) {
    const folder = mediaPath(media.folder, "");
    await ensureFolder(app, folder);
    const taken = new Set(
      app.vault.getFiles()
        .filter((file) => file.path.startsWith(`${folder}/`))
        .map((file) => file.name),
    );
    const destination = mediaDestination(media, extensionOf(name), taken);
    await app.vault.createBinary(normalizePath(destination.path), data);
    return destination.path;
  }

  const suggested = await app.fileManager.getAvailablePathForAttachment(name, sourcePath);
  const path = normalizePath(suggested);
  if (app.vault.getAbstractFileByPath(path) instanceof TFile) {
    // Unreachable in practice, since the helper guarantees a free name. But
    // overwriting a user file on the strength of that guarantee is not a bet
    // worth taking.
    throw new Error(`附件 ${path} 已存在，已取消以免覆盖。`);
  }
  await app.vault.createBinary(path, data);
  return path;
}

/** Create a folder and any missing parents. Existing folders are left alone. */
async function ensureFolder(app: App, path: string): Promise<void> {
  const parts = normalizePath(path).split("/").filter(Boolean);
  let soFar = "";
  for (const part of parts) {
    soFar = soFar ? `${soFar}/${part}` : part;
    if (app.vault.getAbstractFileByPath(soFar)) continue;
    try {
      await app.vault.createFolder(soFar);
    } catch (error) {
      // A second insert landing while the first is still creating the folder is
      // an "already exists" error, which is success for this function. Anything
      // else has to surface: a folder that silently was not created would turn
      // the next line into a confusing "file not found".
      if (!app.vault.getAbstractFileByPath(soFar)) throw error;
    }
  }
}

export interface InsertResult {
  path: string;
  markdown: string;
}

/**
 * Insert one or more picked files into a field, as embeds.
 *
 * Returns the Markdown rather than writing it, because the caller owns the text
 * field and its caret; this module owns only the vault side.
 */
export async function insertPickedFiles(
  app: App,
  files: File[],
  options: { sourcePath: string; embed?: EmbedOptions; media?: MediaTarget },
): Promise<InsertResult[]> {
  const out: InsertResult[] = [];
  for (const file of files) {
    const buffer = await file.arrayBuffer();
    const name = options.media ? mediaFileName(options.media.label, extensionOf(file.name)) : file.name;
    const path = await saveAttachment(app, name, buffer, options.sourcePath, options.media);
    const markdown = embedMarkdown(path, options.embed);
    if (!markdown) {
      // The file is already in the vault, so this is a warning rather than a
      // failure: the user renames it and inserts it again.
      new Notice(`附件已保存为 ${path}，但文件名里有无法嵌入的字符，请改名后重新插入。`, 12000);
      continue;
    }
    out.push({ path, markdown });
  }
  return out;
}

export interface Recording {
  path: string;
  markdown: string;
  seconds: number;
}

/** A finished recording, before it has been filed as an attachment. */
export interface RecordedAudio {
  blob: Blob;
  mimeType: string;
  seconds: number;
}

/**
 * Record from the microphone until stopped, the limit is reached, or cancelled.
 *
 * This is the capture half on its own, with no vault and no attachment: callers
 * that only need the bytes (desktop voice transcription, for example) get a
 * blob instead of a note they did not ask for. `recordAudio` below is the old
 * whole job -- record, then file the result.
 *
 * `onTick` receives the elapsed seconds so the caller can show a timer; the
 * promise resolves with the recording, or null when nothing was captured.
 */
export async function recordAudioBlob(options: {
  onTick?: (seconds: number) => void;
  signal?: AbortSignal;
}): Promise<RecordedAudio | null> {
  const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!media?.getUserMedia) {
    throw new Error("这个环境不支持录音（拿不到麦克风接口）。可以用「插入音频」选择已有文件。");
  }
  const supported =
    typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : () => false;
  const mimeType = pickRecordingMime(supported);
  if (typeof MediaRecorder === "undefined" || !mimeType) {
    throw new Error(
      "这个环境不支持录音编码。可以用「插入音频」选择已有文件，或在系统设置里检查麦克风权限。",
    );
  }

  let stream: MediaStream;
  try {
    stream = await media.getUserMedia({ audio: true });
  } catch (error) {
    throw new Error(
      "拿不到麦克风权限。请在系统的隐私设置里允许 Obsidian 使用麦克风后重试。" +
        `（${error instanceof Error ? error.message : String(error)}）`,
    );
  }

  try {
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream, { mimeType });
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    const started = Date.now();
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    const tick = window.setInterval(
      () => options.onTick?.(Math.floor((Date.now() - started) / 1000)),
      500,
    );
    const limit = window.setTimeout(() => {
      if (recorder.state !== "inactive") recorder.stop();
      new Notice(`录音已达 ${Math.round(RECORDING_LIMIT_MS / 1000)} 秒上限，已自动停止。`, 8000);
    }, RECORDING_LIMIT_MS);
    const abort = (): void => {
      if (recorder.state !== "inactive") recorder.stop();
    };
    options.signal?.addEventListener("abort", abort);

    recorder.start();
    try {
      await stopped;
    } finally {
      window.clearInterval(tick);
      window.clearTimeout(limit);
      options.signal?.removeEventListener("abort", abort);
    }

    const seconds = Math.max(0, Math.round((Date.now() - started) / 1000));
    const blob = new Blob(chunks, { type: mimeType });
    if (!blob.size) return null;
    return { blob, mimeType, seconds };
  } finally {
    // Always release the device: a stream left open keeps the recording
    // indicator on, which is indistinguishable from a plugin that never stopped.
    for (const track of stream.getTracks()) track.stop();
  }
}

/**
 * Record from the microphone and file the result as an attachment.
 *
 * Keeping this as a thin wrapper means the microphone, the limit timer and the
 * blob assembly live in exactly one place; the two callers cannot drift into
 * two slightly different definitions of "when does a recording stop".
 */
export async function recordAudio(
  app: App,
  options: {
    sourcePath: string;
    onTick?: (seconds: number) => void;
    signal?: AbortSignal;
    media?: MediaTarget;
  },
): Promise<Recording | null> {
  const recorded = await recordAudioBlob({ onTick: options.onTick, signal: options.signal });
  if (!recorded) return null;

  const name = options.media
    ? mediaFileName(options.media.label, extensionForMime(recorded.mimeType))
    : attachmentName("录音", extensionForMime(recorded.mimeType));
  const path = await saveAttachment(app, name, await recorded.blob.arrayBuffer(), options.sourcePath, options.media);
  const markdown = embedMarkdown(path);
  if (!markdown) throw new Error(`录音已保存为 ${path}，但文件名无法嵌入。`);
  return { path, markdown, seconds: recorded.seconds };
}

/** Where an exported index goes when the setting is blank. */
export const DEFAULT_INDEX_PATH = "Flashcards index.md";

/** The note an export writes to, creating it when it does not exist yet. */
export async function writeIndexNote(
  app: App,
  path: string,
  cards: Record<string, Card>,
): Promise<TFile> {
  const target = normalizePath(path.trim() || DEFAULT_INDEX_PATH);
  const body = [
    "# 卡片索引",
    "",
    "这张笔记由 sfc-flashcards 导出，是卡片与复习进度的可携带副本。",
    "不要手工编辑下面的内容；换设备时用「从笔记导入卡片索引」读回。",
    "",
    encodeIndex({ schemaVersion: 1, exportedAt: new Date().toISOString(), cards }),
  ].join("\n");

  const existing = app.vault.getAbstractFileByPath(target);
  if (existing instanceof TFile) {
    await app.vault.modify(existing, body);
    return existing;
  }
  if (existing instanceof TFolder) {
    throw new Error(`${target} 是一个文件夹，请把导出路径改成笔记文件名。`);
  }
  const parent = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
  if (parent && !app.vault.getAbstractFileByPath(parent)) {
    throw new Error(`目录 ${parent} 不存在，请先建好目录或换一个路径。`);
  }
  return app.vault.create(target, body);
}

export interface ImportOutcome {
  added: number;
  replaced: number;
  kept: number;
}

/**
 * Read a card index out of a note and report what it would change.
 *
 * Refuses rather than guesses when the note holds no index block, and reports the
 * counts so the user can tell "this export is newer than my vault" from "this
 * export predates my last week of study". A card that is newer locally is kept:
 * the export cannot know about answers given after it was written.
 */
export async function readIndexNote(
  app: App,
  notePath: string,
  existing: Record<string, Card>,
): Promise<{ incoming: Record<string, Card>; added: string[]; newer: string[]; kept: string[] }> {
  const file = app.vault.getAbstractFileByPath(normalizePath(notePath));
  if (!(file instanceof TFile)) throw new Error(`找不到笔记 ${notePath}。`);
  const text = await app.vault.read(file);
  const decoded = decodeIndex(text);
  if (!decoded.ok) {
    const why =
      decoded.reason === "no-block"
        ? `笔记里没有找到 ${INDEX_BLOCK_LANGUAGE} 代码块`
        : decoded.reason === "bad-json"
          ? "代码块里的内容不是合法 JSON"
          : "代码块的 JSON 里没有 cards 字段";
    throw new Error(`${notePath} 不是一份卡片索引：${why}。`);
  }
  const incoming = decoded.payload.cards as Record<string, Card>;
  const preview = previewImport(incoming, existing);
  return { incoming, ...preview };
}

/** The image files in a paste or drop event. */
export function imageFilesOf(event: ClipboardEvent | DragEvent): File[] {
  const data = (event as ClipboardEvent).clipboardData ?? (event as DragEvent).dataTransfer;
  const list = data?.files;
  if (!list) return [];
  return Array.from(list).filter((file) => file.type.startsWith("image/"));
}
