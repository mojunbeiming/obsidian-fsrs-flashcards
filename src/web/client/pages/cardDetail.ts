/**
 * One card, in full: prompt, answer, explanation, and the ways out.
 *
 * The answer is fetched, not carried in the list payload: the list is what a
 * phone scrolls quickly, and shipping every answer with it would double the
 * bytes for a screen nobody is reading yet.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebListRef, WebOption, WebReveal } from "../../protocol";
import { go, skeleton, toast } from "../store";
import { el, raw } from "../ui/dom";
import { icon } from "../ui/icons";
import { pageHeader } from "../ui/page";
import { dayLabel, dayOf } from "../ui/format";
import { setCurrentCard } from "../lib/context";
import { attachTip } from "../ui/tip";
import { mountExplanation } from "../ui/explanation";
import { logEvent } from "../lib/log";
import { findPackCard } from "../offline/db";

/** What the screen needs, however it got here: online or out of a pack. */
interface DetailView {
  deck: string;
  kind: string;
  tags: string[];
  promptHtml: string;
  options: WebOption[] | null;
  revealed: WebReveal | null;
  /** Online only: an offline pack card does not carry these. */
  state?: string;
  dueIso?: string;
  lists?: WebListRef[];
}

const STATE_LABEL: Record<string, string> = {
  new: "新卡",
  learning: "学习中",
  review: "复习",
  relearning: "重学",
  suspended: "已暂停",
};

const KIND_LABEL: Record<string, string> = {
  choice: "选择题",
  blank: "填空题",
  recall: "自评题",
  truefalse: "判断题",
  short: "简答题",
  essay: "论述题",
  custom: "自定义",
};

