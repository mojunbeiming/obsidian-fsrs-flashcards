/**
 * Pure local memory for the flashcard plugin.
 *
 * This is a deliberately small, Obsidian-free simplification of dsh-mnemon:
 *
 * * `USER.md` / `MEMORY.md` are the hot runtime memories. They are plain
 *   Markdown so a user can edit them by hand, and they are capped by character
 *   count because they are injected into prompts.
 * * `facts.json` / `documents.json` / `candidates.json` are atomic JSON
 *   snapshots written through the SDK's `readSnapshot` / `writeSnapshot`
 *   pair. A corrupt file is moved aside by the reader, never overwritten.
 * * `history/runtime.json` keeps the last N runtime revisions. Persisting it is
 *   best effort: an `FsShim` cannot create directories, so the caller may pass
 *   `ensureDir` (the plugin already exports one) and a read-only vault simply
 *   keeps history in memory for the session.
 *
 * Two invariants drive the API:
 *
 * 1. **No silent deletion.** Runtime limits and collection limits fail the
 *    operation with a code; `archiveFact` exists so the caller can make room.
 * 2. **No automatic merging.** Duplicate detection returns information; the
 *    caller decides whether to update, discard or force-add.
 *
 * The store never reads the clock directly when options inject one, so tests
 * can assert ids, timestamps and history deterministically.
 */

import { hash32 } from "../sdk/src/ids";
import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";
import { findSecrets, type SecretFinding } from "./memoryRedact";
import { tokenize } from "./memoryRecall";

export type MemoryScope = "user" | "project" | "fact" | "document";
export type MemoryImportance = "critical" | "normal" | "low";
export type CandidateStatus = "pending" | "saved" | "discarded";
export type RuntimeScope = "user" | "memory";

