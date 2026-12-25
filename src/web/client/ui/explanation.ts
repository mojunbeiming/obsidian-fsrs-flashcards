/**
 * The five-part explanation, laid out as blocks.
 *
 * The desktop pane splits 结论 / 为什么 / 动作 / 坑 / 例 before rendering.
 * The phone used to get one HTML blob, which collapsed the structure back
 * into a wall of text. This renders the pre-split blocks the server now
 * sends, and falls back to the old blob for packs downloaded before the
 * split existed.
 */

import type { WebExplBlock, WebReveal } from "../../protocol";
import { el, raw } from "./dom";

const TONE: Record<WebExplBlock["key"], string> = {
  conclusion: "is-conclusion",
  why: "is-why",
  action: "is-action",
  pitfall: "is-pitfall",
  example: "is-example",
  raw: "is-raw",
};

function blockNode(block: WebExplBlock): HTMLElement {
  const node = el("section", "w-expl-block " + TONE[block.key]);
  if (block.label) {
    const head = el("div", "w-expl-head");
    head.appendChild(el("span", "w-expl-mark"));
    head.appendChild(el("h3", "w-expl-label", block.label));
    node.appendChild(head);
  }
  if (block.items && block.items.length) {
    const list = block.key === "pitfall" ? el("ul", "w-expl-list") : el("ol", "w-expl-steps");
    for (const item of block.items) {
      const li = el("li", "w-expl-item");
      li.appendChild(raw(item, "w-expl-body"));
      list.appendChild(li);
    }
    node.appendChild(list);
  } else if (block.html) {
    node.appendChild(raw(block.html, "w-expl-body"));
  }
  return node;
}

/** Append a reveal's explanation, blocks first and HTML as the fallback. */
export function mountExplanation(host: HTMLElement, reveal: WebReveal): void {
  const blocks = reveal.explanationBlocks;
  if (blocks && blocks.length) {
    const wrap = el("div", "w-expl");
    for (const block of blocks) wrap.appendChild(blockNode(block));
    host.appendChild(wrap);
    return;
  }
  if (reveal.explanationHtml) host.appendChild(raw(reveal.explanationHtml, "w-expl w-expl-fallback"));
}
