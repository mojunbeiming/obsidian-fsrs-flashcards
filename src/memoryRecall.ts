/**
 * Local, dependency-free recall for memory facts and documents.
 *
 * The score is a small BM25 with two additions that matter for hand-written
 * memory: an exact-substring boost (queries are often phrases the user typed
 * earlier) and a bounded importance/recency bonus. There are no embeddings and
 * no network calls, so the same inputs always produce the same ranking.
 *
 * Tokenisation is intentionally simple but bilingual: Latin/digit runs become
 * lowercase words, while an unbroken Chinese run becomes overlapping bigrams.
 * A one-character Chinese run stays a one-character token, which is why the
 * exact-substring boost also applies to single Han characters.
 */

import type { MemoryDocument, MemoryFact } from "./memoryStore";

/** One ranked memory item. `source` tells the caller which collection to look in. */
export interface RecallHit {
  source: "fact" | "document";
  id: string;
  score: number;
}

export interface RecallOptions {
  /** Clock used for the recency bonus; inject in tests. Defaults to Date.now(). */
  now?: number;
  /** Relevance floor before importance/recency are added. Defaults to 0.05. */
  minRelevance?: number;
  /** Half-life of the recency bonus in days. Defaults to 180. */
  halfLifeDays?: number;
}

/** A document plus its note body, when the caller has it. */
export interface RecallDocument extends MemoryDocument {
  content?: string;
}

const TOKEN_RUN = /[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const HAN_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const K1 = 1.2;
const B = 0.75;
const EXACT_PHRASE_BOOST = 2.5;
const TAG_BONUS = 0.3;
const MAX_TAG_BONUS = 0.6;
const RECENCY_WEIGHT = 0.4;

const IMPORTANCE_BONUS: Record<MemoryFact["importance"], number> = {
  critical: 0.6,
  normal: 0,
  low: -0.4,
};

/**
 * Tokenise text for recall and duplicate detection.
 *
 * `"深度学习 deep learning"` becomes
 * `["深度", "度学", "学习", "deep", "learning"]` (order follows the text).
 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  for (const match of normalized.matchAll(TOKEN_RUN)) {
    const run = match[0];
    const chars = [...run];
    if (HAN_CHAR.test(run)) {
      if (chars.length === 1) {
        tokens.push(chars[0]);
        continue;
      }
      for (let index = 0; index < chars.length - 1; index += 1) {
        tokens.push(chars[index] + chars[index + 1]);
      }
      continue;
    }
    tokens.push(run);
  }
  return tokens;
}

/** Rank facts against `query`; returns at most `limit` hits, best first. */
export function rankFacts(
  facts: readonly MemoryFact[],
  query: string,
  limit = 5,
  options: RecallOptions = {},
): RecallHit[] {
  const now = resolveNow(options);
  const halfLifeDays = resolveHalfLife(options);
  const candidates: Rankable[] = facts.map((fact) => ({
    source: "fact",
    id: fact.id,
    text: [fact.text, fact.source, fact.scope, ...fact.tags].join(" "),
    tags: fact.tags,
    importanceBonus: IMPORTANCE_BONUS[fact.importance] ?? 0,
    recencyBonus: recencyBonus(fact.updatedAt || fact.createdAt, now, halfLifeDays),
  }));
  return rankCandidates(candidates, query, limit, options);
}

/** Rank documents against `query`; content is optional but improves recall. */
export function rankDocuments(
  documents: readonly RecallDocument[],
  query: string,
  limit = 5,
  options: RecallOptions = {},
): RecallHit[] {
  const now = resolveNow(options);
  const halfLifeDays = resolveHalfLife(options);
  const candidates: Rankable[] = documents.map((document) => ({
    source: "document",
    id: document.id,
    text: [document.title, document.description, document.path, ...document.tags, document.content ?? ""]
      .filter(Boolean)
      .join(" "),
    tags: document.tags,
    importanceBonus: 0,
    recencyBonus: recencyBonus(document.updatedAt || document.createdAt, now, halfLifeDays),
  }));
  return rankCandidates(candidates, query, limit, options);
}

interface Rankable {
  source: "fact" | "document";
  id: string;
  text: string;
  tags: readonly string[];
  importanceBonus: number;
  recencyBonus: number;
}

function rankCandidates(
  candidates: readonly Rankable[],
  query: string,
  limit: number,
  options: RecallOptions,
): RecallHit[] {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 5;
  if (cap === 0 || !candidates.length) return [];
  const queryText = normalizeMatch(query);
  const queryTokens = [...new Set(tokenize(query))].sort();
  if (!queryText || !queryTokens.length) return [];

  const tokenLists = candidates.map((candidate) => tokenize(candidate.text));
  const lengths = tokenLists.map((tokens) => tokens.length);
  const totalLength = lengths.reduce((sum, length) => sum + length, 0);
  const averageLength = totalLength / candidates.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const tokens of tokenLists) {
    for (const term of new Set(tokens)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }

  const minRelevance =
    typeof options.minRelevance === "number" && Number.isFinite(options.minRelevance)
      ? options.minRelevance
      : 0.05;
  const allowExactPhrase = queryText.length >= 2 || HAN_CHAR.test(queryText);
  const total = candidates.length;
  const hits: RecallHit[] = [];

  candidates.forEach((candidate, index) => {
    const tokens = tokenLists[index];
    if (!tokens.length) return;
    const frequencies = new Map<string, number>();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);

    let bm25 = 0;
    for (const term of queryTokens) {
      const frequency = frequencies.get(term) ?? 0;
      if (frequency === 0) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const denominator =
        frequency + K1 * (1 - B + (B * lengths[index]) / averageLength);
      bm25 += (idf * (frequency * (K1 + 1))) / denominator;
    }

    const normalizedText = normalizeMatch(candidate.text);
    const exactBoost =
      allowExactPhrase && normalizedText.includes(queryText) ? EXACT_PHRASE_BOOST : 0;
    const tagBonus = Math.min(MAX_TAG_BONUS, tagMatches(candidate.tags, queryTokens) * TAG_BONUS);
    const relevance = bm25 + exactBoost + tagBonus;
    if (relevance < minRelevance) return;

    const score = relevance + candidate.importanceBonus + candidate.recencyBonus;
    hits.push({
      source: candidate.source,
      id: candidate.id,
      score: Math.round(score * 10_000) / 10_000,
    });
  });

  hits.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id));
  return hits.slice(0, cap);
}

function tagMatches(tags: readonly string[], queryTokens: readonly string[]): number {
  if (!tags.length) return 0;
  const tagTokens = new Set<string>();
  for (const tag of tags) {
    for (const token of tokenize(tag)) tagTokens.add(token);
  }
  let matches = 0;
  for (const token of queryTokens) if (tagTokens.has(token)) matches += 1;
  return matches;
}

function normalizeMatch(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function resolveNow(options: RecallOptions): number {
  return typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
}

function resolveHalfLife(options: RecallOptions): number {
  return typeof options.halfLifeDays === "number" && Number.isFinite(options.halfLifeDays) && options.halfLifeDays > 0
    ? options.halfLifeDays
    : 180;
}

function recencyBonus(iso: string | undefined, now: number, halfLifeDays: number): number {
  if (!iso) return 0;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return 0;
  const ageDays = Math.max(0, (now - timestamp) / 86_400_000);
  return RECENCY_WEIGHT * Math.pow(0.5, ageDays / halfLifeDays);
}
