/**
 * The deck hierarchy, and the rules for moving things around inside it.
 *
 * A deck is a path, not an entity: `考研英语::词根词缀` is a card field, and the
 * tree is derived from those strings every time it is shown. There is no deck
 * list to keep in step with the cards, which is what makes it impossible for the
 * two to disagree -- the failure mode of a stored tree is a deck that exists in
 * the sidebar with nothing in it, or cards in a deck the sidebar has never heard
 * of.
 *
 * That choice pushes all the difficulty into `moveDeck`, because renaming a deck
 * means rewriting the prefix of every card under it. Doing that by hand is how a
 * rename ends up half-applied -- the deck renamed, its children orphaned one
 * level up -- so the rules live here, where they are testable.
 *
 * Pure: strings in, strings out, no Obsidian.
 */

/** The separator between deck levels, matching Anki. */
export const DECK_SEPARATOR = "::";

/** The segment shown when a card has no deck at all. */
export const ROOT_DECK = "Default";

export interface FlatCard {
  id: string;
  deck: string;
}

export interface DeckNode {
  /** This level's own name, e.g. `词根词缀`. */
  name: string;
  /** The full path, e.g. `考研英语::词根词缀`. Unique, and the node's key. */
  path: string;
  children: DeckNode[];
  /** Cards filed *directly* in this deck, not in its children. */
  cards: FlatCard[];
  /** Cards in this deck and everything under it. */
  total: number;
}

