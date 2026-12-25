/**
 * The phone-facing API, backed by the same store the desktop study pane uses.
 *
 * There is no second scheduler and no copy of the card data here: a request
 * lands on plugin.answerCard, which re-reads the card, grades it, appends to
 * reviews.jsonl and refreshes the status bar. That is the whole reason this
 * feature is a plugin service rather than a separate app -- the phone cannot
 * fall behind a merge protocol if it never has its own state.
 *
 * Rendering is the one place that borrows from the desktop pane: cards are
 * rendered through Obsidian's MarkdownRenderer, then scrubbed and rewritten so
 * the result can travel as an HTML string.
 */

import { Component, TFile, type App } from "obsidian";
import { answerBodyText, correctAnswerText } from "../answerFace";
import {
  DEFAULT_RATIO_RULE,
  answerRuleFrom,
  judge,
  ratingForResult,
  ratioRuleFor,
  type AnswerRule,
  type Response as AnswerResponse,
} from "../question";
import {
  daySeries,
  forecastDue,
  heatmapWeeks,
  stabilityHistogram,
  statusBuckets,
} from "../../sdk/src/chart";
import { accuracyOf, streakDays, type GameReview } from "../../sdk/src/game";
import type { DomainNode } from "../../sdk/src/domain";
import { DEFAULT_WRONG_OPTIONS, wrongCards, type WrongEntry } from "../wrong";
import { cardListQueue, pruneList as pruneCardList } from "../cardLists";
import { readSnapshot, writeSnapshot } from "../../sdk/src/persist";
import {
  DEFAULT_PACK_CARDS,
  assetPathsOfPack,
  estimatePackBytes,
  packIdOf,
  type WebPack,
  type WebPackCard,
  type WebPackRequest,
} from "./pack";
import {
  MAX_OFFLINE_BYTES,
  asOfflineLimit,
  base64Of,
  dataUrlOf,
  inlinePackAssets,
} from "./offline";
import {
  EMPTY_LEDGER,
  ledgerHas,
  ledgerSet,
  parseLedger,
  sortByTime,
  type LedgerFile,
  type SyncReviewEvent,
  type SyncSkipped,
  type SyncTaskEvent,
  type WebSyncResult,
} from "./sync";
import { renderMarkdown } from "../render";
import { parseExplanation } from "../explanation";
import type FlashcardsPlugin from "../main";
import { buildQueue, type QueuePlan } from "../../sdk/src/queue";
import { dayOfInstant } from "../../sdk/src/clock";
import { daySalt } from "../../sdk/src/sort";
import {
  getApi,
  PLUGIN_IDS,
  TODO_API_VERSION,
  type TodoApi,
  type TodoPriority,
  type TodoTaskGroups,
  type TodoTaskSpec,
  type TodoTaskSummary,
} from "../../sdk/src/api";
import type { Card, CardContent } from "../../sdk/src/types";
import type { AiBackend, AiImage } from "../../sdk/src/ai";
import { classifyError, type AiRunError } from "../../sdk/src/ai/aiErrors";
import type { GameSnapshot } from "../gameRuntime";
import type { Rating } from "../../sdk/src/fsrs";
import { RingLog } from "./log";
import { buildRecap, type RecapReview } from "./recap";
import { aiBackendFor, hostGate } from "../aiBridge";
import { ownAiBackend } from "../aiOwn";
import { authHeaderFor, providerById } from "../../sdk/src/aiProviders";
import {
  EventCache,
  WebError,
  asListOrder,
  asListPractice,
  asListScope,
  type WebAnswerInput,
  type WebAnswerResult,
  type WebApi,
  type WebAsset,
  type WebBlankField,
  type WebCardSummary,
  type WebCardView,
  type WebDashboard,
  type WebDayPoint,
  type WebDeckCount,
  type WebDeckProgress,
  type WebStats,
  type WebTaskInput,
  type WebWrong,
  type WebWrongEntry,
  type WebGradeResult,
  type WebJudgeItem,
  type WebQueue,
  type WebReveal,
  type WebExplBlock,
  type WebState,
  type WebTask,
  type WebTasks,
  type WebToggleResult,
  type WebAiChatInput,
  type WebAiChatResult,
  type WebAiKeyInput,
  type WebAiKeyResult,
  type WebAiProbe,
  type WebAiStatus,
  type WebCardListItem,
  type WebCardQuery,
  type WebCardsPage,
  type OfflineImage,
  type OfflineSnapshot,
  type WebListDetail,
  type WebListInput,
  type WebListPatch,
  type WebListPruneResult,
  type WebListSummary,
  type WebLogInput,
  type WebLogQuery,
  type WebLogs,
  type WebRecap,
  type WebRecentEntry,
} from "./protocol";

const AUTO_TEXT_KINDS = new Set(["choice", "truefalse", "blank", "short"]);

/**
 * The AI actions the phone page offers.
 *
 * Every one of them is a prompt template over data that is already here: the
 * card, its answer, the day's numbers. The host owns the model and the key, so
 * this list is also the entire capability surface of the web helper -- there is
 * no free-form "ask anything" box, because a phone page that forwards arbitrary
 * prompts is a proxy for someone else's quota.
 */
const AI_ACTIONS = [
  { id: "explain", label: "解释这道题", hint: "把考点讲清楚，三句话以内" },
  { id: "mistake", label: "我为什么选错", hint: "指出最容易混的那一步" },
  { id: "hook", label: "记忆钩子", hint: "给一个记得住的口诀" },
  { id: "similar", label: "出 3 道同类题", hint: "同考点，换数字" },
  { id: "recap", label: "今日复盘", hint: "根据今天的记录给下一步" },
  { id: "plan", label: "任务拆解", hint: "把一条任务拆成可执行步骤" },
] as const;

/** Per-day request budget; small enough that a stuck loop cannot drain a key. */
const AI_DAILY_LIMIT = 200;
/** One model answer per (action, card, day) for ten minutes. */
const AI_CACHE_MS = 10 * 60_000;
const AI_MAX_TOKENS = 2000;
// Reasoning models (deepseek-flash among them) spend output tokens on
// `reasoning_content` before they write any `content`; a small ceiling returns
// an otherwise successful reply with an empty text and reads as a failure.
const AI_CHAT_MAX_TOKENS = 4096;
const AI_PROBE_MAX_TOKENS = 256;
const AI_CACHE_MAX = 40;
/** Long enough for a follow-up and its correction, short enough to stay cheap. */
const AI_HISTORY_MAX = 12;
const AI_MESSAGE_MAX = 4000;
const AI_IMAGE_MAX_BYTES = 3_500_000;

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  webm: "video/webm",
  mp4: "video/mp4",
};

const ASSET_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp|mp3|wav|ogg|m4a|webm|mp4)$/i;

/** How a picture that cannot be reached from the vault is marked up for the phone. */
const UNAVAILABLE_IMAGE = "（图片不可用）";

function assetUrl(path: string): string {
  return "/api/asset?path=" + encodeURIComponent(path);
}

/** HTML to plain text, for prompts and previews. Not a sanitiser. */
function stripHtml(html: string): string {
  return String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** One sentence out of an unknown thrown value. */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? "未知错误");
}

function emptyGroups(): TodoTaskGroups {
  return { overdue: [], today: [], upcoming: [], later: [], done: [] };
}

