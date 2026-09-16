/**
 * What the right-click menu offers, per module.
 *
 * One global menu is the thing to avoid: a card in the library, a deck row and
 * a blank pane are three different objects, and the useful actions for each
 * barely overlap. This module is the data half -- which actions exist, in which
 * order, greyed or not -- so the structure is testable without a DOM, and the
 * view half only has to map action ids onto methods it already has.
 *
 * Pure: no Obsidian import, no DOM, no clock.
 */

export type MenuSurface =
  | "library-card"
  | "library-deck"
  | "library-blank"
  | "review-card"
  | "review-blank"
  | "wrong-row"
  | "block-card"
  | "editor-selection";

export interface MenuEntry {
  action: string;
  title: string;
  icon?: string;
  /** Entries whose group differs from the previous one are separated. */
  group: number;
  /** Unavailable right now; shown greyed rather than failing on click. */
  disabled?: boolean;
}

export interface MenuInput {
  card?: {
    id: string;
    suspended: boolean;
    hasLinks: boolean;
    hasFile: boolean;
    /** This card is the only one still using its `^marker`. */
    lastOnBlock?: boolean;
    /** The card's question kind, so a kind-specific AI action can be greyed out. */
    questionKind?: string;
  };
  deck?: {
    path: string;
    hasCards: boolean;
    childCount: number;
    canResetOrder: boolean;
  };
  wrong?: {
    cardId: string | null;
  };
  /** On the review pane, whether "show answer" is currently meaningful. */
  canReveal?: boolean;
  /** The review queue is in a random order, so "shuffle again" applies. */
  randomOrder?: boolean;
}

/** The menu a module shows for one state. */
export function menuFor(surface: MenuSurface, input: MenuInput = {}): MenuEntry[] {
  const entries: MenuEntry[] = [];
  const add = (group: number, action: string, title: string, icon?: string, disabled?: boolean) => {
    entries.push(disabled === undefined ? { action, title, icon, group } : { action, title, icon, group, disabled });
  };

  switch (surface) {
    case "library-card": {
      const card = input.card;
      add(0, "study", "学习", "play");
      add(0, "restudy", "立即重学", "rotate-ccw");
      add(0, "edit", "编辑", "pencil");
      add(1, "link", "关联", "link");
      add(1, "unlink", "解除关联", "unlink", !card?.hasLinks);
      add(1, "source", "打开来源", "external-link", !card?.hasFile);
      add(1, "filter-deck", "只看同牌组");
      add(2, "move-deck", "移动到牌组");
      add(2, "tags", "编辑标签");
      add(3, "suspend", card?.suspended ? "恢复" : "暂停", card?.suspended ? "play" : "pause");
      add(3, "bury", "埋藏（今天不再出现）");
      // AI first in its own group: it edits the card, while the entries below
      // copy or destroy it, and mixing the two is how a mis-click costs work.
      add(4, "ai-explain", "AI 生成解析", "sparkles");
      add(4, "ai-keypoints", "AI 补全要点", "list-checks", card?.questionKind !== "essay");
      add(4, "ai-memory", "AI 写记忆口诀", "lightbulb");
      add(5, "copy-id", "复制卡片 id");
      add(5, "copy-prompt", "复制题面");
      add(6, "delete-marker", "删除无用的段落标记", "eraser", !card?.lastOnBlock);
      add(6, "delete", "删除", "trash");
      return entries;
    }
    case "library-deck": {
      const deck = input.deck;
      add(0, "new-card", "在这里新建卡片", "plus");
      add(0, "expand-all", "全部展开");
      add(0, "collapse-all", "全部折叠");
      add(1, "rename-deck", "重命名牌组");
      add(1, "reset-order", "重置顺序", undefined, !deck?.canResetOrder);
      add(2, "move-deck", "移动到");
      add(2, "delete-empty-deck", "删除空牌组", "trash", Boolean(deck?.hasCards));
      add(3, "filter-deck", "只看这个牌组");
      return entries;
    }
    case "library-blank":
      add(0, "new-card", "新建卡片", "plus");
      add(0, "rescan", "重新扫描全库", "refresh-cw");
      add(1, "expand-all", "全部展开");
      add(1, "collapse-all", "全部折叠");
      add(2, "open-settings", "打开设置", "settings");
      return entries;
    case "review-card": {
      const card = input.card;
      add(0, "reveal", "显示答案", "eye", input.canReveal === false);
      add(0, "undo", "撤销上一次作答", "rotate-ccw");
      add(0, "suspend", card?.suspended ? "恢复" : "暂停", card?.suspended ? "play" : "pause");
      add(0, "bury", "埋藏（今天不再出现）");
      add(1, "edit", "编辑这张卡", "pencil");
      add(1, "link", "关联", "link");
      add(1, "unlink", "解除关联", "unlink", !card?.hasLinks);
      add(1, "source", "打开来源", "external-link", !card?.hasFile);
      add(2, "copy-id", "复制卡片 id");
      return entries;
    }
    case "review-blank":
      add(0, "open-library", "打开卡片库", "gallery-vertical-end");
      add(0, "open-settings", "打开设置", "settings");
      add(1, "shuffle", "换一个随机顺序", "shuffle", !input.randomOrder);
      add(1, "rescan", "重新扫描", "refresh-cw");
      return entries;
    case "wrong-row":
      add(0, "study", "立即重学", "play");
      add(0, "open-library", "打开卡片库并定位");
      add(1, "undismiss-wrong", "从错题里划掉");
      add(1, "restore-wrong", "恢复");
      return entries;
    case "block-card":
      add(0, "study", "复习这张", "play");
      add(0, "edit", "编辑", "pencil");
      add(0, "source", "打开来源", "external-link");
      add(1, "unlink-block", "解除与这一段的关系", "unlink");
      return entries;
    case "editor-selection":
      // The editor's own context menu is Obsidian's (`editor-menu`); this
      // surface exists for completeness and contributes nothing here.
      return entries;
    default:
      return entries;
  }
}

