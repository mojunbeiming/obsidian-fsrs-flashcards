/**
 * The knowledge-point tree: modules -> training groups -> cards.
 *
 * The unit of diagnosis is the card list, not the deck. A deck says "图形推理"
 * and that is a subject, not a skill; a list says "图推·面与数量(5)" and that is
 * something a person can either do or not do. The tree therefore treats lists
 * as nodes, keeps a card in exactly one node (the narrowest list that holds
 * it), and invents tag-based nodes for cards no list covers yet.
 *
 * Pure: cards and lists in, a tree out. No Obsidian, no clock, no I/O.
 */
import type { Card, CardList } from "./types";

export interface SkillNode {
  /** List id, or "tag:<module>::<group>" for a node inferred from tags. */
  id: string;
  /** What the UI shows. A list name keeps its own wording. */
  label: string;
  /** Deck short name, used as the outer grouping. */
  module: string;
  /** Second tag, used as a subtitle. Empty when the cards carry only one. */
  group: string;
  /** The cards assigned to this node, narrowest list first. */
  cardIds: string[];
  /** Sum of the per-card targets; 0 when none of the cards has one. */
  targetSeconds: number;
  /** True when no card list covered these cards and tags had to stand in. */
  inferred: boolean;
}

export interface SkillModule {
  name: string;
  nodeIds: string[];
}

export interface SkillTree {
  nodes: SkillNode[];
  /** cardId -> nodeId. Every card in the input ends up here. */
  byCard: Map<string, string>;
  modules: SkillModule[];
}

/**
 * A summary group is a list that holds most of a module so it can be studied in
 * one sitting. It is useful for training and useless for diagnosis -- "your
 * 速算 ability" would swallow ten skills -- so it never becomes a node.
 */
const AGGREGATE_NAME = /（全部）|\(全部\)|混练|能力卡|套卷|综合卷/;

const PRIORITY_TAG = /^P\d$/;

/** Short names used in decks and tags, normalised to one module name. */
export const MODULE_ALIAS: Record<string, string> = {
  图推: "图形推理",
  图形: "图形推理",
  资料: "资料分析",
  定义: "定义判断",
  类比: "类比推理",
  逻辑: "逻辑判断",
  数量: "数量关系",
  言语: "言语理解",
  常识: "常识判断",
  政治: "政治理论",
  时政: "时政",
  申论: "申论",
  速算: "速算",
};

/** The module a deck belongs to, with the aliases folded together. */
export function moduleOfDeck(deck: string): string {
  const parts = String(deck ?? "").split("::").filter((part) => part.trim().length > 0);
  const raw = (parts[parts.length - 1] ?? "").trim();
  return MODULE_ALIAS[raw] ?? (raw || "未分模块");
}

/** Read a target from the "⏱25s｜..." prefix the study index writes. */
export function parseTargetSeconds(text: string | undefined | null): number | null {
  if (!text) return null;
  const match = /⏱\s*(\d{1,4})\s*s/.exec(text);
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/** The stored target, or one recoverable from the cached preview. */
export function targetSecondsOfCard(card: Card): number | null {
  if (typeof card.targetSeconds === "number" && card.targetSeconds > 0) return card.targetSeconds;
  return parseTargetSeconds(card.preview);
}

/** The second tag, ignoring the module and the P0/P1 priority marker. */
function groupOfCard(card: Card, module: string): string {
  for (const tag of card.tags ?? []) {
    const clean = String(tag ?? "").trim();
    if (!clean || PRIORITY_TAG.test(clean)) continue;
    if (MODULE_ALIAS[clean] === module || clean === module) continue;
    return clean;
  }
  return "未分组";
}

function targetSum(cardIds: string[], cards: Map<string, Card>): number {
  let total = 0;
  for (const id of cardIds) {
    const card = cards.get(id);
    if (!card) continue;
    const seconds = targetSecondsOfCard(card);
    if (seconds !== null) total += seconds;
  }
  return total;
}

/**
 * Build the tree.
 *
 * A card can sit in several lists -- a skill list, a day plan, a mixed drill.
 * Assigning it to all of them would count one answer twice in two skills, so
 * each card belongs to the *narrowest* non-aggregate list that holds it. Lists
 * are still returned in full for training; only diagnosis is exclusive.
 */
export function buildSkillTree(cards: readonly Card[], lists: readonly CardList[]): SkillTree {
  const cardMap = new Map<string, Card>();
  for (const card of cards) cardMap.set(card.id, card);

  const declared = lists
    .map((list) => ({
      list,
      ids: (list.cardIds ?? []).filter((id) => cardMap.has(id)),
    }))
    .filter((entry) => entry.ids.length > 0 && !AGGREGATE_NAME.test(entry.list.name));

  const byCard = new Map<string, string>();
  for (const cardId of cardMap.keys()) {
    let best: { id: string; count: number } | null = null;
    for (const entry of declared) {
      if (!entry.ids.includes(cardId)) continue;
      if (!best || entry.ids.length < best.count) best = { id: entry.list.id, count: entry.ids.length };
    }
    if (best) byCard.set(cardId, best.id);
  }

  const nodes: SkillNode[] = [];
  for (const entry of declared) {
    const assigned = entry.ids.filter((id) => byCard.get(id) === entry.list.id);
    if (assigned.length === 0) continue;
    const first = cardMap.get(assigned[0] as string);
    if (!first) continue;
    const module = moduleOfDeck(first.deck);
    nodes.push({
      id: entry.list.id,
      label: entry.list.name,
      module,
      group: groupOfCard(first, module),
      cardIds: assigned,
      targetSeconds: targetSum(assigned, cardMap),
      inferred: false,
    });
  }

  // Cards that no list holds -- typically the newest generated cards before the
  // lists are rebuilt -- still need somewhere to be counted.
  const inferred = new Map<string, SkillNode>();
  for (const [cardId, card] of cardMap) {
    if (byCard.has(cardId)) continue;
    const module = moduleOfDeck(card.deck);
    const group = groupOfCard(card, module);
    const id = "tag:" + module + "::" + group;
    const existing = inferred.get(id);
    if (existing) {
      existing.cardIds.push(cardId);
      const seconds = targetSecondsOfCard(card);
      if (seconds !== null) existing.targetSeconds += seconds;
    } else {
      inferred.set(id, {
        id,
        label: module + "·" + group,
        module,
        group,
        cardIds: [cardId],
        targetSeconds: targetSecondsOfCard(card) ?? 0,
        inferred: true,
      });
    }
    byCard.set(cardId, id);
  }
  nodes.push(...inferred.values());

  const order: string[] = [];
  const byModule = new Map<string, SkillNode[]>();
  for (const node of nodes) {
    if (!byModule.has(node.module)) {
      byModule.set(node.module, []);
      order.push(node.module);
    }
    (byModule.get(node.module) as SkillNode[]).push(node);
  }
  const modules = order.map((name) => ({
    name,
    nodeIds: (byModule.get(name) as SkillNode[]).map((node) => node.id),
  }));

  return { nodes, byCard, modules };
}

/** The node a card belongs to, or undefined for an unknown card. */
export function nodeForCard(tree: SkillTree, cardId: string): SkillNode | undefined {
  const id = tree.byCard.get(cardId);
  if (!id) return undefined;
  return tree.nodes.find((node) => node.id === id);
}
