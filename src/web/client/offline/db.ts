/**
 * The phone's own copy: one pack of cards, plus every answer waiting to go home.
 *
 * IndexedDB rather than localStorage because the pack carries rendered HTML and
 * images and is measured in megabytes; localStorage is synchronous and capped
 * at about five. Nothing here is authoritative: the vault is. This database
 * exists so that a phone with no signal can still be used, and it is safe to
 * clear at any time -- the only thing lost is unsynced answers, which the UI
 * refuses to delete silently.
 */

import type { WebPack, WebPackCard } from "../../protocol";
import { assetPathsOfPack, estimatePackBytes } from "../../pack";
import type { SyncReviewEvent, SyncTaskEvent } from "../../sync";

const DB_NAME = "sfc-web";
const DB_VERSION = 1;

export interface StoredPack {
  packId: string;
  deck: string;
  savedAt: number;
  serverVersion: string;
  pack: WebPack;
  /** v3: what the download asked for, so the mine page can label it. */
  scope?: string;
  label?: string;
  totalMatched?: number;
}

export interface MetaEntry {
  key: string;
  value: unknown;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("packs")) db.createObjectStore("packs", { keyPath: "packId" });
      if (!db.objectStoreNames.contains("reviews")) db.createObjectStore("reviews", { keyPath: "eventId" });
      if (!db.objectStoreNames.contains("tasks")) db.createObjectStore("tasks", { keyPath: "eventId" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      try {
        const transaction = db.transaction(store, mode);
        const request = run(transaction.objectStore(store));
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => resolve(null);
        transaction.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

/** True when this browser lets the page keep an offline copy at all. */
export async function available(): Promise<boolean> {
  return (await openDb()) !== null;
}

export async function savePack(stored: StoredPack): Promise<boolean> {
  const ok = await tx("packs", "readwrite", (store) => store.put(stored));
  return ok !== null;
}

/** Every saved pack, newest first. */
export async function listPacks(): Promise<StoredPack[]> {
  const all = await tx<StoredPack[]>("packs", "readonly", (store) => store.getAll());
  return (all ?? []).sort((a, b) => b.savedAt - a.savedAt);
}

/** The newest pack, or one specific pack when an id is given. */
export async function loadPack(packId?: string): Promise<StoredPack | null> {
  if (packId) {
    const one = await tx<StoredPack>("packs", "readonly", (store) => store.get(packId));
    return one ?? null;
  }
  const all = await listPacks();
  return all[0] ?? null;
}

export async function deletePack(packId: string): Promise<void> {
  await tx("packs", "readwrite", (store) => store.delete(packId));
}

/**
 * Edit one pack in place, keeping its derived fields honest.
 *
 * The card list, the precache list and the byte estimate are three views of the
 * same data; a single-card edit that forgets one of them shows up later as a
 * missing image or a "0 MB" pack, so they are recomputed together here rather
 * than by each caller.
 */
function revisePack(pack: WebPack, cards: WebPackCard[]): WebPack {
  const assets = assetPathsOfPack(cards);
  return { ...pack, cards, assets, estimatedBytes: estimatePackBytes(cards, assets.length) };
}

export async function updatePackLabel(packId: string, label: string): Promise<StoredPack | null> {
  const stored = await loadPack(packId);
  if (!stored) return null;
  const clean = label.trim().slice(0, 60);
  const next: StoredPack = { ...stored, label: clean || stored.label };
  return (await savePack(next)) ? next : null;
}

/** Drop cards from a pack by id; returns the revised pack, or null if it is gone. */
export async function removePackCards(packId: string, cardIds: string[]): Promise<StoredPack | null> {
  const stored = await loadPack(packId);
  if (!stored) return null;
  const drop = new Set(cardIds);
  const cards = (stored.pack.cards ?? []).filter((card) => !drop.has(card.id));
  const next: StoredPack = { ...stored, pack: revisePack(stored.pack, cards) };
  return (await savePack(next)) ? next : null;
}

/** Add cards to a pack, one per id (a re-add refreshes the copy). */
export async function addPackCards(packId: string, incoming: WebPackCard[]): Promise<StoredPack | null> {
  const stored = await loadPack(packId);
  if (!stored) return null;
  const byId = new Map((stored.pack.cards ?? []).map((card) => [card.id, card]));
  for (const card of incoming) byId.set(card.id, card);
  const next: StoredPack = { ...stored, pack: revisePack(stored.pack, [...byId.values()]) };
  return (await savePack(next)) ? next : null;
}

/** The stored copy of one card, so the detail page works with no network. */
export async function findPackCard(cardId: string): Promise<{ pack: StoredPack; card: WebPackCard } | null> {
  for (const pack of await listPacks()) {
    const card = (pack.pack.cards ?? []).find((entry) => entry.id === cardId);
    if (card) return { pack, card };
  }
  return null;
}

export async function clearPack(): Promise<void> {
  await tx("packs", "readwrite", (store) => store.clear());
}

/**
 * Merge the cards of several packs, newest pack first, one card per id.
 *
 * Downloads overlap on purpose (a deck pack and a filtered pack share cards),
 * so the offline queue is deduplicated here rather than trusting the caller.
 */
export function mergePackCards(packs: StoredPack[]): WebPack["cards"] {
  const seen = new Set<string>();
  const cards: WebPack["cards"] = [];
  for (const stored of [...packs].sort((a, b) => b.savedAt - a.savedAt)) {
    for (const card of stored.pack.cards ?? []) {
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
  }
  return cards;
}

export async function enqueueReview(event: SyncReviewEvent): Promise<void> {
  await tx("reviews", "readwrite", (store) => store.put(event));
}

export async function enqueueTask(event: SyncTaskEvent): Promise<void> {
  await tx("tasks", "readwrite", (store) => store.put(event));
}

export async function queuedReviews(): Promise<SyncReviewEvent[]> {
  const all = await tx<SyncReviewEvent[]>("reviews", "readonly", (store) => store.getAll());
  return (all ?? []).sort((a, b) => a.reviewedAt - b.reviewedAt);
}

export async function queuedTasks(): Promise<SyncTaskEvent[]> {
  const all = await tx<SyncTaskEvent[]>("tasks", "readonly", (store) => store.getAll());
  return (all ?? []).sort((a, b) => a.at - b.at);
}

export async function dropReviews(ids: string[]): Promise<void> {
  for (const id of ids) await tx("reviews", "readwrite", (store) => store.delete(id));
}

export async function dropTasks(ids: string[]): Promise<void> {
  for (const id of ids) await tx("tasks", "readwrite", (store) => store.delete(id));
}

export async function getMeta<T>(key: string): Promise<T | null> {
  const entry = await tx<MetaEntry>("meta", "readonly", (store) => store.get(key));
  return entry ? (entry.value as T) : null;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await tx("meta", "readwrite", (store) => store.put({ key, value }));
}