export interface MemoryFact {
  id: string;
  text: string;
  scope: MemoryScope;
  tags: string[];
  source: string;
  importance: MemoryImportance;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryDocument {
  id: string;
  path: string;
  title: string;
  description: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MemoryCandidate {
  id: string;
  text: string;
  scope: MemoryScope;
  tags: string[];
  source: string;
  createdAt: string;
  status: CandidateStatus;
}

export interface RuntimeMemory {
  user: string;
  memory: string;
}

export interface MemoryRevision {
  at: string;
  user: string;
  memory: string;
}

export interface MemoryLimits {
  userChars: number;
  memoryChars: number;
  maxFacts: number;
  maxDocuments: number;
  maxCandidates: number;
}

export interface RuntimeCapacity {
  chars: number;
  limit: number;
  ratio: number;
  bytes: number;
}

export interface CollectionCapacity {
  count: number;
  limit: number;
  bytes: number;
}

export interface MemoryCapacity {
  user: RuntimeCapacity;
  memory: RuntimeCapacity;
  facts: CollectionCapacity;
  documents: CollectionCapacity;
  candidates: CollectionCapacity;
  totalBytes: number;
}

export interface MemorySnapshot {
  user: string;
  memory: string;
  facts: MemoryFact[];
  documents: MemoryDocument[];
  candidates: MemoryCandidate[];
  /** Facts moved out of the active list; still stored in facts.json. */
  archived: MemoryFact[];
  capacity: MemoryCapacity;
}

export interface DuplicateInfo {
  id: string;
  kind: "exact" | "near";
  /** 1 for exact matches, token Jaccard for near matches. */
  similarity: number;
}

export type MemoryFailureCode =
  | "empty"
  | "invalid"
  | "secret"
  | "limit"
  | "duplicate"
  | "missing"
  | "state"
  | "io";

export interface MemoryWriteFailure {
  ok: false;
  code: MemoryFailureCode;
  message: string;
  findings?: SecretFinding[];
  duplicate?: DuplicateInfo;
}

export interface SetRuntimeReceipt {
  ok: true;
  changed: boolean;
  runtime: RuntimeMemory;
  revision: MemoryRevision | null;
}

export type SetRuntimeResult = MemoryWriteFailure | SetRuntimeReceipt;

export interface AddFactInput {
  text: string;
  scope?: MemoryScope;
  tags?: string[];
  source?: string;
  importance?: MemoryImportance;
  /** Save even when an exact/near duplicate exists; the duplicate is still reported. */
  allowDuplicate?: boolean;
}

export type AddFactResult =
  | MemoryWriteFailure
  | { ok: true; fact: MemoryFact; duplicate: DuplicateInfo | null };

export interface FactPatch {
  text?: string;
  scope?: MemoryScope;
  tags?: string[];
  source?: string;
  importance?: MemoryImportance;
  allowDuplicate?: boolean;
}

export type UpdateFactResult =
  | MemoryWriteFailure
  | { ok: true; fact: MemoryFact; duplicate: DuplicateInfo | null };

export interface AddDocumentInput {
  path: string;
  title?: string;
  description?: string;
  tags?: string[];
  allowDuplicate?: boolean;
}

export type AddDocumentResult =
  | MemoryWriteFailure
  | { ok: true; document: MemoryDocument; duplicate: DuplicateInfo | null };

export interface StageCandidateInput {
  text: string;
  scope?: MemoryScope;
  tags?: string[];
  source?: string;
  allowDuplicate?: boolean;
}

export type StageCandidateResult =
  | MemoryWriteFailure
  | { ok: true; candidate: MemoryCandidate; duplicate: DuplicateInfo | null };

export type ApprovalTarget = "user" | "memory" | "fact";

export interface ApprovalReceipt {
  candidateId: string;
  target: ApprovalTarget;
  factId: string | null;
  /** Runtime character counts; both 0 when the target is the fact list. */
  charsBefore: number;
  charsAfter: number;
  /** True when a runtime line was actually appended. */
  appended: boolean;
}

export interface ApproveCandidateOptions {
  allowDuplicate?: boolean;
}

export type ApproveCandidateResult =
  | MemoryWriteFailure
  | {
      ok: true;
      receipt: ApprovalReceipt;
      candidate: MemoryCandidate;
      fact: MemoryFact | null;
    };

export interface MemoryStoreOptions {
  now?: () => number;
  limits?: Partial<MemoryLimits>;
  /** How many runtime revisions to keep. Defaults to 20. */
  historyLimit?: number;
  /**
   * Optional directory creator. The plugin's `ensureDir` can be passed here so
   * `history/` exists on disk; when omitted, history is still available in
   * memory and a failed history write is ignored.
   */
  ensureDir?: (path: string) => void;
}

export const DEFAULT_MEMORY_LIMITS: MemoryLimits = {
  userChars: 4000,
  memoryChars: 8000,
  maxFacts: 200,
  maxDocuments: 100,
  maxCandidates: 50,
};

export const DEFAULT_HISTORY_LIMIT = 20;
export const NEAR_DUPLICATE_THRESHOLD = 0.8;

const USER_FILE = "USER.md";
const MEMORY_FILE = "MEMORY.md";
const FACTS_FILE = "facts.json";
const DOCUMENTS_FILE = "documents.json";
const CANDIDATES_FILE = "candidates.json";
const HISTORY_FILE = "history/runtime.json";
const SECRET_MESSAGE = "检测到疑似密钥或密码，已拒绝写入；请先脱敏后再保存。";

interface FactsFile {
  version: 1;
  facts: MemoryFact[];
  archived?: MemoryFact[];
}

interface DocumentsFile {
  version: 1;
  documents: MemoryDocument[];
}

interface CandidatesFile {
  version: 1;
  candidates: MemoryCandidate[];
}

interface HistoryFile {
  version: 1;
  revisions: MemoryRevision[];
}

/**
 * Normalise text for storage: line endings become `\n`, NUL is dropped, and
 * outer whitespace is trimmed. Internal formatting is preserved.
 */
export function normalizeMemoryText(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
}

/** Normalise text for exact-duplicate comparison: case, width and whitespace. */
export function normalizeForCompare(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Find an exact or near duplicate of `text` in `existing`.
 *
 * Exact comparison normalises width, case and whitespace. Near comparison uses
 * the Jaccard similarity of the same tokens recall uses, with a 0.8 threshold.
 * The caller is expected to report the result, not merge silently.
 */
export function findDuplicate(
  text: string,
  existing: readonly { id: string; text: string }[],
  threshold = NEAR_DUPLICATE_THRESHOLD,
): DuplicateInfo | null {
  const needle = normalizeForCompare(text);
  if (!needle) return null;
  const needleTokens = new Set(tokenize(text));
  let best: DuplicateInfo | null = null;
  for (const entry of existing) {
    if (normalizeForCompare(entry.text) === needle) {
      return { id: entry.id, kind: "exact", similarity: 1 };
    }
    const similarity = jaccard(needleTokens, new Set(tokenize(entry.text)));
    if (similarity >= threshold && (!best || similarity > best.similarity)) {
      best = { id: entry.id, kind: "near", similarity: Math.round(similarity * 1000) / 1000 };
    }
  }
  return best;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (!left.size && !right.size) return 1;
  let intersection = 0;
  for (const value of left) {
    if (right.has(value)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 1 : intersection / union;
}

/** The local memory store. Call `load()` once before reading. */
export class MemoryStore {
  private readonly fs: FsShim;
  private readonly dir: string;
  private readonly limits: MemoryLimits;
  private readonly historyLimit: number;
  private readonly now: () => number;
  private readonly ensureDir: ((path: string) => void) | undefined;

  private user = "";
  private memory = "";
  private facts: MemoryFact[] = [];
  private archived: MemoryFact[] = [];
  private documents: MemoryDocument[] = [];
  private candidates: MemoryCandidate[] = [];
  private revisions: MemoryRevision[] = [];
  private sequence = 0;

  /** Paths of corrupt JSON files that were moved aside during the last load. */
  readonly corruptBackups: string[] = [];

  constructor(fs: FsShim, dir: string, options: MemoryStoreOptions = {}) {
    this.fs = fs;
    this.dir = dir;
    this.limits = { ...DEFAULT_MEMORY_LIMITS, ...(options.limits ?? {}) };
    this.historyLimit = Math.max(1, Math.floor(options.historyLimit ?? DEFAULT_HISTORY_LIMIT));
    this.now = options.now ?? (() => Date.now());
    this.ensureDir = options.ensureDir;
  }

  /** Last corrupt-file backup path, or null. Convenience for a status line. */
  get corruptBackup(): string | null {
    return this.corruptBackups[0] ?? null;
  }

  /** Read every file. Missing files mean empty memory, not an error. */
  load(): void {
    this.corruptBackups.length = 0;
    this.user = this.readRuntime(USER_FILE);
    this.memory = this.readRuntime(MEMORY_FILE);
    this.facts = [];
    this.archived = [];
    this.documents = [];
    this.candidates = [];
    this.revisions = [];
    this.sequence = 0;
    const nowIso = this.isoNow();

    const factsFile = this.readJson<Partial<FactsFile>>(FACTS_FILE);
    if (factsFile && Array.isArray(factsFile.facts)) {
      const seen = new Set<string>();
      for (const entry of factsFile.facts) {
        const fact = normalizeFact(entry, nowIso);
        if (!fact || seen.has(fact.id)) continue;
        seen.add(fact.id);
        this.facts.push(fact);
      }
      if (Array.isArray(factsFile.archived)) {
        const archivedSeen = new Set<string>();
        for (const entry of factsFile.archived) {
          const fact = normalizeFact(entry, nowIso);
          if (!fact || archivedSeen.has(fact.id)) continue;
          archivedSeen.add(fact.id);
          this.archived.push(fact);
        }
      }
    }

    const documentsFile = this.readJson<Partial<DocumentsFile>>(DOCUMENTS_FILE);
    if (documentsFile && Array.isArray(documentsFile.documents)) {
      const seen = new Set<string>();
      for (const entry of documentsFile.documents) {
        const document = normalizeDocument(entry, nowIso);
        if (!document || seen.has(document.id)) continue;
        seen.add(document.id);
        this.documents.push(document);
      }
    }

    const candidatesFile = this.readJson<Partial<CandidatesFile>>(CANDIDATES_FILE);
    if (candidatesFile && Array.isArray(candidatesFile.candidates)) {
      const seen = new Set<string>();
      for (const entry of candidatesFile.candidates) {
        const candidate = normalizeCandidate(entry);
        if (!candidate || seen.has(candidate.id)) continue;
        seen.add(candidate.id);
        this.candidates.push(candidate);
      }
    }

    const historyFile = this.readJson<Partial<HistoryFile>>(HISTORY_FILE);
    if (historyFile && Array.isArray(historyFile.revisions)) {
      const revisions: MemoryRevision[] = [];
      for (const entry of historyFile.revisions) {
        const revision = normalizeRevision(entry);
        if (revision) revisions.push(revision);
        if (revisions.length >= this.historyLimit) break;
      }
      this.revisions = revisions;
    }
  }

  /** Current hot memory, as a copy. */
  runtime(): RuntimeMemory {
    return { user: this.user, memory: this.memory };
  }

  /**
   * Replace one runtime file. Character limits apply to the normalised text;
   * a refused write changes nothing. Returns `changed: false` for a no-op.
   */
  setRuntime(scope: RuntimeScope, text: string): SetRuntimeResult {
    if (scope !== "user" && scope !== "memory") {
      return this.fail("invalid", "运行时作用域必须是 user 或 memory。");
    }
    const normalized = normalizeMemoryText(text);
    const findings = findSecrets(normalized);
    if (findings.length) return this.fail("secret", SECRET_MESSAGE, { findings });
    const limit = scope === "user" ? this.limits.userChars : this.limits.memoryChars;
    if (normalized.length > limit) {
      return this.fail("limit", `运行时记忆超过 ${limit} 字符上限（当前 ${normalized.length}）。`);
    }
    const previous = scope === "user" ? this.user : this.memory;
    if (previous === normalized) {
      return { ok: true, changed: false, runtime: this.runtime(), revision: null };
    }
    try {
      this.writeText(scope === "user" ? USER_FILE : MEMORY_FILE, normalized);
    } catch (error) {
      return this.fail("io", "运行时记忆写入失败：" + describeError(error));
    }
    if (scope === "user") this.user = normalized;
    else this.memory = normalized;
    const revision = this.pushRevision();
    return { ok: true, changed: true, runtime: this.runtime(), revision };
  }

  /** Active facts, optionally filtered by a token/substring query. */
  listFacts(query?: string): MemoryFact[] {
    const facts = this.facts.map(cloneFact);
    const needle = (query ?? "").trim();
    if (!needle) return facts;
    const terms = tokenize(needle);
    const normalizedNeedle = normalizeForCompare(needle);
    return facts.filter((fact) => {
      const haystack = normalizeForCompare(
        [fact.text, fact.scope, fact.source, ...fact.tags].join(" "),
      );
      if (normalizedNeedle && haystack.includes(normalizedNeedle)) return true;
      return terms.length > 0 && terms.every((term) => haystack.includes(term));
    });
  }

  /** Facts that were archived instead of deleted. */
  listArchivedFacts(): MemoryFact[] {
    return this.archived.map(cloneFact);
  }

  /** Registered source documents, newest registration last. */
  listDocuments(): MemoryDocument[] {
    return this.documents.map(cloneDocument);
  }

  /** Candidates, optionally filtered by status. */
  listCandidates(status?: CandidateStatus): MemoryCandidate[] {
    const candidates = status
      ? this.candidates.filter((candidate) => candidate.status === status)
      : this.candidates;
    return candidates.map(cloneCandidate);
  }

  /** Add a fact. Refuses secrets, capacity overflow and duplicates by default. */
  addFact(input: AddFactInput): AddFactResult {
    const text = normalizeMemoryText(input.text);
    if (!text) return this.fail("empty", "事实内容不能为空。");
    const scope = input.scope ?? "project";
    if (!isScope(scope)) return this.fail("invalid", "事实作用域不合法。");
    const importance = input.importance ?? "normal";
    if (!isImportance(importance)) return this.fail("invalid", "事实重要度不合法。");
    const findings = findSecrets(text);
    if (findings.length) return this.fail("secret", SECRET_MESSAGE, { findings });
    if (this.facts.length >= this.limits.maxFacts) {
      return this.fail(
        "limit",
        `事实数量已达上限（${this.limits.maxFacts}）；请先归档或删除。`,
      );
    }
    const duplicate = findDuplicate(
      text,
      this.facts.filter((fact) => fact.scope === scope),
    );
    if (duplicate && !input.allowDuplicate) {
      return this.fail("duplicate", "已存在相同或高度相似的事实。", { duplicate });
    }
    const at = this.isoNow();
    const fact: MemoryFact = {
      id: this.makeId("fact", text),
      text,
      scope,
      tags: normalizeTags(input.tags),
      source: cleanOneLine(input.source),
      importance,
      createdAt: at,
      updatedAt: at,
    };
    this.facts.push(fact);
    try {
      this.saveFacts();
    } catch (error) {
      this.facts.pop();
      return this.fail("io", "事实写入失败：" + describeError(error));
    }
    return { ok: true, fact: cloneFact(fact), duplicate };
  }

  /** Edit one fact in place; the id and createdAt are preserved. */
  updateFact(id: string, patch: FactPatch): UpdateFactResult {
    const index = this.facts.findIndex((fact) => fact.id === id);
    if (index < 0) return this.fail("missing", "找不到这条事实。");
    const current = this.facts[index];
    const text = patch.text === undefined ? current.text : normalizeMemoryText(patch.text);
    if (!text) return this.fail("empty", "事实内容不能为空。");
    const scope = patch.scope ?? current.scope;
    if (!isScope(scope)) return this.fail("invalid", "事实作用域不合法。");
    const importance = patch.importance ?? current.importance;
    if (!isImportance(importance)) return this.fail("invalid", "事实重要度不合法。");
    const findings = findSecrets(text);
    if (findings.length) return this.fail("secret", SECRET_MESSAGE, { findings });
    const duplicate = findDuplicate(
      text,
      this.facts.filter((fact, factIndex) => factIndex !== index && fact.scope === scope),
    );
    if (duplicate && !patch.allowDuplicate) {
      return this.fail("duplicate", "已存在相同或高度相似的事实。", { duplicate });
    }
    const updated: MemoryFact = {
      ...current,
      text,
      scope,
      tags: patch.tags === undefined ? current.tags : normalizeTags(patch.tags),
      source: patch.source === undefined ? current.source : cleanOneLine(patch.source),
      importance,
      updatedAt: this.isoNow(),
    };
    this.facts[index] = updated;
    try {
      this.saveFacts();
    } catch (error) {
      this.facts[index] = current;
      return this.fail("io", "事实写入失败：" + describeError(error));
    }
    return { ok: true, fact: cloneFact(updated), duplicate };
  }

  /** Permanently remove one fact. */
  removeFact(id: string): boolean {
    const index = this.facts.findIndex((fact) => fact.id === id);
    if (index < 0) return false;
    const removed = this.facts[index];
    this.facts.splice(index, 1);
    try {
      this.saveFacts();
    } catch {
      this.facts.splice(index, 0, removed);
      return false;
    }
    return true;
  }

  /** Move one fact out of the active list without destroying it. */
  archiveFact(id: string): boolean {
    const index = this.facts.findIndex((fact) => fact.id === id);
    if (index < 0) return false;
    const [fact] = this.facts.splice(index, 1);
    this.archived = [fact, ...this.archived];
    try {
      this.saveFacts();
    } catch {
      this.archived = this.archived.filter((entry) => entry.id !== id);
      this.facts.splice(index, 0, fact);
      return false;
    }
    return true;
  }

  /** Register a vault note as a source document. Paths are unique. */
  addDocument(input: AddDocumentInput): AddDocumentResult {
    const path = cleanOneLine(input.path);
    if (!path) return this.fail("empty", "文档路径不能为空。");
    if (this.documents.length >= this.limits.maxDocuments) {
      return this.fail(
        "limit",
        `文档数量已达上限（${this.limits.maxDocuments}）；请先删除。`,
      );
    }
    const existing = this.documents.find(
      (document) => normalizeDocumentPath(document.path) === normalizeDocumentPath(path),
    );
    const duplicate: DuplicateInfo | null = existing
      ? { id: existing.id, kind: "exact", similarity: 1 }
      : null;
    if (duplicate && !input.allowDuplicate) {
      return this.fail("duplicate", "这个文档已经登记过。", { duplicate });
    }
    const at = this.isoNow();
    const document: MemoryDocument = {
      id: this.makeId("doc", path),
      path,
      title: cleanOneLine(input.title) || basename(path),
      description: normalizeMemoryText(input.description ?? ""),
      tags: normalizeTags(input.tags),
      createdAt: at,
      updatedAt: at,
    };
    this.documents.push(document);
    try {
      this.saveDocuments();
    } catch (error) {
      this.documents.pop();
      return this.fail("io", "文档写入失败：" + describeError(error));
    }
    return { ok: true, document: cloneDocument(document), duplicate };
  }

  /** Remove one document registration (the note itself is untouched). */
  removeDocument(id: string): boolean {
    const index = this.documents.findIndex((document) => document.id === id);
    if (index < 0) return false;
    const removed = this.documents[index];
    this.documents.splice(index, 1);
    try {
      this.saveDocuments();
    } catch {
      this.documents.splice(index, 0, removed);
      return false;
    }
    return true;
  }

  /** Queue a memory candidate for explicit approval. */
  stageCandidate(input: StageCandidateInput): StageCandidateResult {
    const text = normalizeMemoryText(input.text);
    if (!text) return this.fail("empty", "候选内容不能为空。");
    const scope = input.scope ?? "project";
    if (!isScope(scope)) return this.fail("invalid", "候选作用域不合法。");
    const findings = findSecrets(text);
    if (findings.length) return this.fail("secret", SECRET_MESSAGE, { findings });
    const pendingCandidates = this.candidates.filter((candidate) => candidate.status === "pending").length;
    if (pendingCandidates >= this.limits.maxCandidates) {
      return this.fail(
        "limit",
        `待处理候选已达上限（${this.limits.maxCandidates}）；请先保存或丢弃旧候选。`,
      );
    }
    const duplicate = this.findCandidateDuplicate(text, scope);
    if (duplicate && !input.allowDuplicate) {
      return this.fail("duplicate", "已存在相同或高度相似的事实/候选。", { duplicate });
    }
    const candidate: MemoryCandidate = {
      id: this.makeId("cand", text),
      text,
      scope,
      tags: normalizeTags(input.tags),
      source: cleanOneLine(input.source),
      createdAt: this.isoNow(),
      status: "pending",
    };
    this.candidates.unshift(candidate);
    try {
      this.saveCandidates();
    } catch (error) {
      this.candidates.shift();
      return this.fail("io", "候选写入失败：" + describeError(error));
    }
    return { ok: true, candidate: cloneCandidate(candidate), duplicate };
  }

  /**
   * Approve one pending candidate.
   *
   * `user` writes to USER.md, `project` writes to MEMORY.md, and
   * `fact` / `document` become a fact. The returned receipt records what was
   * written so the UI can show it without re-reading the files.
   */
  approveCandidate(id: string, options: ApproveCandidateOptions = {}): ApproveCandidateResult {
    const index = this.candidates.findIndex((candidate) => candidate.id === id);
    if (index < 0) return this.fail("missing", "找不到这条候选。");
    const candidate = this.candidates[index];
    if (candidate.status !== "pending") return this.fail("state", "这条候选已经处理过。");
    const findings = findSecrets(candidate.text);
    if (findings.length) return this.fail("secret", SECRET_MESSAGE, { findings });

    const target = approvalTarget(candidate.scope);
    let fact: MemoryFact | null = null;
    let charsBefore = 0;
    let charsAfter = 0;
    let appended = false;

    if (target === "fact") {
      const result = this.addFact({
        text: candidate.text,
        scope: candidate.scope,
        tags: candidate.tags,
        source: candidate.source,
        importance: "normal",
        allowDuplicate: options.allowDuplicate ?? false,
      });
      if (!result.ok) return result;
      fact = result.fact;
    } else {
      const scope: RuntimeScope = target;
      const current = scope === "user" ? this.user : this.memory;
      charsBefore = current.length;
      const alreadyPresent = normalizeForCompare(current).includes(
        normalizeForCompare(candidate.text),
      );
      const line = "- " + candidate.text.replace(/\s*\n\s*/g, " ").trim();
      const next = alreadyPresent ? current : current ? current + "\n" + line : line;
      const limit = scope === "user" ? this.limits.userChars : this.limits.memoryChars;
      if (next.length > limit) {
        return this.fail("limit", `写入运行时记忆会超过 ${limit} 字符上限。`);
      }
      if (!alreadyPresent) {
        try {
          this.writeText(scope === "user" ? USER_FILE : MEMORY_FILE, next);
        } catch (error) {
          return this.fail("io", "运行时记忆写入失败：" + describeError(error));
        }
        if (scope === "user") this.user = next;
        else this.memory = next;
        this.pushRevision();
        appended = true;
      }
      charsAfter = next.length;
    }

    const saved: MemoryCandidate = { ...candidate, status: "saved" };
    this.candidates[index] = saved;
    try {
      this.saveCandidates();
    } catch (error) {
      return this.fail("io", "候选状态写入失败：" + describeError(error));
    }
    return {
      ok: true,
      receipt: {
        candidateId: candidate.id,
        target,
        factId: fact?.id ?? null,
        charsBefore,
        charsAfter,
        appended,
      },
      candidate: cloneCandidate(saved),
      fact: fact ? cloneFact(fact) : null,
    };
  }

  /** Mark one pending candidate discarded. */
  discardCandidate(id: string): boolean {
    const index = this.candidates.findIndex((candidate) => candidate.id === id);
    if (index < 0) return false;
    const current = this.candidates[index];
    if (current.status !== "pending") return false;
    this.candidates[index] = { ...current, status: "discarded" };
    try {
      this.saveCandidates();
    } catch {
      this.candidates[index] = current;
      return false;
    }
    return true;
  }

  /** Current runtime revisions, newest first. */
  history(): MemoryRevision[] {
    return this.revisions.map((revision) => ({ ...revision }));
  }

  /** Byte/character usage for the status line and for capacity errors. */
  capacity(): MemoryCapacity {
    const user = runtimeCapacity(this.user, this.limits.userChars);
    const memory = runtimeCapacity(this.memory, this.limits.memoryChars);
    const factBytes = utf8Length(JSON.stringify({ facts: this.facts, archived: this.archived }));
    const documentBytes = utf8Length(JSON.stringify(this.documents));
    const candidateBytes = utf8Length(JSON.stringify(this.candidates));
    return {
      user,
      memory,
      facts: { count: this.facts.length, limit: this.limits.maxFacts, bytes: factBytes },
      documents: {
        count: this.documents.length,
        limit: this.limits.maxDocuments,
        bytes: documentBytes,
      },
      candidates: {
        // Capacity is about pending work: saved/discarded history does not
        // block new candidates.
        count: this.candidates.filter((candidate) => candidate.status === "pending").length,
        limit: this.limits.maxCandidates,
        bytes: candidateBytes,
      },
      totalBytes: user.bytes + memory.bytes + factBytes + documentBytes + candidateBytes,
    };
  }

  /** Everything a prompt or settings page needs, as copies. */
  snapshot(): MemorySnapshot {
    return {
      user: this.user,
      memory: this.memory,
      facts: this.facts.map(cloneFact),
      documents: this.documents.map(cloneDocument),
      candidates: this.candidates.map(cloneCandidate),
      archived: this.archived.map(cloneFact),
      capacity: this.capacity(),
    };
  }

  private findCandidateDuplicate(text: string, scope: MemoryScope): DuplicateInfo | null {
    const factDuplicate = findDuplicate(
      text,
      this.facts.filter((fact) => fact.scope === scope),
    );
    const candidateDuplicate = findDuplicate(
      text,
      this.candidates.filter(
        (candidate) => candidate.status === "pending" && candidate.scope === scope,
      ),
    );
    if (!factDuplicate) return candidateDuplicate;
    if (!candidateDuplicate) return factDuplicate;
    if (factDuplicate.kind === "exact") return factDuplicate;
    if (candidateDuplicate.kind === "exact") return candidateDuplicate;
    return factDuplicate.similarity >= candidateDuplicate.similarity
      ? factDuplicate
      : candidateDuplicate;
  }

  private readRuntime(file: string): string {
    const raw = this.fs.readFile(joinDir(this.dir, file));
    if (raw === null) return "";
    return raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  }

  private readJson<T>(file: string): T | null {
    const path = joinDir(this.dir, file);
    const outcome = readSnapshot<T>(this.fs, path);
    if (outcome.kind === "corrupt") {
      this.corruptBackups.push(outcome.backup || path);
      return null;
    }
    return outcome.kind === "ok" ? outcome.data : null;
  }

  private writeText(file: string, text: string): void {
    const path = joinDir(this.dir, file);
    const temp = path + ".tmp";
    this.fs.writeFile(temp, text);
    this.fs.rename(temp, path);
  }

  private saveFacts(): void {
    writeSnapshot(this.fs, joinDir(this.dir, FACTS_FILE), {
      version: 1,
      facts: this.facts,
      archived: this.archived,
    } satisfies FactsFile);
  }

  private saveDocuments(): void {
    writeSnapshot(this.fs, joinDir(this.dir, DOCUMENTS_FILE), {
      version: 1,
      documents: this.documents,
    } satisfies DocumentsFile);
  }

  private saveCandidates(): void {
    writeSnapshot(this.fs, joinDir(this.dir, CANDIDATES_FILE), {
      version: 1,
      candidates: this.candidates,
    } satisfies CandidatesFile);
  }

  private pushRevision(): MemoryRevision {
    const revision: MemoryRevision = {
      at: this.isoNow(),
      user: this.user,
      memory: this.memory,
    };
    this.revisions = [revision, ...this.revisions].slice(0, this.historyLimit);
    this.persistHistory();
    return revision;
  }

  private persistHistory(): void {
    try {
      this.ensureDir?.(joinDir(this.dir, "history"));
      writeSnapshot(this.fs, joinDir(this.dir, HISTORY_FILE), {
        version: 1,
        revisions: this.revisions,
      } satisfies HistoryFile);
    } catch {
      // History is optional: a read-only vault or a shim without mkdir keeps
      // the revisions in memory for this session.
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }

  private makeId(prefix: string, seed: string): string {
    this.sequence += 1;
    return `${prefix}-${hash32(`${seed}\u0000${this.now()}\u0000${this.sequence}`)}`;
  }

  private fail(
    code: MemoryFailureCode,
    message: string,
    extra: Pick<MemoryWriteFailure, "findings" | "duplicate"> = {},
  ): MemoryWriteFailure {
    return { ok: false, code, message, ...extra };
  }
}

function normalizeFact(value: unknown, fallbackAt: string): MemoryFact | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = cleanOneLine(record.id);
  const text = normalizeMemoryText(typeof record.text === "string" ? record.text : "");
  if (!id || !text) return null;
  return {
    id,
    text,
    scope: isScope(record.scope) ? record.scope : "project",
    tags: normalizeTags(record.tags),
    source: cleanOneLine(record.source),
    importance: isImportance(record.importance) ? record.importance : "normal",
    createdAt: cleanIso(record.createdAt, fallbackAt),
    updatedAt: cleanIso(record.updatedAt, fallbackAt),
  };
}

function normalizeDocument(value: unknown, fallbackAt: string): MemoryDocument | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = cleanOneLine(record.id);
  const path = cleanOneLine(record.path);
  if (!id || !path) return null;
  return {
    id,
    path,
    title: cleanOneLine(record.title) || basename(path),
    description: normalizeMemoryText(
      typeof record.description === "string" ? record.description : "",
    ),
    tags: normalizeTags(record.tags),
    createdAt: cleanIso(record.createdAt, fallbackAt),
    updatedAt: cleanIso(record.updatedAt, fallbackAt),
  };
}

function normalizeCandidate(value: unknown): MemoryCandidate | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = cleanOneLine(record.id);
  const text = normalizeMemoryText(typeof record.text === "string" ? record.text : "");
  if (!id || !text) return null;
  const status: CandidateStatus =
    record.status === "saved" || record.status === "discarded" ? record.status : "pending";
  return {
    id,
    text,
    scope: isScope(record.scope) ? record.scope : "project",
    tags: normalizeTags(record.tags),
    source: cleanOneLine(record.source),
    createdAt: cleanOneLine(record.createdAt) || new Date(0).toISOString(),
    status,
  };
}

function normalizeRevision(value: unknown): MemoryRevision | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const at = cleanOneLine(record.at);
  if (!at) return null;
  return {
    at,
    user: typeof record.user === "string" ? normalizeMemoryText(record.user) : "",
    memory: typeof record.memory === "string" ? normalizeMemoryText(record.memory) : "",
  };
}

function approvalTarget(scope: MemoryScope): ApprovalTarget {
  if (scope === "user") return "user";
  if (scope === "project") return "memory";
  return "fact";
}

function runtimeCapacity(text: string, limit: number): RuntimeCapacity {
  const chars = text.length;
  return {
    chars,
    limit,
    ratio: limit > 0 ? chars / limit : 0,
    bytes: utf8Length(text),
  };
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) bytes += 1;
    else if (codePoint <= 0x7ff) bytes += 2;
    else if (codePoint <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

function normalizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const tag = cleanOneLine(entry);
    if (!tag) continue;
    const key = tag.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= 32) break;
  }
  return tags;
}

