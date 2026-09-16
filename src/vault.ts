/**
 * Vault scanning: turn notes into card records.
 *
 * The scan is a pure function of the vault's *text*, with all I/O supplied by
 * the caller, so the interesting logic (which files to look at, how a folder
 * rule maps to a deck) is separable from Obsidian.
 *
 * Two performance decisions matter on a real vault:
 *
 * * a cheap pre-filter runs before parsing, so a 5,000-note vault of prose is
 *   not markdown-parsed on every keystroke; and
 * * scanning is full-vault but *debounced*, and a single-file edit rescans only
 *   that file. Rescanning everything on every edit is what makes a plugin feel
 *   heavy, and it also makes partial state (a vault sync in progress) look like
 *   mass deletion.
 */

import type { Card } from "../sdk/src/types";
import { looksLikeCardSource, parseCards } from "./cards";

import type { FlashcardSettings } from "./settings";

/**
 * The deck name used when nothing else supplies one.
 *
 * A card always has a deck: an empty string would sort first in every list and
 * read as a bug rather than as a default.
 */
export const DEFAULT_DECK = "Default";

export function normalizeDeckName(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  return trimmed.length ? trimmed : DEFAULT_DECK;
}

/** Decks that actually have cards, in a stable order. */
export function deckNames(cards: { deck: string }[]): string[] {
  const names = new Set<string>();
  for (const card of cards) names.add(normalizeDeckName(card.deck));
  return [...names].sort((a, b) => a.localeCompare(b));
}

export interface VaultFile {
  /** Vault-relative path with forward slashes. */
  path: string;
  /** The file's text. */
  text: string;
}

/** The shape `syncScan` consumes. */
export interface ScanEntry {
  id: string;
  file: string;
  block?: string | null;
  kind: "basic" | "cloze";
  deck: string | null;
  tags: string[];
  preview: string;
  clozeOrd?: number;
}

/** Is this file inside one of the configured folders (or is everything)? */
export function inScope(path: string, folders: string[]): boolean {
  if (!folders.length) return true;
  const normalized = path.replace(/\\/g, "/");
  return folders.some((folder) => {
    const clean = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean) return true;
    return normalized === clean || normalized.startsWith(`${clean}/`);
  });
}

/**
 * Deck implied by a file's location.
 *
 * The longest matching folder wins, so a rule for `学习/英语/词根` overrides a
 * broader `学习` rule rather than being shadowed by it.
 */
export function folderDeck(path: string, rules: { folder: string; deck: string }[]): string | null {
  const normalized = path.replace(/\\/g, "/");
  let best: { length: number; deck: string } | null = null;
  for (const rule of rules) {
    const folder = rule.folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!folder) continue;
    if (normalized !== folder && !normalized.startsWith(`${folder}/`)) continue;
    if (!best || folder.length > best.length) best = { length: folder.length, deck: rule.deck };
  }
  return best ? best.deck : null;
}

/** Everything a note contributes, or an empty list if it holds no cards. */
export function scanFile(file: VaultFile, settings: FlashcardSettings): ScanEntry[] {
  if (!inScope(file.path, settings.folders)) return [];
  if (!looksLikeCardSource(file.text, settings.noteTags, settings.cardMarker)) return [];

  const parsed = parseCards(file.text, {
    path: file.path,
    marker: settings.cardMarker,
    cloze: settings.clozeEnabled,
    folderDeck: folderDeck(file.path, settings.folderDecks),
  });

  return parsed.map((card) => ({
    id: card.id,
    file: file.path,
    block: card.block ?? null,
    kind: card.kind,
    deck: normalizeDeckName(card.deck),
    tags: card.tags,
    preview: previewOf(card.back || card.front),
    clozeOrd: card.clozeOrd,
  }));
}

export function scanFiles(files: VaultFile[], settings: FlashcardSettings): ScanEntry[] {
  const out: ScanEntry[] = [];
  for (const file of files) out.push(...scanFile(file, settings));
  return out;
}

/** A short single-line preview, collapsed so it fits in a list row. */
export function previewOf(text: string, limit = 80): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

/**
 * Should a code block be ignored?
 *
 * A fenced block is skipped by the parser, but an *indented* one is not, and a
 * note documenting Anki syntax is the single most likely place to find a false
 * positive. This is deliberately conservative: it only rejects when the marker
 * appears inside a fence, which is the case that actually happens.
 */
export function isDocumentationOnly(text: string): boolean {
  const fences = (text.match(/^\s*(```|~~~)/gm) ?? []).length;
  if (fences % 2 !== 0) return false;
  if (fences === 0) return false;
  const outside = text.replace(/```[\s\S]*?```/g, "").replace(/~~~[\s\S]*?~~~/g, "");
  return !outside.includes("::") && !outside.includes("{{c");
}

export type { Card };