export async function cardDetailPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const id = context.params.get("id") ?? "";
  const host = el("div", "page page-card-detail");
  host.appendChild(skeleton(3));
  if (!id) {
    host.replaceChildren(notFound("没有指定卡片。"));
    return host;
  }

  let view: DetailView | null = null;
  let offline = false;
  try {
    const card = await api.card(id);
    let revealed: WebReveal | null = null;
    try {
      revealed = await api.reveal(id);
    } catch (caught) {
      logEvent("warn", "card", "答案加载失败", { id, error: caught instanceof Error ? caught.message : String(caught) });
    }
    view = {
      deck: card.deck,
      kind: card.kind,
      tags: card.tags,
      promptHtml: card.promptHtml,
      options: card.options,
      revealed,
      state: card.state,
      dueIso: card.due,
      lists: card.lists,
    };
  } catch (caught) {
    if (caught instanceof OfflineError) {
      // Offline is not a dead end any more: a downloaded pack carries the
      // rendered question and its answer, which is exactly what this screen
      // shows. Reading a card with the computer switched off is the point.
      const found = await findPackCard(id).catch(() => null);
      if (found) {
        const packed = found.card;
        offline = true;
        view = {
          deck: packed.deck,
          kind: packed.kind,
          tags: packed.tags,
          promptHtml: packed.promptHtml,
          options: packed.options,
          revealed: packed.reveal ?? null,
        };
      } else {
        host.replaceChildren(notFound("连不上电脑，这个离线包里也没有这张卡。"));
        return host;
      }
    } else if (caught instanceof ApiError) {
      host.replaceChildren(notFound(caught.message));
      return host;
    } else {
      host.replaceChildren(notFound("这张卡打不开了。"));
      return host;
    }
  }
  if (!view) {
    host.replaceChildren(notFound("这张卡打不开了。"));
    return host;
  }
  const card = view;
  setCurrentCard(id, card.deck);

  const head = pageHeader({
    eyebrow: card.deck,
    title: "这道题",
    subtitle: (KIND_LABEL[card.kind] ?? card.kind) + (card.tags.length ? " · #" + card.tags.slice(0, 4).join(" #") : ""),
  });

  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => {
    if (history.length > 1) history.back();
    else go("cards");
  });
  head.appendChild(back);
  host.replaceChildren(head);

  const body = el("div", "page-body card-detail-body");
  const prompt = el("section", "card prompt-card");
  prompt.appendChild(raw(card.promptHtml, "card-prompt"));
  if (card.options && card.options.length) {
    const options = el("ol", "options options-static");
    card.options.forEach((option, index) => {
      const letter = String.fromCharCode(65 + index);
      options.appendChild(el("li", "option-static", letter + " " + option.text));
    });
    prompt.appendChild(options);
  }
  body.appendChild(prompt);

  // Where this card sits, in words: a due date as a civil day, the scheduler
  // state, and the lists it was filed into (each one opens the library on it).
  const lists = card.lists ?? [];
  if (card.state || card.dueIso || lists.length) {
    const facts = el("div", "card-facts");
    if (card.state) {
      facts.appendChild(el("span", "chip", STATE_LABEL[card.state] ?? card.state));
    }
    if (card.dueIso) {
      const label = dayLabel(card.dueIso.slice(0, 10), dayOf(new Date()));
      facts.appendChild(el("span", "chip", "到期 · " + label));
    }
    for (const list of lists) {
      const chip = el("button", "chip chip-button card-fact-list", "# " + list.name);
    attachTip(chip, () => "在卡片库按「" + list.name + "」筛选");
      chip.type = "button";
      chip.setAttribute("aria-label", "在卡片库打开卡列表 " + list.name);
      chip.addEventListener("click", () => go("cards", { list: list.id }));
      facts.appendChild(chip);
    }
    body.appendChild(facts);
  }

  if (card.revealed) {
    const answer = el("section", "card answer-card");
    answer.appendChild(el("h2", "section-title", "答案"));
    answer.appendChild(raw(card.revealed.answerHtml, "card-body"));
    if (card.revealed.explanationHtml || card.revealed.explanationBlocks?.length) {
      answer.appendChild(el("h2", "section-title", "解析"));
      mountExplanation(answer, card.revealed);
    }
    body.appendChild(answer);
  } else {
    const note = el("p", "muted small", "答案暂时取不到，可能是网络问题。");
    body.appendChild(note);
  }

  const actions = el("div", "detail-actions");
  if (offline) {
    // Three actions that all need the server (AI, download, deck practice) are
    // worse than no actions: they would each fail with the same banner. Offer
    // the one thing that still works, and say why the rest is gone.
    const resume = el("button", "btn btn-primary");
    resume.type = "button";
    resume.appendChild(icon("cards", 18));
    resume.appendChild(el("span", "", "用离线卡包复习"));
    resume.addEventListener("click", () => go("review", { offline: "1" }));
    actions.appendChild(resume);
    body.appendChild(actions);
    body.appendChild(el("p", "muted small", "离线：AI 解释、下载和按牌组复习都需要连上电脑。"));
    host.appendChild(body);
    return host;
  }

  const ai = el("button", "btn btn-primary");
  ai.type = "button";
  ai.appendChild(icon("spark", 18));
  ai.appendChild(el("span", "", "AI 解释"));
  ai.addEventListener("click", () => go("ai", { action: "explain", cardId: id }));
  actions.appendChild(ai);

  const download = el("button", "btn btn-ghost");
  download.type = "button";
  download.appendChild(icon("download", 18));
  download.appendChild(el("span", "", "下载这张"));
  download.addEventListener("click", () => go("downloads", { scope: "card", card: id }));
  actions.appendChild(download);

  const practice = el("button", "btn btn-ghost");
  practice.type = "button";
  practice.appendChild(icon("cards", 18));
  practice.appendChild(el("span", "", "去复习"));
  practice.addEventListener("click", () => go("review", { deck: card.deck }));
  actions.appendChild(practice);

  body.appendChild(actions);
  host.appendChild(body);
  return host;
}

function notFound(message: string): HTMLElement {
  const host = el("div", "page page-card-detail");
  const head = pageHeader({ title: "卡片" });
  host.appendChild(head);
  const card = el("div", "card notice notice-warn");
  card.appendChild(el("p", "notice-text", message));
  const back = el("button", "btn btn-primary", "回到卡片库");
  back.type = "button";
  back.addEventListener("click", () => go("cards"));
  card.appendChild(back);
  host.appendChild(card);
  return host;
}

export { toast };