function cleanOneLine(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function cleanIso(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function normalizeDocumentPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function basename(path: string): string {
  const file = path.replace(/\\/g, "/").split("/").pop() ?? path;
  return file.replace(/\.[^./]+$/, "") || file;
}

function joinDir(dir: string, relative: string): string {
  const base = dir.replace(/[\\/]+$/, "");
  const child = relative.replace(/^[\\/]+/, "");
  return base ? `${base}/${child}` : child;
}

function cloneFact(fact: MemoryFact): MemoryFact {
  return { ...fact, tags: [...fact.tags] };
}

function cloneDocument(document: MemoryDocument): MemoryDocument {
  return { ...document, tags: [...document.tags] };
}

function cloneCandidate(candidate: MemoryCandidate): MemoryCandidate {
  return { ...candidate, tags: [...candidate.tags] };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const SCOPES: readonly MemoryScope[] = ["user", "project", "fact", "document"];
const IMPORTANCES: readonly MemoryImportance[] = ["critical", "normal", "low"];

function isScope(value: unknown): value is MemoryScope {
  return typeof value === "string" && (SCOPES as readonly string[]).includes(value);
}

function isImportance(value: unknown): value is MemoryImportance {
  return typeof value === "string" && (IMPORTANCES as readonly string[]).includes(value);
}
