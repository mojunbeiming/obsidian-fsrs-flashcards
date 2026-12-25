/**
 * User-defined domains, persisted next to the review log.
 *
 * A missing file is not an error: the first load derives a domain from the deck
 * tree that already exists, so the feature works before anyone edits anything.
 * A corrupt file is moved aside rather than overwritten.
 */
import {
  deriveDomainFromDecks,
  normalizeDomain,
  uniqueDomainId,
  validateDomain,
  type DomainSpec,
} from "../sdk/src/domains";
import { readSnapshot, writeSnapshot, type FsShim } from "../sdk/src/persist";

export interface DomainFile {
  version: 1;
  activeId: string;
  domains: DomainSpec[];
}

const FILE = "domains.json";

export class DomainStore {
  private value: DomainFile = { version: 1, activeId: "", domains: [] };
  private readonly fs: FsShim;
  private readonly dir: string;
  private readonly decks: () => string[];
  corruptBackup: string | null = null;

  constructor(fs: FsShim, dir: string, decks: () => string[]) {
    this.fs = fs;
    this.dir = dir;
    this.decks = decks;
  }

  get path(): string {
    const separator = this.dir.endsWith("/") || this.dir.endsWith("\\") ? "" : "/";
    return this.dir + separator + FILE;
  }

  get file(): DomainFile {
    return this.value;
  }

  list(): DomainSpec[] {
    return this.value.domains;
  }

  active(): DomainSpec | null {
    return this.value.domains.find((domain) => domain.id === this.value.activeId) ?? null;
  }

  load(): void {
    const outcome = readSnapshot<Partial<DomainFile>>(this.fs, this.path);
    if (outcome.kind === "corrupt") this.corruptBackup = outcome.backup || null;
    if (outcome.kind === "ok" && outcome.data) {
      const raw = outcome.data;
      const domains: DomainSpec[] = [];
      if (Array.isArray(raw.domains)) {
        for (const entry of raw.domains) {
          if (!entry || typeof entry !== "object") continue;
          const domain = normalizeDomain(entry as DomainSpec);
          if (validateDomain(domain).length === 0) domains.push(domain);
        }
      }
      if (domains.length) {
        const activeId = typeof raw.activeId === "string" && domains.some((domain) => domain.id === raw.activeId)
          ? raw.activeId
          : domains[0].id;
        this.value = { version: 1, activeId, domains };
        return;
      }
      // The file exists but holds no valid domain. That is a deliberate empty
      // state (for example after deleting the last one), not a missing file:
      // re-deriving here would silently bring a deleted domain back.
      this.value = { version: 1, activeId: "", domains: [] };
      return;
    }
    // Derive in memory only. Loading is not a user action: writing here made a
    // read-only vault fail at startup and left a domains.json behind even with
    // game mode off. The first edit (or the explicit "generate from decks"
    // action) persists it.
    this.derive(false);
  }

  /** Build a domain from the decks that currently exist. */
  derive(persist = true): void {
    const decks = [...new Set(this.decks().map((deck) => deck.trim()).filter(Boolean))].sort();
    if (!decks.length) {
      this.value = { version: 1, activeId: "", domains: [] };
      if (persist) this.saveFile();
      return;
    }
    const derived = deriveDomainFromDecks(decks);
    this.value = { version: 1, activeId: derived.id, domains: [derived] };
    if (persist) this.saveFile();
  }

  setActive(id: string): void {
    if (!this.value.domains.some((domain) => domain.id === id)) return;
    this.value.activeId = id;
    this.saveFile();
  }

  /** Insert or replace one domain; returns validation problems when refused. */
  save(input: DomainSpec): string[] {
    const domain = normalizeDomain(input);
    const problems = validateDomain(domain);
    if (problems.length) return problems;
    const index = this.value.domains.findIndex((entry) => entry.id === domain.id);
    if (index >= 0) this.value.domains[index] = domain;
    else this.value.domains.push(domain);
    if (!this.value.domains.some((entry) => entry.id === this.value.activeId)) this.value.activeId = domain.id;
    this.saveFile();
    return [];
  }

  add(name: string, decks?: readonly string[]): DomainSpec {
    const id = uniqueDomainId(this.value.domains, name);
    const pool = decks ?? this.decks();
    const derived = deriveDomainFromDecks(pool, name);
    const domain: DomainSpec = { ...derived, id, name };
    this.value.domains.push(domain);
    this.value.activeId = domain.id;
    this.saveFile();
    return domain;
  }

  remove(id: string): void {
    const remaining = this.value.domains.filter((domain) => domain.id !== id);
    this.value.domains = remaining;
    if (this.value.activeId === id) this.value.activeId = remaining[0]?.id ?? "";
    this.saveFile();
  }

  private saveFile(): void {
    writeSnapshot(this.fs, this.path, this.value);
  }
}