/** Strip the Markdown a card carries into something readable in one line. */
function plainPreview(markdown: string): string {
  return markdown
    .replace(/!\[\[[^\]]*\]\]/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/[*`~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function preview(text: string, limit = 90): string {
  let flat = plainPreview(text);
  // The desktop writes "⏱20s｜牌组｜题面" into a card's preview field; only the
  // question itself belongs on a phone screen.
  for (let pass = 0; pass < 2 && flat; pass += 1) {
    flat = flat
      .replace(/^[⏱⏲]?\s*\d+(?:\.\d+)?\s*(?:s|秒|min|分钟)?\s*[｜|]\s*/, "")
      .replace(/^[^｜|]{1,10}[｜|]\s*/, "")
      .trim();
  }
  return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat;
}

function toWebTask(task: TodoTaskSummary, group: WebTask["group"]): WebTask {
  return {
    id: task.id,
    description: task.description,
    due: task.due,
    scheduled: task.scheduled,
    priority: task.priority,
    recurrence: task.recurrence,
    tags: task.tags,
    done: task.done,
    doneToday: task.doneToday,
    cancelled: task.cancelled,
    group,
    depth: task.depth ?? 0,
    parentId: task.parentId ?? null,
    file: task.file ?? "",
    line: task.line ?? 0,
  };
}

function groupsOf(tasks: TodoTaskGroups): WebTasks {
  return {
    available: true,
    groups: {
      overdue: tasks.overdue.map((task) => toWebTask(task, "overdue")),
      today: tasks.today.map((task) => toWebTask(task, "today")),
      upcoming: tasks.upcoming.map((task) => toWebTask(task, "upcoming")),
      later: tasks.later.map((task) => toWebTask(task, "later")),
      done: tasks.done.map((task) => toWebTask(task, "done")),
    },
  };
}

function findTask(groups: TodoTaskGroups, id: string): { task: TodoTaskSummary; group: WebTask["group"] } | null {
  const names: WebTask["group"][] = ["overdue", "today", "upcoming", "later", "done"];
  for (const group of names) {
    const found = groups[group].find((task) => task.id === id);
    if (found) return { task: found, group };
  }
  return null;
}

function isComplete(task: TodoTaskSummary): boolean {
  return task.done || task.doneToday;
}

/** Scrub rendered Markdown down to the tags a phone needs and cannot abuse. */
function scrub(root: HTMLElement): void {
  root.querySelectorAll("script, style, iframe, object, embed, link, meta, form, input, button, textarea, select, video, audio, source, track, svg, canvas").forEach((node) => node.remove());
  root.querySelectorAll("*").forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "style" || name === "id" || name === "srcdoc" || name === "contenteditable") {
        element.removeAttribute(attribute.name);
      }
      const value = attribute.value.trim().toLowerCase();
      if ((name === "href" || name === "src" || name === "xlink:href") && value.startsWith("javascript:")) {
        element.removeAttribute(attribute.name);
      }
    }
  });
  root.querySelectorAll("a").forEach((anchor) => {
    // The phone cannot open a vault note, and a dead app:// link is worse than
    // plain text. Keep the words, drop the destination.
    anchor.removeAttribute("href");
    anchor.removeAttribute("target");
  });
}

/** Split a rendered text node around cloze markers, keeping the rest intact. */
function replaceSlots(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) nodes.push(node as Text);
  }
  const pattern = /\u27E6(\d+)\u27E7/g;
  for (const node of nodes) {
    const text = node.data;
    pattern.lastIndex = 0;
    if (!pattern.test(text)) continue;
    pattern.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let last = 0;
    let match: RegExpExecArray | null = pattern.exec(text);
    while (match) {
      if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
      const span = document.createElement("span");
      span.className = "sfc-slot";
      span.dataset.slot = match[1];
      fragment.appendChild(span);
      last = match.index + match[0].length;
      match = pattern.exec(text);
    }
    if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(fragment, node);
  }
}

export class LanWebService implements WebApi {
  private readonly component = new Component();
  private readonly answers = new EventCache<WebAnswerResult>();
  private readonly toggles = new EventCache<WebToggleResult>();
  /** The sync ledger, loaded on first use and written after every batch. */
  private ledgerCache: LedgerFile | null = null;
  /** The LAN ring log: server errors plus whatever the phone posts back. */
  readonly log = new RingLog();
  /** Today's recap, computed once per day per device session. */
  private readonly recapCache = new Map<string, WebRecap>();
  /** Model answers already paid for, keyed by action + card + day. */
  private readonly aiCache = new Map<string, { text: string; at: number }>();
  private aiUsage = { day: "", used: 0 };
  /** The last real completion, not the last configuration edit. */
  private aiProbeRecord: WebAiProbe | null = null;

  constructor(private readonly plugin: FlashcardsPlugin) {
    this.component.load();
  }

  dispose(): void {
    this.component.unload();
  }

  private get app(): App {
    return this.plugin.app;
  }

  private get store() {
    return this.plugin.store;
  }

  private deckFilter(deck: string): string[] {
    const raw = deck.trim() || this.store.settings.deckFilter.trim();
    return raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : [];
  }

  private plan(deck: string): QueuePlan {
    const settings = this.store.settings;
    const now = Date.now();
    const day = dayOfInstant(now);
    return buildQueue({
      cards: this.store.allCards,
      reviews: this.store.reviewEntries,
      options: {
        day,
        now,
        newLimit: settings.gameMode ? this.plugin.game.newPerDay() : settings.newPerDay,
        reviewLimit: settings.reviewsPerDay,
        decks: this.deckFilter(deck),
        sorter: { newOrder: settings.newCardOrder, reviewOrder: settings.reviewCardOrder, salt: daySalt(day) },
        answeredToday: this.store.stillNewToday(day),
      },
    });
  }

  private deckCounts(now: number): WebDeckCount[] {
    const counts = new Map<string, { cards: number; due: number }>();
    for (const card of this.store.allCards) {
      if (card.suspended) continue;
      const entry = counts.get(card.deck) ?? { cards: 0, due: 0 };
      entry.cards += 1;
      const due = card.state === "learning" || (card.state !== "new" && Date.parse(card.due) <= now);
      if (due) entry.due += 1;
      counts.set(card.deck, entry);
    }
    return [...counts.entries()]
      .map(([name, value]) => ({ name, cards: value.cards, due: value.due }))
      .sort((a, b) => b.cards - a.cards || a.name.localeCompare(b.name, "zh"));
  }

  async getState(deck: string): Promise<WebState> {
    const now = Date.now();
    const day = dayOfInstant(now);
    const plan = this.plan(deck);
    const filter = this.deckFilter(deck);
    const matching = filter.length ? this.store.allCards.filter((card) => filter.includes(card.deck)).length : this.store.allCards.length;
    return {
      name: this.plugin.app.vault.getName(),
      day,
      now,
      counts: plan.counts,
      answeredToday: this.store.answeredOn(day).size,
      decks: this.deckCounts(now),
      todoAvailable: getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION) !== null,
      emptyDeck: filter.length > 0 && matching === 0,
    };
  }

  /**
   * The queue, either the day's plan or one saved card list.
   *
   * A list queue is not the plan filtered down: a hand-built list ignores the
   * daily new/review caps on purpose ("复习这个列表" means the list, not what is
   * left of today's allowance), so it goes through cardListQueue instead.
   */
  async getQueue(deck: string, listId = ""): Promise<WebQueue> {
    const plan = listId ? this.listQueue(listId) : null;
    const planFallback = plan ? null : this.plan(deck);
    const cards: WebCardSummary[] = (plan ? plan.ids : planFallback!.order).map((id) => {
      const card = this.store.card(id);
      return {
        id,
        deck: card?.deck ?? "",
        kind: card?.content?.kind ?? "recall",
        preview: preview(card?.preview ?? ""),
      };
    });
    return { cards, counts: plan ? plan.counts : planFallback!.counts };
  }

  private listQueue(listId: string): { ids: string[]; counts: WebQueue["counts"] } {
    const list = this.store.cardLists.find((candidate) => candidate.id === listId);
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    const now = Date.now();
    const ids = cardListQueue(list, this.store.allCards, { day: dayOfInstant(now), now });
    const counts: WebQueue["counts"] = { new: 0, learning: 0, review: 0, total: ids.length };
    for (const id of ids) {
      const card = this.store.card(id);
      if (!card) continue;
      if (card.state === "new") counts.new += 1;
      else if (card.state === "learning") counts.learning += 1;
      else counts.review += 1;
    }
    return { ids, counts };
  }

  private kindOf(card: Card): string {
    return card.content?.kind ?? "recall";
  }

  private canAutoGrade(card: Card): boolean {
    const content = card.content;
    const kind = this.kindOf(card);
    if (kind === "recall" || kind === "essay") return false;
    if (kind === "custom") {
      const custom = content?.custom;
      return custom?.grader === "accept" && (custom.accept ?? []).some((entry) => entry.trim().length > 0);
    }
    return AUTO_TEXT_KINDS.has(kind);
  }

  private slotFields(card: Card): WebBlankField[] | null {
    const content = card.content;
    if (content?.kind !== "blank") return null;
    const blanks = content.blanks ?? [];
    if (!blanks.length) return null;
    return blanks.map((blank, index) => ({ slot: blank.slot ?? index, cue: blank.cue ?? "" }));
  }

  private async renderSafe(markdown: string, sourcePath: string): Promise<string> {
    const text = (markdown ?? "").trim();
    if (!text) return "";
    const host = document.createElement("div");
    await renderMarkdown(this.app, this.component, host, text, sourcePath);
    replaceSlots(host);
    scrub(host);
    this.rewriteAssets(host, sourcePath);
    return host.innerHTML;
  }

  private vaultPathFromLocal(encoded: string): string {
    let absolute: string;
    try {
      absolute = decodeURIComponent(encoded);
    } catch {
      return "";
    }
    absolute = absolute.replace(/\\/g, "/");
    const adapter = this.app.vault.adapter as { getBasePath?: () => string };
    const base = (adapter.getBasePath?.() ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!base) return "";
    const lowerBase = base.toLowerCase();
    const lowerAbsolute = absolute.toLowerCase();
    if (!lowerAbsolute.startsWith(lowerBase + "/")) return "";
    return absolute.slice(base.length + 1);
  }

  private rewriteAssets(root: HTMLElement, sourcePath: string): void {
    const unavailable = (image: Element): void => {
      image.removeAttribute("src");
      const alt = image.getAttribute("alt") ?? "";
      if (!alt.includes(UNAVAILABLE_IMAGE)) image.setAttribute("alt", alt + UNAVAILABLE_IMAGE);
    };
    // Obsidian renders an embed as a span that keeps the raw link, and fills the
    // inner <img> from the vault cache later. That never happens for an HTML
    // string travelling to the phone, so the link has to be resolved here.
    root.querySelectorAll(".internal-embed").forEach((embed) => {
      const image = embed.querySelector("img");
      const raw = (embed.getAttribute("src") ?? "").trim();
      if (!image || !raw || /^(https?:|data:)/i.test(raw)) return;
      const path = this.resolveAssetPath(raw, sourcePath);
      if (!path) {
        unavailable(image);
        return;
      }
      image.setAttribute("src", assetUrl(path));
      image.removeAttribute("srcset");
    });
    root.querySelectorAll("img").forEach((image) => {
      const src = image.getAttribute("src") ?? "";
      if (src.startsWith("data:") || src.startsWith("/api/asset?path=")) return;
      let path = "";
      if (src.startsWith("app://local/")) {
        path = this.vaultPathFromLocal(src.slice("app://local/".length));
      } else if (src.startsWith("app://")) {
        // Obsidian's own resource URLs are app://<vault-or-host>/<vault path>.
        const rest = src.slice("app://".length);
        const slash = rest.indexOf("/");
        const raw = slash >= 0 ? rest.slice(slash + 1) : "";
        try {
          path = raw ? this.resolveAssetPath(decodeURIComponent(raw), sourcePath) : "";
        } catch {
          path = "";
        }
      } else if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src)) {
        path = this.resolveAssetPath(src, sourcePath);
      }
      if (!path) {
        unavailable(image);
        return;
      }
      image.setAttribute("src", assetUrl(path));
      image.removeAttribute("srcset");
    });
  }

  /** Resolve one Markdown link to a vault path, preferring Obsidian's own resolver. */
  private resolveAssetPath(raw: string, sourcePath: string): string {
    const clean = raw.split("|")[0].split("#")[0].trim();
    if (!clean) return "";
    const target = this.app.metadataCache.getFirstLinkpathDest(clean, sourcePath);
    return target?.path ?? clean.replace(/^\/+/, "");
  }

  private async sidesOf(card: Card): Promise<{ front: string; back: string } | null> {
    try {
      return await this.plugin.cardSides(card.id);
    } catch {
      return null;
    }
  }

  async getCard(id: string): Promise<WebCardView> {
    const card = this.store.card(id);
    if (!card || card.suspended) throw new WebError(404, "no_card", "找不到这张卡。");
    const content = card.content;
    const kind = this.kindOf(card);
    const sides = await this.sidesOf(card);
    const prompt = await this.plugin.cardPrompt(card.id);
    const template = (content?.template ?? "").trim();
    const promptMarkdown = kind === "blank" && template ? template : ((prompt?.prompt ?? "").trim() || (sides?.front ?? "") || card.preview || "");
    const bodyMarkdown = (prompt?.body ?? content?.body ?? "").trim();
    const options = kind === "choice" ? (content?.options ?? []).map((option) => ({ text: option.text })) : null;
    return {
      id: card.id,
      deck: card.deck,
      kind,
      tags: [...(card.tags ?? [])].slice(0, 40),
      lists: this.store.cardLists
        .filter((list) => list.cardIds.includes(card.id))
        .map((list) => ({ id: list.id, name: list.name })),
      preview: preview(card.preview || promptMarkdown || bodyMarkdown || card.id, 120),
      state: card.state,
      due: card.due,
      promptHtml: await this.renderSafe(promptMarkdown, card.file),
      bodyHtml: await this.renderSafe(bodyMarkdown, card.file),
      options: options && options.length ? options : null,
      multi: content?.multi === true,
      blanks: this.slotFields(card),
      inlineBlank: kind === "blank" && !template,
      trueFalse: kind === "truefalse",
      canAutoGrade: this.canAutoGrade(card),
      answerAvailable: true,
    };
  }

  private async revealOf(card: Card): Promise<WebReveal> {
    const sides = await this.sidesOf(card);
    const answer = answerBodyText(card, sides?.back);
    const content = card.content;
    const points = (content?.keyPoints ?? []).map((point) => "- " + point.text).join("\n");
    const explanation = content?.explanation ?? "";
    return {
      answerHtml: await this.renderSafe(answer, card.file),
      explanationHtml: await this.renderSafe(explanation, card.file),
      extraHtml: points ? await this.renderSafe(points, card.file) : "",
      answerText: (answer || correctAnswerText(card)).trim(),
      explanationBlocks: await this.explanationBlocksOf(explanation, card.file),
    };
  }

  /**
   * The same five-part split the desktop pane uses, rendered one block at a
   * time. The phone gets blocks instead of one HTML blob so the explanation
   * keeps its 结论 / 为什么 / 动作 / 坑 / 例 structure on a narrow screen.
   */
  private async explanationBlocksOf(text: string, sourcePath: string): Promise<WebExplBlock[]> {
    const segments = parseExplanation(text);
    const blocks: WebExplBlock[] = [];
    for (const segment of segments) {
      if (segment.steps && segment.key === "action") {
        const items: string[] = [];
        for (const step of segment.steps) items.push(await this.renderSafe(step, sourcePath));
        blocks.push({ key: segment.key, label: segment.label, html: "", items });
      } else if (segment.steps && segment.key === "pitfall") {
        const items: string[] = [];
        for (const item of segment.steps) items.push(await this.renderSafe(item, sourcePath));
        blocks.push({ key: segment.key, label: segment.label, html: "", items });
      } else {
        blocks.push({
          key: segment.key,
          label: segment.label,
          html: await this.renderSafe(segment.body, sourcePath),
        });
      }
    }
    return blocks;
  }

  async reveal(id: string): Promise<WebReveal> {
    const card = this.store.card(id);
    if (!card || card.suspended) throw new WebError(404, "no_card", "找不到这张卡。");
    return this.revealOf(card);
  }

  async grade(id: string, response: AnswerResponse): Promise<WebGradeResult> {
    const card = this.store.card(id);
    if (!card || !card.content || card.suspended) throw new WebError(404, "no_card", "找不到这张卡。");
    const settings = this.store.settings;
    const rule = answerRuleFrom(settings);
    const result = judge(card.content, response, rule);
    const kind = this.kindOf(card);
    const ratios = kind === "blank" || kind === "short" ? ratioRuleFor(rule, kind) : DEFAULT_RATIO_RULE;
    const suggested = ratingForResult(
      result,
      { correctRating: settings.correctRating, wrongRating: settings.wrongRating },
      ratios,
    );
    const reveal = await this.revealOf(card);
    const items: WebJudgeItem[] = (result.items ?? []).map((item) => ({
      label: item.label,
      correct: item.correct,
      given: item.given,
      expected: item.expected,
      ratio: item.ratio,
    }));
    const ratio = result.ratio ?? null;
    return {
      ...reveal,
      auto: result.correct !== null,
      correct: result.correct,
      ratio,
      items,
      suggestedRating: suggested,
      partial: ratio !== null && ratio > 0 && ratio < 1,
    };
  }

  async answer(input: WebAnswerInput): Promise<WebAnswerResult> {
    const cached = this.answers.get(input.eventId);
    if (cached) return { ...cached, already: true };
    const card = this.store.card(input.cardId);
    if (!card) throw new WebError(404, "no_card", "找不到这张卡。");
    // Practice mode belongs to the list, not to the phone: the client must not
    // be able to decide that its answers skip the scheduler.
    const list = input.listId ? this.store.cardLists.find((candidate) => candidate.id === input.listId) : null;
    if (input.listId && !list) throw new WebError(409, "list_gone", "这个卡列表已经被删除了，这次作答没有写入。");
    const outcome = this.plugin.answerCard(input.cardId, input.rating as Rating, input.durationMs, {
      judgedBy: input.judgedBy,
      response: input.response,
      override: input.override,
      listId: list?.id,
      practice: list?.practice === true,
    });
    const next = this.store.card(input.cardId);
    // A practice answer is logged but deliberately does not touch FSRS, and
    // answerCard reports that by returning no outcome. The card still exists,
    // so read the result off it and keep the "not saved" error for real drops.
    if (!outcome && !next) throw new WebError(409, "not_saved", "这张卡未能写入复习记录。");
    const result: WebAnswerResult = {
      ok: true,
      cardId: input.cardId,
      state: next?.state ?? outcome?.stateAfter ?? "learning",
      due: next?.due ?? outcome?.due ?? new Date().toISOString(),
      intervalDays: next?.intervalDays ?? outcome?.intervalDays ?? 0,
      reps: next?.reps ?? 0,
      lapses: next?.lapses ?? 0,
    };
    this.answers.set(input.eventId, result);
    return result;
  }

  private async taskGroups(): Promise<TodoTaskGroups | null> {
    const api = getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api || typeof api.taskGroups !== "function") return null;
    try {
      return await api.taskGroups();
    } catch {
      return null;
    }
  }

  async getTasks(): Promise<WebTasks> {
    const groups = await this.taskGroups();
    if (!groups) return { available: false, groups: groupsOf(emptyGroups()).groups };
    return groupsOf(groups);
  }

  async toggleTask(id: string, targetDone: boolean, eventId: string): Promise<WebToggleResult> {
    const cached = this.toggles.get(eventId);
    if (cached) return { ...cached, already: true };
    const groups = await this.taskGroups();
    if (!groups) throw new WebError(503, "todo_missing", "任务插件当前不可用。");
    const found = findTask(groups, id);
    if (!found) throw new WebError(404, "no_task", "找不到这个任务。");
    if (isComplete(found.task) === targetDone) {
      const result = { ok: true, id, done: targetDone, already: true };
      this.toggles.set(eventId, result);
      return result;
    }
    const api = getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api || typeof api.toggleTask !== "function") throw new WebError(503, "todo_missing", "任务插件当前不可用。");
    const toggled = await api.toggleTask(id);
    if (!toggled.ok) throw new WebError(409, "toggle_failed", toggled.message ?? "任务没有改动。");
    const after = await this.taskGroups();
    const next = after ? findTask(after, id) : null;
    if (!next) throw new WebError(409, "toggle_lost", "任务已改动，但找不到它的新状态。");
    const result: WebToggleResult = { ok: true, id, done: isComplete(next.task), already: false };
    this.toggles.set(eventId, result);
    return result;
  }

  private get ledgerPath(): string {
    return this.plugin.dataDir.replace(/[\\/]+$/, "") + "/sync-ledger.json";
  }

  private loadLedger(): LedgerFile {
    if (this.ledgerCache) return this.ledgerCache;
    const read = readSnapshot<LedgerFile>(this.plugin.dataFs, this.ledgerPath);
    this.ledgerCache = read.kind === "ok" ? parseLedger(read.data) : { ...EMPTY_LEDGER, events: {} };
    return this.ledgerCache;
  }

  private saveLedger(file: LedgerFile): void {
    this.ledgerCache = file;
    try {
      writeSnapshot(this.plugin.dataFs, this.ledgerPath, file);
    } catch {
      // The answers are already in reviews.jsonl at this point. A ledger that
      // could not be written costs at worst a duplicate-detection miss on the
      // next retry, which the review-log check below still catches.
    }
  }

  private snapshotSafe(): GameSnapshot | null {
    try {
      return this.plugin.game.snapshot();
    } catch {
      return null;
    }
  }

  private progressOf(decks: WebDeckCount[], nodes: DomainNode[] | null): WebDeckProgress[] {
    return decks.map((deck) => {
      const node = nodes?.find((candidate) => candidate.deck === deck.name) ?? null;
      return { ...deck, status: node?.status ?? null };
    });
  }

  async getDashboard(deck: string): Promise<WebDashboard> {
    const now = Date.now();
    const day = dayOfInstant(now);
    const base = await this.getState(deck);
    const settings = this.store.settings;
    const reviews = this.store.reviewEntries as unknown as GameReview[];
    const snapshot = this.snapshotSafe();
    const groups = await this.taskGroups();
    const accuracy = accuracyOf(reviews, 50);
    const streak = streakDays(reviews, day);
    const wrong = this.wrongEntries(day);
    return {
      ...base,
      today: {
        answered: base.answeredToday,
        goal: snapshot?.dailyGoal ?? settings.dailyGoalCards,
        due: base.counts.new + base.counts.learning + base.counts.review,
        tasks: {
          overdue: groups?.overdue.length ?? 0,
          today: groups?.today.length ?? 0,
          doneToday: groups ? groups.done.filter((task) => task.doneToday).length : 0,
        },
      },
      streak,
      accuracy50: { value: accuracy.accuracy, count: accuracy.count },
      consolidation: snapshot?.facts.consolidation ?? 0,
      series: daySeries(reviews, day, 14) as WebDayPoint[],
      forecast: forecastDue(this.store.allCards, day, 7),
      progress: this.progressOf(base.decks, snapshot?.nodes ?? null),
      wrongCount: wrong.length,
      serverVersion: this.plugin.manifest.version,
    };
  }

  async getStats(days: number, weeks: number): Promise<WebStats> {
    const now = Date.now();
    const day = dayOfInstant(now);
    const reviews = this.store.reviewEntries as unknown as GameReview[];
    const snapshot = this.snapshotSafe();
    return {
      heat: heatmapWeeks(reviews, day, weeks).map((week) => week.map((cell) => ({
        day: cell.day,
        count: cell.count,
        level: cell.level,
      }))),
      series: daySeries(reviews, day, days) as WebDayPoint[],
      buckets: statusBuckets(snapshot?.nodes ?? []),
      stability: stabilityHistogram(this.store.allCards).map((bucket) => ({
        label: bucket.label,
        count: bucket.count,
        index: bucket.index,
      })),
      forecast: forecastDue(this.store.allCards, day, 7),
      facts: snapshot ? {
        streak: snapshot.facts.streak,
        accuracy50: snapshot.facts.accuracy50,
        accuracy50Count: snapshot.facts.accuracy50Count,
        consolidation: snapshot.facts.consolidation,
        todayReviews: snapshot.todayReviews,
        dailyGoal: snapshot.dailyGoal,
      } : null,
    };
  }

  private wrongEntries(day: string): WrongEntry[] {
    const settings = this.store.settings;
    return wrongCards(this.store.allCards, this.store.reviewEntries, {
      lookbackDays: settings.wrongLookbackDays || DEFAULT_WRONG_OPTIONS.lookbackDays,
      clearStreak: settings.wrongClearStreak,
    }, day);
  }

  async getWrong(limit: number): Promise<WebWrong> {
    const day = dayOfInstant(Date.now());
    const entries = this.wrongEntries(day);
    const mapped: WebWrongEntry[] = entries.slice(0, limit).map((entry) => ({
      cardId: entry.card.id,
      deck: entry.card.deck,
      preview: preview(entry.card.preview ?? ""),
      wrongCount: entry.totalWrong,
      lastRating: entry.lastWrong?.rating ?? null,
      lastResponse: entry.lastResponse,
      lastDay: entry.lastWrong?.day ?? null,
      correctStreak: entry.card.correctStreak ?? 0,
    }));
    return { entries: mapped, total: entries.length };
  }

  // -------------------------------------------------------------------------
  // Browse: the card library and the saved lists
  // -------------------------------------------------------------------------

  private listItem(card: Card): WebCardListItem {
    return {
      id: card.id,
      deck: card.deck,
      kind: this.kindOf(card),
      tags: (card.tags ?? []).slice(0, 40),
      preview: preview(card.preview ?? ""),
      state: card.state,
      due: card.due,
      reps: card.reps ?? 0,
      lapses: card.lapses ?? 0,
      suspended: !!card.suspended,
    };
  }

  private isDue(card: Card, now: number): boolean {
    if (card.suspended) return false;
    if (card.state === "learning") return true;
    return card.state !== "new" && Date.parse(card.due) <= now;
  }

  /**
   * The whole filter, in one place.
   *
   * The library, the "download what I am looking at" pack and the count on the
   * filter bar have to agree; three copies of this predicate is how they stop
   * agreeing.
   */
  private filterCards(query: WebCardQuery, now: number): Card[] {
    const q = query.q.trim().toLowerCase();
    const decks = this.deckFilter(query.deck);
    const wrongIds = query.state === "wrong"
      ? new Set(this.wrongEntries(dayOfInstant(now)).map((entry) => entry.card.id))
      : null;
    // A list that no longer exists matches nothing: falling back to "no filter"
    // would show the whole vault under a header that still names the list.
    const list = query.list ? this.store.cardLists.find((candidate) => candidate.id === query.list) : null;
    const inList = query.list ? new Set(list?.cardIds ?? []) : null;
    return this.store.allCards.filter((card) => {
      if (inList && !inList.has(card.id)) return false;
      if (decks.length && !decks.includes(card.deck)) return false;
      if (query.kind && this.kindOf(card) !== query.kind) return false;
      if (query.tag && !(card.tags ?? []).includes(query.tag)) return false;
      if (query.state === "new" || query.state === "learning" || query.state === "review") {
        if (card.suspended || card.state !== query.state) return false;
      } else if (query.state === "suspended") {
        if (!card.suspended) return false;
      } else if (query.state === "due") {
        if (!this.isDue(card, now)) return false;
      } else if (query.state === "wrong") {
        if (!wrongIds?.has(card.id)) return false;
      }
      if (!q) return true;
      const content = card.content;
      const hay = [
        card.preview ?? "",
        card.deck,
        (card.tags ?? []).join(" "),
        content?.answer ?? "",
        content?.explanation ?? "",
        content?.promptInline ?? "",
      ].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  private sortCards(cards: Card[], sort: string): Card[] {
    const byDue = (a: Card, b: Card): number => Date.parse(a.due) - Date.parse(b.due);
    return cards.slice().sort((a, b) => {
      if (sort === "reps") return (b.reps ?? 0) - (a.reps ?? 0);
      if (sort === "lapses") return (b.lapses ?? 0) - (a.lapses ?? 0);
      if (sort === "difficulty") return (b.difficulty ?? 0) - (a.difficulty ?? 0);
      if (sort === "deck") return a.deck.localeCompare(b.deck, "zh") || byDue(a, b);
      return byDue(a, b) || a.deck.localeCompare(b.deck, "zh");
    });
  }

  async getCards(query: WebCardQuery): Promise<WebCardsPage> {
    const now = Date.now();
    const matched = this.filterCards(query, now);
    // Browsing one list without picking a sort shows the list's own order --
    // that is the order the person dragged into place.
    const list = query.list ? this.store.cardLists.find((candidate) => candidate.id === query.list) : null;
    let ordered: Card[];
    if (list && !query.sort) {
      const rank = new Map(list.cardIds.map((id, index) => [id, index]));
      ordered = matched.slice().sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    } else {
      ordered = this.sortCards(matched, query.sort);
    }
    const offset = Math.max(0, query.offset);
    return {
      total: ordered.length,
      offset,
      limit: query.limit,
      cards: ordered.slice(offset, offset + query.limit).map((card) => this.listItem(card)),
    };
  }

  private listSummary(list: { id: string; name: string; cardIds: string[]; order: string; scope: string; pinned?: boolean; practice?: boolean }): WebListSummary {
    return {
      id: list.id,
      name: list.name,
      count: list.cardIds.length,
      order: list.order,
      scope: list.scope,
      pinned: !!list.pinned,
      practice: !!list.practice,
    };
  }

  async getLists(): Promise<{ lists: WebListSummary[] }> {
    return { lists: this.store.cardLists.map((list) => this.listSummary(list)) };
  }

  async getList(id: string): Promise<WebListDetail> {
    const list = this.store.cardLists.find((candidate) => candidate.id === id);
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    const cards: WebCardListItem[] = [];
    for (const cardId of list.cardIds) {
      const card = this.store.card(cardId);
      if (card) cards.push(this.listItem(card));
    }
    return { ...this.listSummary(list), cards };
  }

  /**
   * Drag-to-reorder, in both directions.
   *
   * The card list is ordered by its own `cardIds`, but a dropped card is only
   * identified by id: reading an index from the phone and trusting it would
   * move the wrong card whenever the vault changed in between.
   */
  async moveListCard(id: string, cardId: string, toIndex: number): Promise<WebListDetail> {
    const list = this.store.moveCardInListTo(id, cardId, toIndex, new Date().toISOString());
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    return this.getList(id);
  }

  async reorderList(id: string, ids: string[]): Promise<WebListDetail> {
    const list = this.store.cardLists.find((candidate) => candidate.id === id);
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    const known = new Set(list.cardIds);
    const wanted = ids.filter((cardId) => known.has(cardId));
    if (wanted.length !== ids.length) {
      throw new WebError(400, "bad_cards", "有一张卡不在这个列表里，顺序没有保存。");
    }
    if (wanted.length !== list.cardIds.length) {
      throw new WebError(400, "bad_order", "顺序必须包含列表里的全部卡片。");
    }
    this.store.updateCardList(id, { cardIds: wanted, order: "manual" }, new Date().toISOString());
    return this.getList(id);
  }

  async reorderLists(ids: string[]): Promise<{ lists: WebListSummary[] }> {
    this.store.reorderCardLists(ids);
    return this.getLists();
  }

  /**
   * Creating a list from the phone.
   *
   * The order/scope/practice fields are optional so a "new list" can be one
   * tap: the store's own defaults are what the desktop would have picked.
   */
  async createList(input: WebListInput): Promise<WebListSummary> {
    const now = new Date().toISOString();
    const list = this.store.createCardList(input.name, now);
    const next: { order?: "manual" | "due" | "random"; scope?: "due" | "all"; practice?: boolean } = {};
    const order = asListOrder(input.order);
    const scope = asListScope(input.scope);
    const practice = asListPractice(input.practice);
    if (order) next.order = order;
    if (scope) next.scope = scope;
    if (practice !== undefined) next.practice = practice;
    const updated = Object.keys(next).length ? this.store.updateCardList(list.id, next, now) : list;
    this.store.flush();
    return this.listSummary(updated ?? list);
  }

  async updateList(id: string, patch: WebListPatch): Promise<WebListSummary> {
    const next: { name?: string; order?: "manual" | "due" | "random"; scope?: "due" | "all"; practice?: boolean; pinned?: boolean } = {};
    if (typeof patch.name === "string") next.name = patch.name;
    const order = asListOrder(patch.order);
    const scope = asListScope(patch.scope);
    const practice = asListPractice(patch.practice);
    if (order) next.order = order;
    if (scope) next.scope = scope;
    if (practice !== undefined) next.practice = practice;
    if (typeof patch.pinned === "boolean") next.pinned = patch.pinned;
    const updated = this.store.updateCardList(id, next, new Date().toISOString());
    if (!updated) throw new WebError(404, "no_list", "找不到这个卡列表。");
    this.store.flush();
    return this.listSummary(updated);
  }

  async deleteList(id: string): Promise<{ ok: boolean; id: string }> {
    if (!this.store.deleteCardList(id)) throw new WebError(404, "no_list", "找不到这个卡列表。");
    this.store.flush();
    return { ok: true, id };
  }

  /** Copy a list; the cards are shared, not duplicated, so this stays cheap. */
  async duplicateList(id: string): Promise<WebListSummary> {
    const list = this.store.cardLists.find((candidate) => candidate.id === id);
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    const now = new Date().toISOString();
    const copy = this.store.createCardList(list.name + " 副本", now);
    if (list.cardIds.length) this.store.addCardsToCardList(copy.id, list.cardIds, now);
    const updated = this.store.updateCardList(
      copy.id,
      { order: list.order, scope: list.scope, practice: list.practice },
      now,
    );
    this.store.flush();
    return this.listSummary(updated ?? copy);
  }

  /** Drop ids whose card was deleted or renamed out of the vault. */
  async pruneList(id: string): Promise<WebListPruneResult> {
    const list = this.store.cardLists.find((candidate) => candidate.id === id);
    if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
    const known = new Set(this.store.allCards.map((card) => card.id));
    const result = pruneCardList(list, known);
    if (result.removed.length) {
      this.store.updateCardList(id, { cardIds: result.list.cardIds }, new Date().toISOString());
      this.store.flush();
    }
    return { list: await this.getList(id), removed: result.removed.length };
  }

  async addListCards(id: string, ids: string[]): Promise<WebListDetail> {
    // A stale id would inflate the count and never resolve to a card, so only
    // cards the store still knows are added.
    const known = ids.filter((cardId) => Boolean(this.store.card(cardId)));
    if (!known.length) throw new WebError(400, "bad_cards", "没有可加入的卡片。");
    const updated = this.store.addCardsToCardList(id, known, new Date().toISOString());
    if (!updated) throw new WebError(404, "no_list", "找不到这个卡列表。");
    this.store.flush();
    return this.getList(id);
  }

  async removeListCards(id: string, ids: string[]): Promise<WebListDetail> {
    const updated = this.store.removeCardsFromCardList(id, ids, new Date().toISOString());
    if (!updated) throw new WebError(404, "no_list", "找不到这个卡列表。");
    this.store.flush();
    return this.getList(id);
  }

  // -------------------------------------------------------------------------
  // Recap and the recent rail
  // -------------------------------------------------------------------------

  async getRecent(limit: number): Promise<{ entries: WebRecentEntry[] }> {
    const reviews = this.store.reviewEntries;
    const entries: WebRecentEntry[] = [];
    for (let index = reviews.length - 1; index >= 0 && entries.length < limit; index -= 1) {
      const entry = reviews[index];
      if (entry.undone) continue;
      const card = this.store.card(entry.cardId);
      entries.push({
        cardId: entry.cardId,
        deck: card?.deck ?? entry.deck,
        preview: preview(card?.preview ?? ""),
        rating: entry.rating,
        correct: entry.rating >= 3,
        day: entry.day,
        reviewedAt: entry.reviewedAt,
        durationMs: entry.durationMs,
      });
    }
    return { entries };
  }

  /**
   * The day's recap, cached by the review count.
   *
   * Keying on the count rather than only the day is what makes the cache safe:
   * grading another card changes the number, so the prose is recomputed, but a
   * page that merely re-renders or reconnects re-reads the same object. The
   * recap is arithmetic over records already in memory, so the recompute is
   * cheap; the cache exists to keep the sentence stable while it is on screen.
   */
  async getRecap(day: string): Promise<WebRecap> {
    const now = Date.now();
    const today = dayOfInstant(now);
    const wanted = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today;
    const key = wanted + ":" + this.store.reviewEntries.length;
    const cached = this.recapCache.get(key);
    if (cached) return cached;
    const reviews: RecapReview[] = [];
    for (const entry of this.store.reviewEntries) {
      if (entry.undone) continue;
      reviews.push({
        cardId: entry.cardId,
        deck: this.store.card(entry.cardId)?.deck ?? entry.deck,
        rating: entry.rating,
        day: entry.day,
        reviewedAt: entry.reviewedAt,
        durationMs: entry.durationMs,
        stateBefore: entry.stateBefore,
      });
    }
    const groups = await this.taskGroups();
    const wrong = await this.getWrong(5);
    const recap = buildRecap({
      day: wanted,
      now,
      reviews,
      wrong: wrong.entries,
      streak: streakDays(this.store.reviewEntries as unknown as GameReview[], wanted).current,
      tasksDone: groups ? groups.done.filter((task) => task.doneToday).length : 0,
      tasksOpen: groups ? groups.overdue.length + groups.today.length : 0,
    });
    if (this.recapCache.size > 3) this.recapCache.clear();
    this.recapCache.set(key, recap);
    return recap;
  }

  // -------------------------------------------------------------------------
  // Diagnostics: the ring log
  // -------------------------------------------------------------------------

  async getLogs(query: WebLogQuery): Promise<WebLogs> {
    const result = this.log.list(query);
    return { entries: result.entries, nextSince: result.nextSince, total: result.total };
  }

  async appendLogs(entries: WebLogInput[]): Promise<{ ok: boolean; accepted: number }> {
    let accepted = 0;
    for (const entry of entries.slice(0, 50)) {
      this.log.push(entry);
      accepted += 1;
    }
    return { ok: true, accepted };
  }

  /** The plain-text export the browser downloads. */
  async exportLogs(): Promise<string> {
    return this.log.exportText();
  }

  // -------------------------------------------------------------------------
  // The optional AI helper
  // -------------------------------------------------------------------------

  private aiQuota(): { used: number; limit: number; day: string } {
    const day = dayOfInstant(Date.now());
    if (this.aiUsage.day !== day) this.aiUsage = { day, used: 0 };
    return { used: this.aiUsage.used, limit: AI_DAILY_LIMIT, day };
  }

  private aiRemaining(): number {
    const quota = this.aiQuota();
    return Math.max(0, quota.limit - quota.used);
  }

  /** The provider this page would actually use, own key first and host second. */
  private aiBackend(): { backend: AiBackend | null; provider: "builtin" | "host" | "none"; label: string; problems: string[] } {
    const gate = hostGate(this.app);
    const own = ownAiBackend(this.store.settings);
    if (own.ok) return { backend: own.backend, provider: "builtin", label: own.label, problems: [] };
    if (gate.ok) {
      const backend = aiBackendFor(this.app);
      return { backend, provider: backend ? "host" : "none", label: gate.label, problems: [gate.message] };
    }
    return { backend: null, provider: "none", label: "还没配置模型", problems: [own.problems[0] ?? gate.message] };
  }

  /**
   * Which model this page will talk to, and whether it can talk to one at all.
   *
   * "Configured" and "working" are deliberately separate. The old status said
   * available as soon as the fields had the right shape, so a revoked key still
   * showed a green light and every answer failed. Now the light only turns green
   * after a real completion, and the probe record is carried in the payload.
   */
  async getAiStatus(secure = false): Promise<WebAiStatus> {
    const settings = this.store.settings;
    const backend = this.aiBackend();
    const actions = AI_ACTIONS.map((action) => ({ id: action.id, label: action.label, hint: action.hint }));
    const base = {
      actions,
      quota: this.aiQuota(),
      secure,
      canEditKey: secure,
      hasKey: Boolean((settings.aiApiKey ?? "").trim()),
      model: (settings.aiModel ?? "").trim(),
      baseUrl: (settings.aiBaseUrl ?? "").trim(),
      probe: this.aiProbeRecord,
    };
    if (backend.provider === "builtin") {
      return {
        ...base,
        available: true,
        provider: "builtin",
        label: backend.label,
        message: "使用本插件里配置的模型，密钥只留在这台电脑上。换个 Key 不需要重启。",
      };
    }
    if (backend.provider === "host") {
      return {
        ...base,
        available: true,
        provider: "host",
        label: backend.label,
        message: "使用电脑上 AI Host 的模型，手机不保存任何密钥。",
      };
    }
    return {
      ...base,
      available: false,
      provider: "none",
      label: "还没配置模型",
      message: backend.problems[0] ?? "在电脑上填一个 API Key 就能用。",
    };
  }

  /** One tiny real request. It is charged to the key, not to the page's quota. */
  async aiProbe(): Promise<WebAiProbe> {
    const backend = this.aiBackend();
    if (!backend.backend) {
      this.aiProbeRecord = {
        ok: false,
        at: Date.now(),
        code: "AI_CONFIG",
        category: "config",
        message: backend.problems[0] ?? "还没有配置模型。",
        retryable: false,
      };
      return this.aiProbeRecord;
    }
    return this.runProbe(backend.backend, "ai-probe");
  }

  private async runProbe(backend: AiBackend, where: string): Promise<WebAiProbe> {
    try {
      const reply = await backend.complete({
        messages: [{ role: "user", text: "只回复 OK 两个字符，不要解释，不要标点。" }],
        maxTokens: AI_PROBE_MAX_TOKENS,
      });
      if (!String(reply.text ?? "").trim()) throw new Error("模型返回了空内容。");
      this.aiProbeRecord = {
        ok: true,
        at: Date.now(),
        code: "AI_OK",
        category: "internal",
        message: "连接正常，Key 可用。",
        retryable: false,
      };
    } catch (error) {
      this.aiProbeRecord = this.probeOf(error, where);
      this.log.warn("ai", "probe failed", this.aiProbeRecord.code + " " + this.aiProbeRecord.message + " · " + (this.aiProbeRecord.technical ?? ""));
    }
    return this.aiProbeRecord;
  }

  /** Turn any thrown value into the one shape the page can render. */
  private probeOf(error: unknown, where: string): WebAiProbe {
    const record: AiRunError = classifyError(error, { where });
    return {
      ok: false,
      at: record.at,
      code: record.code,
      category: record.category,
      message: record.userMessage,
      hint: record.hint,
      technical: record.technical,
      retryable: record.retryable,
    };
  }

  /**
   * Replace the plugin's own key from the paired phone.
   *
   * Only over HTTPS: this value is a credential, and the HTTP listener exists
   * for the CA bootstrap. The candidate key is tested before it is saved, so a
   * typo cannot replace a working key with a broken one.
   */
  async setAiKey(input: WebAiKeyInput, secure = false): Promise<WebAiKeyResult> {
    const status = await this.getAiStatus(secure);
    if (!secure) {
      return { ok: false, status, error: "换 Key 要用 HTTPS 地址打开这一页（http 会把密钥明文传过局域网）。" };
    }
    const key = (input.key ?? "").trim();
    if (key.length < 8 || key.length > 400) {
      return { ok: false, status, error: "Key 的长度不对，检查是否复制完整。" };
    }
    const settings = this.store.settings;
    const baseUrl = (input.baseUrl ?? settings.aiBaseUrl ?? "https://api.deepseek.com").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(baseUrl) || baseUrl.length > 300) {
      return { ok: false, status, error: "接口地址要以 http 或 https 开头。" };
    }
    const model = (input.model ?? settings.aiModel ?? "deepseek-flash").trim().slice(0, 120) || "deepseek-flash";
    const customPreset = providerById("custom");
    if (!customPreset) return { ok: false, status, error: "找不到自定义模型的配置，请重新打开这一页。" };
    const auth = authHeaderFor(customPreset);
    const candidate = {
      ...settings,
      aiProvider: "custom",
      aiStoredFor: "custom",
      aiBaseUrl: baseUrl,
      aiModel: model,
      aiApiKey: key,
      // Resolve the header and its prefix as the SDK's custom preset does.
      aiAuthHeader: auth.header,
      aiAuthPrefix: auth.prefix,
    };
    const probeBackend = ownAiBackend(candidate);
    if (!probeBackend.ok) {
      return { ok: false, status, error: probeBackend.problems[0] ?? "这组配置不完整。" };
    }
    const probe = await this.runProbe(probeBackend.backend, "ai-key");
    if (!probe.ok) {
      return { ok: false, status: await this.getAiStatus(secure), error: probe.message };
    }
    this.store.updateSettings({
      aiProvider: "custom",
      aiStoredFor: "custom",
      aiBaseUrl: baseUrl,
      aiModel: model,
      aiApiKey: key,
      aiAuthHeader: auth.header,
      aiAuthPrefix: auth.prefix,
    });
    this.aiCache.clear();
    this.log.info("ai", "key replaced from paired page");
    return { ok: true, status: await this.getAiStatus(secure) };
  }

  private normalizeAiMessages(raw: WebAiChatInput["messages"]): { role: "user" | "assistant"; text: string }[] {
    if (!Array.isArray(raw)) return [];
    const kept: { role: "user" | "assistant"; text: string }[] = [];
    for (const item of raw.slice(-AI_HISTORY_MAX)) {
      if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
      const text = String(item.text ?? "").replace(/\u0000/g, "").trim();
      if (!text) continue;
      kept.push({ role: item.role, text: text.slice(0, AI_MESSAGE_MAX) });
    }
    return kept;
  }

  private aiCacheKey(action: string, cardId: string, day: string, prompt: string, withImage: boolean): string {
    let hash = 0;
    for (let index = 0; index < prompt.length; index += 1) hash = (hash * 31 + prompt.charCodeAt(index)) | 0;
    return action + "|" + cardId + "|" + day + "|" + (hash >>> 0).toString(36) + "|" + (withImage ? "img" : "txt");
  }

  /** The grounding that makes a follow-up about the same card possible. */
  private async aiCardContext(cardId: string): Promise<{ text: string; card: Card; view: WebCardView }> {
    const card = cardId ? this.store.card(cardId) : null;
    if (!card) throw new WebError(400, "no_card", "这个动作需要先打开一张卡。");
    const view = await this.getCard(card.id);
    const reveal = await this.revealOf(card);
    const parts = ["牌组：" + card.deck + "；题型：" + view.kind];
    parts.push("题目：" + stripHtml(view.promptHtml).slice(0, 1400));
    if (reveal.answerText) parts.push("答案：" + reveal.answerText.slice(0, 700));
    if (reveal.explanationHtml) parts.push("解析：" + stripHtml(reveal.explanationHtml).slice(0, 1400));
    return { text: parts.join("\n"), card, view };
  }

  private aiSystemPrompt(context: string): string {
    return (
      "你是国考备考助手。用简体中文，先给结论，再给依据；步骤用编号，对比用短列表。" +
      "不要客套、不要免责声明、不要重复题目。" +
      (context ? "\n\n当前卡片：\n" + context : "")
    );
  }

  /** The first illustration in a card, already decoded, for vision-capable models. */
  private async aiCardImage(cardId: string): Promise<AiImage | null> {
    const view = await this.getCard(cardId);
    const paths = Array.from(view.promptHtml.matchAll(/\/api\/asset\?path=([^"'&\s]+)/g)).map((match) => {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    });
    for (const path of paths.slice(0, 2)) {
      const asset = await this.getAsset(path).catch(() => null);
      if (!asset || !/^image\//.test(asset.contentType) || asset.bytes.length > AI_IMAGE_MAX_BYTES) continue;
      return { mediaType: asset.contentType as AiImage["mediaType"], base64: base64Of(asset.bytes), name: path.split("/").pop() };
    }
    return null;
  }

  async aiChat(input: WebAiChatInput): Promise<WebAiChatResult> {
    const backend = this.aiBackend();
    const fail = (error: string, probe?: WebAiProbe): WebAiChatResult => ({
      ok: false,
      text: "",
      cached: false,
      remaining: this.aiRemaining(),
      error,
      ...(probe ? { probe } : {}),
    });
    if (!backend.backend) return fail(backend.problems[0] ?? "还没有配置模型。");
    const history = this.normalizeAiMessages(input.messages);
    const action = (input.action ?? "").trim().slice(0, 40);
    const cardId = (input.cardId ?? "").slice(0, 80);
    const withImage = input.withImage === true && Boolean(cardId);
    if (!history.length && !action) return fail("先写一句要问的话。");
    if (history.length && history[history.length - 1].role !== "user") return fail("最后一条消息必须是你的问题。");
    const requested = action ? AI_ACTIONS.find((candidate) => candidate.id === action) : undefined;
    if (action && !requested) return fail("没有这个 AI 动作。");
    if (!history.length && !requested) return fail("没有这个 AI 动作。");
    const day = this.aiQuota().day;
    let prompt = "";
    let context = "";
    try {
      if (history.length) {
        if (cardId) context = (await this.aiCardContext(cardId)).text;
      } else {
        prompt = await this.aiPrompt(requested!.id, cardId, input);
      }
    } catch (error) {
      return fail(messageOf(error));
    }
    const key = history.length
      ? ""
      : this.aiCacheKey(requested!.id, cardId, input.day ?? day, prompt, withImage);
    const hit = key ? this.aiCache.get(key) : undefined;
    if (hit && Date.now() - hit.at < AI_CACHE_MS) {
      return { ok: true, text: hit.text, cached: true, remaining: this.aiRemaining() };
    }
    if (this.aiQuota().used >= AI_DAILY_LIMIT) return fail("今天的 AI 次数用完了，明天再来。");
    try {
      const last = history.length ? history[history.length - 1] : { role: "user" as const, text: prompt };
      let images: AiImage[] | undefined;
      if (withImage) {
        const image = await this.aiCardImage(cardId).catch(() => null);
        if (!image) return fail("这张卡里没有能发给模型的图片。");
        images = [image];
      }
      const turns = history.length
        ? history.map((item, index) =>
            index === history.length - 1 ? { ...item, ...(images ? { images } : {}) } : item,
          )
        : [{ role: "user" as const, text: last.text.slice(0, AI_MESSAGE_MAX), ...(images ? { images } : {}) }];
      const reply = await backend.backend.complete({
        messages: [
          { role: "system", text: this.aiSystemPrompt(context) },
          ...turns,
        ],
        maxTokens: history.length ? AI_CHAT_MAX_TOKENS : AI_MAX_TOKENS,
      });
      const text = (reply.text ?? "").trim();
      if (!text) throw new Error("模型没有返回内容。");
      this.aiUsage.used += 1;
      this.aiProbeRecord = {
        ok: true,
        at: Date.now(),
        code: "AI_OK",
        category: "internal",
        message: "连接正常，Key 可用。",
        retryable: false,
      };
      if (key) {
        if (this.aiCache.size >= AI_CACHE_MAX) this.aiCache.clear();
        this.aiCache.set(key, { text, at: Date.now() });
      }
      return { ok: true, text, cached: false, remaining: this.aiRemaining() };
    } catch (error) {
      const probe = this.probeOf(error, requested ? "ai-chat:" + requested.id : "ai-chat");
      this.aiProbeRecord = probe;
      this.log.warn("ai", "chat failed: " + (requested?.id ?? "chat"), probe.code + " " + probe.message);
      return fail(probe.message, probe);
    }
  }

  /** The prompt for one quick action. Chat turns carry their own history. */
  private async aiPrompt(action: string, cardId: string, input: WebAiChatInput): Promise<string> {
    if (action === "recap") {
      const recap = await this.getRecap(input.day ?? this.aiQuota().day);
      return "这是我今天的复习记录：\n" + recap.lines.join("\n") + "\n请给 3 条明天优先做什么的建议，每条一句话。";
    }
    if (action === "plan") {
      const task = (input.question ?? "").trim();
      if (!task) throw new WebError(400, "no_task", "要拆解的任务为空。");
      return "把这条备考任务拆成 3 到 5 个可执行步骤，每步一句话：\n" + task.slice(0, 500);
    }
    const context = await this.aiCardContext(cardId);
    const parts = [context.text];
    if (action === "explain") parts.push("用三句话讲清这道题的考点和判断步骤。");
    else if (action === "mistake") parts.push("如果选错了，最可能错在哪一步？给一个自检动作。");
    else if (action === "hook") parts.push("给一个不超过 20 字的记忆口诀，并说明它对应题目哪一部分。");
    else if (action === "similar") parts.push("出 3 道同考点、换数字的同类题，只给题目和答案，不要解析。");
    else parts.push("针对这张卡给一句复习建议。");
    return parts.join("\n");
  }



  async getPack(request: WebPackRequest): Promise<WebPack> {
    const now = Date.now();
    const day = dayOfInstant(now);
    const settings = this.store.settings;
    const rule: AnswerRule = answerRuleFrom(settings);
    const picked = this.packScope(request, now);
    const cards: WebPackCard[] = [];
    for (const id of picked.ids.slice(0, request.limit)) {
      const card = this.store.card(id);
      if (!card || card.suspended) continue;
      const view = await this.getCard(id);
      cards.push({
        id: card.id,
        deck: card.deck,
        kind: view.kind,
        tags: view.tags,
        promptHtml: view.promptHtml,
        bodyHtml: view.bodyHtml,
        options: view.options,
        multi: view.multi,
        blanks: view.blanks,
        inlineBlank: view.inlineBlank,
        trueFalse: view.trueFalse,
        canAutoGrade: view.canAutoGrade,
        content: (card.content ?? { kind: "recall" }) as CardContent,
        reveal: await this.revealOf(card),
      });
    }
    const assets = assetPathsOfPack(cards);
    const snapshot = this.snapshotSafe();
    return {
      packId: packIdOf(cards.map((card) => card.id), now),
      generatedAt: now,
      serverVersion: this.plugin.manifest.version,
      deck: request.deck,
      scope: request.scope,
      scopeLabel: picked.label,
      totalMatched: picked.ids.length,
      rule,
      ratios: { blank: ratioRuleFor(rule, "blank"), short: ratioRuleFor(rule, "short") },
      ratings: { correctRating: settings.correctRating, wrongRating: settings.wrongRating },
      counts: this.plan(request.deck).counts,
      today: {
        answered: this.store.answeredOn(day).size,
        goal: snapshot?.dailyGoal ?? settings.dailyGoalCards,
      },
      series: daySeries(this.store.reviewEntries as unknown as GameReview[], day, 14) as WebDayPoint[],
      decks: this.deckCounts(now),
      cards,
      tasks: await this.getTasks(),
      assets,
      estimatedBytes: estimatePackBytes(cards, assets.length),
    };
  }

  /**
   * One self-contained page for a phone with no network at all.
   *
   * This is the answer to "the computer is off": a pack alone still asks the
   * LAN for images and for the answer, whereas this snapshot is finished HTML.
   * The byte budget is enforced here rather than in the browser, because only
   * the server can skip an oversized illustration before it is encoded.
   */
  async getOfflineSnapshot(request: WebPackRequest): Promise<OfflineSnapshot> {
    const limit = asOfflineLimit(request.limit ?? DEFAULT_PACK_CARDS, DEFAULT_PACK_CARDS);
    const pack = await this.getPack({ ...request, limit });
    const images: OfflineImage[] = [];
    let skippedAssets = 0;
    let budget = 0;
    // The offline page can also open a list, so the membership travels with it --
    // but only the cards that actually made it into the pack.
    const packIds = new Set(pack.cards.map((card) => card.id));
    const listCards: Record<string, string[]> = {};
    for (const list of this.store.cardLists) {
      const ids = list.cardIds.filter((id) => packIds.has(id));
      if (ids.length) listCards[list.id] = ids;
    }
    // A list whose cards are all outside this pack is a dead entry in the file:
    // it would open a page saying 0 张. Carrying only the lists that survived
    // keeps the banner's count honest and the file smaller.
    const lists = (await this.getLists()).lists.filter((list) => listCards[list.id]);
    // The card text itself is part of the file too. Counting only the images
    // let a 500-card download land at 26 MB while the page promised 24.
    const textBytes = JSON.stringify(pack.cards).length + JSON.stringify(listCards).length;
    for (const path of pack.assets) {
      const asset = await this.getAsset(path).catch(() => null);
      if (!asset) {
        skippedAssets += 1;
        continue;
      }
      const dataUrl = dataUrlOf(asset.bytes, asset.contentType);
      if (!dataUrl) {
        skippedAssets += 1;
        continue;
      }
      if (textBytes + budget + dataUrl.length > MAX_OFFLINE_BYTES) {
        skippedAssets += 1;
        continue;
      }
      budget += dataUrl.length;
      images.push({ path, dataUrl });
    }
    const dashboard = await this.getDashboard(request.deck);
    return {
      pack: { ...pack, cards: inlinePackAssets(pack.cards, images) },
      dashboard,
      lists,
      listCards,
      skippedAssets,
      generatedAt: Date.now(),
    };
  }

  /**
   * Which cards a download covers, and what to call it.
   *
   * "全部" is the case that used to be impossible: the queue is capped by the
   * day's new/review limits, so downloading "everything" has to read the card
   * set, not the plan. Each scope keeps the order the person would expect --
   * earliest due first -- so a partial download is the most urgent part.
   */
  private packScope(request: WebPackRequest, now: number): { ids: string[]; label: string } {
    const order = (cards: Card[]): Card[] => this.sortCards(cards, "due");
    if (request.scope === "card") {
      const card = request.cardId ? this.store.card(request.cardId) : null;
      if (!card || card.suspended) throw new WebError(404, "no_card", "找不到这张卡。");
      return { ids: [card.id], label: "单张卡片" };
    }
    if (request.scope === "list") {
      const list = this.store.cardLists.find((candidate) => candidate.id === request.listId);
      if (!list) throw new WebError(404, "no_list", "找不到这个卡列表。");
      const ids = list.cardIds.filter((id) => {
        const card = this.store.card(id);
        return !!card && !card.suspended;
      });
      return { ids, label: list.name };
    }
    if (request.scope === "deck") {
      const decks = this.deckFilter(request.deck);
      const cards = this.store.allCards.filter((card) => !card.suspended && (!decks.length || decks.includes(card.deck)));
      return { ids: order(cards).map((card) => card.id), label: decks.join(" / ") || "全部卡片" };
    }
    if (request.scope === "filter") {
      const query: WebCardQuery = {
        q: request.q ?? "",
        deck: request.deck,
        state: request.state ?? "",
        kind: request.kind ?? "",
        tag: request.tag ?? "",
        sort: request.sort ?? "due",
        list: request.listId ?? "",
        offset: 0,
        limit: 0,
      };
      const cards = this.filterCards(query, now).filter((card) => !card.suspended);
      const label = [query.q ? "搜索：" + query.q : "", query.deck ? "牌组：" + query.deck : "", query.state ? "状态：" + query.state : ""]
        .filter(Boolean)
        .join(" · ") || "当前筛选";
      return { ids: this.sortCards(cards, query.sort).map((card) => card.id), label };
    }
    const cards = this.store.allCards.filter((card) => !card.suspended);
    return { ids: order(cards).map((card) => card.id), label: "全部卡片" };
  }

  async syncReviews(events: SyncReviewEvent[]): Promise<WebSyncResult> {
    const now = Date.now();
    let ledger = this.loadLedger();
    const skipped: SyncSkipped[] = [];
    let applied = 0;
    const timeline = sortByTime(events.map((event) => ({ ...event, time: event.reviewedAt })));
    for (const event of timeline) {
      if (ledgerHas(ledger, event.eventId)) {
        skipped.push({ eventId: event.eventId, reason: "duplicate" });
        continue;
      }
      const card = this.store.card(event.cardId);
      if (!card) {
        skipped.push({ eventId: event.eventId, reason: "missing" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "missing", ref: event.cardId }, now);
        continue;
      }
      if (card.suspended) {
        skipped.push({ eventId: event.eventId, reason: "suspended" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "suspended", ref: event.cardId }, now);
        continue;
      }
      const last = card.lastReview ? Date.parse(card.lastReview) : 0;
      if (last && last > event.reviewedAt) {
        skipped.push({ eventId: event.eventId, reason: "stale" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "stale", ref: event.cardId }, now);
        continue;
      }
      // A crash between the review write and the ledger write leaves an entry
      // the ledger does not know about; the log itself is the second witness.
      const duplicate = this.store.reviewEntries.some((entry) =>
        entry.cardId === event.cardId
        && entry.rating === event.rating
        && Date.parse(entry.reviewedAt) === event.reviewedAt);
      if (duplicate) {
        skipped.push({ eventId: event.eventId, reason: "duplicate" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "duplicate", ref: event.cardId }, now);
        continue;
      }
      const outcome = this.plugin.answerCard(event.cardId, event.rating, event.durationMs, {
        judgedBy: event.judgedBy,
        response: event.response,
        override: event.override,
        offline: true,
      }, new Date(event.reviewedAt));
      if (!outcome) {
        skipped.push({ eventId: event.eventId, reason: "bad" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "bad", ref: event.cardId }, now);
        continue;
      }
      applied += 1;
      ledger = ledgerSet(ledger, event.eventId, { at: event.reviewedAt, kind: "review", result: "applied", ref: event.cardId }, now);
    }
    this.saveLedger(ledger);
    return { applied, skipped, serverTime: now };
  }

  async syncTasks(events: SyncTaskEvent[]): Promise<WebSyncResult> {
    const now = Date.now();
    let ledger = this.loadLedger();
    const skipped: SyncSkipped[] = [];
    let applied = 0;
    const api = getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api || typeof api.toggleTask !== "function") {
      throw new WebError(503, "todo_missing", "任务插件当前不可用。");
    }
    const timeline = sortByTime(events.map((event) => ({ ...event, time: event.at })));
    for (const event of timeline) {
      if (ledgerHas(ledger, event.eventId)) {
        skipped.push({ eventId: event.eventId, reason: "duplicate" });
        continue;
      }
      const groups = await this.taskGroups();
      const found = groups ? findTask(groups, event.taskId) : null;
      if (!found) {
        skipped.push({ eventId: event.eventId, reason: "missing" });
        ledger = ledgerSet(ledger, event.eventId, { at: event.at, kind: "task", result: "missing", ref: event.taskId }, now);
        continue;
      }
      if (isComplete(found.task) !== event.targetDone) {
        const toggled = await api.toggleTask(event.taskId);
        if (!toggled.ok) {
          skipped.push({ eventId: event.eventId, reason: "stale" });
          ledger = ledgerSet(ledger, event.eventId, { at: event.at, kind: "task", result: "stale", ref: event.taskId }, now);
          continue;
        }
      }
      applied += 1;
      ledger = ledgerSet(ledger, event.eventId, { at: event.at, kind: "task", result: "applied", ref: event.taskId }, now);
    }
    this.saveLedger(ledger);
    return { applied, skipped, serverTime: now };
  }

  async addTask(input: WebTaskInput): Promise<{ ok: boolean; id: string; path: string }> {
    const api = getApi<TodoApi>(this.app, PLUGIN_IDS.todo, TODO_API_VERSION);
    if (!api || typeof api.addTask !== "function") throw new WebError(503, "todo_missing", "任务插件当前不可用。");
    const priorities = new Set<TodoPriority>(["highest", "high", "medium", "low", "lowest"]);
    const priority = input.priority && priorities.has(input.priority as TodoPriority)
      ? input.priority as TodoPriority
      : null;
    const spec: TodoTaskSpec = {
      description: input.title,
      due: input.due ?? null,
      priority,
      tags: input.tags ?? [],
    };
    const result = await api.addTask(spec);
    return { ok: Boolean(result.id), id: result.id, path: result.path };
  }

  async getAsset(requested: string): Promise<WebAsset | null> {
    const path = requested.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!path || path.split("/").some((part) => part === ".." || part === ".")) return null;
    if (!ASSET_EXT.test(path)) return null;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    const extension = file.extension.toLowerCase();
    const contentType = IMAGE_MIME[extension];
    if (!contentType) return null;
    const buffer = await this.app.vault.readBinary(file);
    return { bytes: new Uint8Array(buffer), contentType };
  }
}