/** Split a path into its levels, dropping empty segments. */
export function deckSegments(path: string): string[] {
  return (path ?? "")
    .split(DECK_SEPARATOR)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/** A deck name that always has at least one level. */
export function normalizeDeckPath(path: string | null | undefined): string {
  const segments = deckSegments(path ?? "");
  return segments.length ? segments.join(DECK_SEPARATOR) : ROOT_DECK;
}

/** The parent path, or null for a top-level deck. */
export function parentPath(path: string): string | null {
  const segments = deckSegments(path);
  if (segments.length <= 1) return null;
  return segments.slice(0, -1).join(DECK_SEPARATOR);
}

/** The last level of a path, which is what a tree row shows. */
export function leafName(path: string): string {
  const segments = deckSegments(path);
  return segments.length ? segments[segments.length - 1] : ROOT_DECK;
}

/** True when `path` is `ancestor` or below it. */
export function isWithin(path: string, ancestor: string): boolean {
  const inner = deckSegments(path);
  const outer = deckSegments(ancestor);
  if (outer.length > inner.length) return false;
  return outer.every((segment, index) => segment === inner[index]);
}

/**
 * Should subdecks sort before or after the cards in a deck?
 *
 * Not cosmetic: this is the difference between "all my cards are at the top of
 * each deck" and "I scroll past a dozen cards to reach the next subdeck". Both
 * are legitimate, so it is a setting rather than a decision made here.
 */
export type TreeOrder = "decks-first" | "cards-first";

/**
 * Build the tree from the cards.
 *
 * A deck that holds cards *and* has children appears as a node with both, which
 * is what makes "move these two cards up a level" expressible.
 */
export function buildDeckTree(
  cards: FlatCard[],
  options: { order?: TreeOrder } = {},
): DeckNode[] {
  const order: TreeOrder = options.order ?? "decks-first";
  const byPath = new Map<string, DeckNode>();
  const roots: DeckNode[] = [];

  const ensure = (path: string): DeckNode => {
    const found = byPath.get(path);
    if (found) return found;
    const node: DeckNode = { name: leafName(path), path, children: [], cards: [], total: 0 };
    byPath.set(path, node);
    const parent = parentPath(path);
    if (parent) ensure(parent).children.push(node);
    else roots.push(node);
    return node;
  };

  for (const card of cards) {
    const path = normalizeDeckPath(card.deck);
    ensure(path).cards.push({ id: card.id, deck: path });
  }

  const sort = (nodes: DeckNode[]): number => {
    for (const node of nodes) node.total = node.cards.length + sort(node.children);
    nodes.sort((a, b) => {
      const aLeaf = a.children.length === 0;
      const bLeaf = b.children.length === 0;
      if (aLeaf !== bLeaf) {
        if (order === "decks-first") return aLeaf ? 1 : -1;
        return aLeaf ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return nodes.reduce((sum, node) => sum + node.total, 0);
  };
  sort(roots);
  return roots;
}

/** Every node in the tree, depth first, in display order. */
export function walkDeckTree(roots: DeckNode[], visit: (node: DeckNode, depth: number) => void): void {
  const step = (nodes: DeckNode[], depth: number): void => {
    for (const node of nodes) {
      visit(node, depth);
      step(node.children, depth + 1);
    }
  };
  step(roots, 0);
}

/** Every deck path in the tree, for the move dialog and the deck picker. */
export function deckPaths(roots: DeckNode[]): string[] {
  const out: string[] = [];
  walkDeckTree(roots, (node) => out.push(node.path));
  return out;
}

export type MoveRefusal = "same-deck" | "into-own-subtree" | "invalid-name" | "empty-deck";

export type MoveCheck = { ok: true; path: string } | { ok: false; reason: MoveRefusal };

/**
 * The new path for a deck dragged under `targetParent`.
 *
 * A deck cannot be dropped inside itself. The check is not `path === target` but
 * "target is below path", because dropping `A` onto `A::B` would otherwise
 * produce `A::B::A` -- a deck that still exists, still holds its cards, and is
 * now its own ancestor. The tree renders that as a branch that never ends.
 */
export function moveDeck(path: string, targetParent: string | null): MoveCheck {
  const segments = deckSegments(path);
  if (!segments.length) return { ok: false, reason: "empty-deck" };
  const name = segments[segments.length - 1];
  const current = normalizeDeckPath(path);
  const parent = targetParent ? normalizeDeckPath(targetParent) : null;
  // Dropping a deck onto itself is the common no-op, and it must be reported as
  // "already there": a deck is trivially within itself, so the cycle check below
  // would otherwise call every no-op move a cycle and print a confusing reason.
  if (parent === current) return { ok: false, reason: "same-deck" };
  const target = parent ? `${parent}${DECK_SEPARATOR}${name}` : name;
  if (target === current) return { ok: false, reason: "same-deck" };
  if (parent && isWithin(parent, path)) return { ok: false, reason: "into-own-subtree" };
  return { ok: true, path: target };
}

/**
 * The prefix rewrite a deck move implies.
 *
 * Moving a deck means rewriting the prefix of every card beneath it; returning
 * the prefix rather than the cards keeps this module free of the store.
 */
export function deckMovePlan(
  path: string,
  targetParent: string | null,
): { ok: true; from: string; to: string } | { ok: false; reason: MoveRefusal } {
  const check = moveDeck(path, targetParent);
  if (!check.ok) return check;
  return { ok: true, from: normalizeDeckPath(path), to: check.path };
}

/** The path a card has once its deck moved from `from` to `to`. */
export function retargetDeck(cardDeck: string, from: string, to: string): string | null {
  const current = normalizeDeckPath(cardDeck);
  const source = normalizeDeckPath(from);
  if (!isWithin(current, source)) return null;
  if (current === source) return to;
  const rest = deckSegments(current).slice(deckSegments(source).length);
  return [to, ...rest].join(DECK_SEPARATOR);
}

/** A message for a refused move, in the interface language. */
export function moveRefusalMessage(reason: MoveRefusal): string {
  switch (reason) {
    case "same-deck":
      return "它已经在这个牌组里了。";
    case "into-own-subtree":
      return "不能把牌组移进它自己的子牌组里。";
    case "invalid-name":
      return `牌组名里不能再包含 ${DECK_SEPARATOR}。`;
    case "empty-deck":
      return "牌组不能是空名字。";
    default:
      return "这个移动不被允许。";
  }
}