/** `closest` result for one of our surfaces, or null when the event is not ours. */
function closestIn(target: HTMLElement, selector: string): HTMLElement | null {
  // No `instanceof HTMLElement`: this module must stay importable in Node so the
  // menu structure and the surface detection can be tested without a DOM.
  return target.closest(selector) as HTMLElement | null;
}

/**
 * Which module was right-clicked.
 *
 * Returns null when the target is not part of the card centre at all, or is an
 * input/button inside one -- the caller must **not** preventDefault in that
 * case, or the copy/paste menu inside an answer box disappears.
 */
export function detectSurface(target: HTMLElement, root: HTMLElement): { kind: MenuSurface; id?: string } | null {
  if (!root.contains(target)) return null;
  // Text fields and the row's action buttons keep their native menu.
  if (target.closest("input, textarea, select, [contenteditable='true']")) return null;
  if (target.closest(".sfc-row-actions")) return null;

  const cardRow = closestIn(target, "[data-card-id]");
  if (cardRow) return { kind: "library-card", id: cardRow.dataset.cardId };
  const deckRow = closestIn(target, "[data-deck-path]");
  if (deckRow) return { kind: "library-deck", id: deckRow.dataset.deckPath };
  const wrongRow = closestIn(target, "[data-wrong-id]");
  if (wrongRow) return { kind: "wrong-row", id: wrongRow.dataset.wrongId };
  const blockRow = closestIn(target, "[data-block-card-id]");
  if (blockRow) return { kind: "block-card", id: blockRow.dataset.blockCardId };
  const reviewCard = closestIn(target, "[data-review-card-id]");
  if (reviewCard) return { kind: "review-card", id: reviewCard.dataset.reviewCardId };

  // Only the two panes with a blank-area menu answer here. The studio and the
  // wrong list deliberately return null, so their background keeps Obsidian's
  // own menu instead of borrowing one that does not fit.
  const page = closestIn(target, "[data-tab]");
  if (page?.dataset.tab === "library") return { kind: "library-blank" };
  if (page?.dataset.tab === "review") return { kind: "review-blank" };
  return null;
}