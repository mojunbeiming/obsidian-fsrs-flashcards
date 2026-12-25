/**
 * The study assistant: a real conversation, grounded in the card you came from.
 *
 * The key still never lives in the phone's storage. Every turn is a request to
 * this plugin on the desktop, which owns the credential and decides whether a
 * quick action or a multi-turn chat is the right shape.
 *
 * The page is deliberately two columns on a desktop and one on a phone: the
 * left column is the instrument panel (is the model reachable, what card are we
 * talking about, which shortcut), the right column is the conversation. Keeping
 * the panel visible is what makes a failed request diagnosable instead of a
 * blank screen with a red toast.
 */

import { api, ApiError, OfflineError } from "../api";
import type { WebAiAction, WebAiChatInput, WebAiChatResult, WebAiProbe, WebAiStatus, WebCardView } from "../../protocol";
import { go, skeleton, toast } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";
import { pageHeader } from "../ui/page";
import { logEvent } from "../lib/log";

interface Turn {
  role: "user" | "assistant";
  text: string;
  at: number;
}

const NO_CARD = "未绑定卡片";

export async function aiPage(context: {
  params: URLSearchParams;
  rerender: () => void;
}): Promise<HTMLElement> {
  const host = el("div", "page page-ai w-page");
  host.appendChild(skeleton(2));

  let status: WebAiStatus | null = null;
  let loadError: string | null = null;
  try {
    status = await api.aiStatus();
  } catch (caught) {
    loadError = caught instanceof OfflineError ? "连不上电脑。AI 由电脑上的 Obsidian 提供，先确认它开着。" : "AI 状态读取失败。";
  }

  const wanted = context.params.get("action") ?? "";
  const cardId = context.params.get("cardId") ?? context.params.get("card") ?? "";
  const taskText = context.params.get("task") ?? "";

  host.replaceChildren();
  const head = pageHeader({
    title: "AI 学习助手",
    subtitle: "用电脑上配置的模型。回答不落到手机上，Key 也不离开电脑。",
    meta: status ? status.quota.used + " / " + status.quota.limit + " 次今日" : undefined,
  });
  const back = el("button", "btn btn-quiet btn-sm icon-btn");
  back.type = "button";
  back.setAttribute("aria-label", "返回");
  back.appendChild(icon("back", 18));
  back.addEventListener("click", () => {
    if (history.length > 1) history.back();
    else go("home");
  });
  head.appendChild(back);
  host.appendChild(head);

  if (loadError || !status) {
    const notice = el("div", "card notice notice-warn");
    notice.appendChild(el("p", "notice-text", loadError ?? "AI 暂时不可用。"));
    const retry = el("button", "btn btn-quiet btn-sm", "重试");
    retry.type = "button";
    retry.addEventListener("click", () => void go("ai", cardId ? { cardId } : {}));
    notice.appendChild(retry);
    host.appendChild(notice);
    return host;
  }

  const live = { status };
  let cardView: WebCardView | null = null;
  if (cardId) {
    cardView = await api.card(cardId).catch(() => null);
  }

  const layout = el("div", "w-ai-layout");
  const side = el("aside", "w-ai-side");
  const main = el("section", "w-ai-main");
  layout.appendChild(side);
  layout.appendChild(main);
  host.appendChild(layout);

  const turns: Turn[] = [];
  let busy = false;

  // ---- left column -------------------------------------------------------

  const statusHost = el("div", "w-ai-panel w-ai-connect");
  side.appendChild(statusHost);

  const contextHost = el("div", "w-ai-panel w-ai-context");
  side.appendChild(contextHost);

  const actionsHost = el("div", "w-ai-panel w-ai-actions");
  side.appendChild(actionsHost);

  const renderStatus = (): void => {
    const current = live.status;
    statusHost.replaceChildren();
    statusHost.appendChild(el("p", "w-ai-kicker", "MODEL"));

    const probe = current.probe;
    const state = probe ? (probe.ok ? "ok" : "bad") : (current.available ? "idle" : "off");
    const row = el("div", "w-ai-connect-row is-" + state);
    row.appendChild(el("span", "w-ai-dot"));
    const text = el("div", "w-ai-connect-text");
    text.appendChild(el("p", "w-ai-connect-title", probe ? (probe.ok ? "连接正常" : "连接失败") : current.available ? "尚未验证" : "未配置"));
    text.appendChild(el("p", "w-ai-connect-sub", current.label));
    row.appendChild(text);
    const test = el("button", "btn btn-quiet btn-sm", "测试");
    test.type = "button";
    test.title = "发一条只回 OK 的请求，验证 Key 是否真的能用";
    test.addEventListener("click", () => {
      test.disabled = true;
      test.textContent = "测试中…";
      void probeModel().finally(() => {
        test.disabled = false;
        test.textContent = "测试";
      });
    });
    row.appendChild(test);
    statusHost.appendChild(row);

    if (probe && !probe.ok) {
      const error = el("div", "w-ai-probe-error");
      error.appendChild(el("p", "w-ai-probe-message", probe.message));
      if (probe.hint) error.appendChild(el("p", "w-ai-probe-hint", probe.hint));
      statusHost.appendChild(error);
    } else if (probe?.ok) {
      statusHost.appendChild(el("p", "w-ai-probe-ok", "上次调用成功 · " + timeAgo(probe.at)));
    } else {
      statusHost.appendChild(el("p", "w-ai-probe-idle", current.available ? "还没有真正调用过模型。点「测试」验一次，别等答题时才发现 Key 过期。" : current.message));
    }

    const facts = el("dl", "w-ai-facts");
    facts.appendChild(fact("模型", current.model || "—"));
    facts.appendChild(fact("来源", current.provider === "builtin" ? "本插件 Key" : current.provider === "host" ? "AI Host" : "未配置"));
    facts.appendChild(fact("今日", current.quota.used + " / " + current.quota.limit));
    statusHost.appendChild(facts);

    if (current.secure && (current.provider === "builtin" || current.provider === "none")) {
      statusHost.appendChild(keyPanel());
    } else if (!current.secure) {
      statusHost.appendChild(el("p", "w-ai-fineprint", "换 Key 请用 HTTPS 地址打开这一页，http 会把密钥明文传过局域网。"));
    }
  };

  const keyPanel = (): HTMLElement => {
    const details = el("details", "w-ai-key");
    const summary = el("summary", "w-ai-key-summary", live.status.hasKey ? "换一个 Key / 模型" : "填入 Key");
    details.appendChild(summary);
    const body = el("div", "w-ai-key-body");
    const key = el("input", "input");
    key.type = "password";
    key.autocomplete = "off";
    key.placeholder = "sk-…（只发给本机，不写入网页存储）";
    body.appendChild(key);
    const base = el("input", "input");
    base.type = "url";
    base.placeholder = "接口地址，例如 api.deepseek.com";
    base.value = live.status.baseUrl;
    body.appendChild(base);
    const model = el("input", "input");
    model.type = "text";
    model.placeholder = "模型名，例如 deepseek-chat";
    model.value = live.status.model || "deepseek-flash";
    body.appendChild(model);
    const save = el("button", "btn btn-primary btn-sm", "验证并保存");
    save.type = "button";
    const note = el("p", "w-ai-key-note", "会先发一条只回 OK 的请求，通过才替换旧 Key。");
    save.addEventListener("click", () => {
      if (save.disabled) return;
      const value = key.value.trim();
      if (value.length < 8) {
        note.textContent = "Key 看起来不完整。";
        note.className = "w-ai-key-note is-bad";
        return;
      }
      save.disabled = true;
      note.textContent = "验证中…";
      note.className = "w-ai-key-note";
      void api.setAiKey({ key: value, baseUrl: base.value.trim(), model: model.value.trim() }).then((result) => {
        live.status = result.status;
        renderStatus();
        if (!result.ok) {
          const fresh = statusHost.querySelector(".w-ai-key-note");
          if (fresh) {
            fresh.textContent = result.error ?? "这组配置没有通过验证。";
            fresh.className = "w-ai-key-note is-bad";
          }
          return;
        }
        key.value = "";
        toast("Key 已验证并保存", "ok");
        logEvent("info", "ai", "key replaced from web page");
      }).catch((caught) => {
        note.textContent = caught instanceof OfflineError ? "连不上电脑。" : "保存失败，请重试。";
        note.className = "w-ai-key-note is-bad";
      }).finally(() => {
        save.disabled = false;
      });
    });
    body.appendChild(save);
    body.appendChild(note);
    details.appendChild(body);
    return details;
  };

  const renderContext = (): void => {
    contextHost.replaceChildren();
    contextHost.appendChild(el("p", "w-ai-kicker", "CONTEXT"));
    if (!cardView) {
      contextHost.appendChild(el("p", "w-ai-context-title", NO_CARD));
      contextHost.appendChild(el("p", "w-ai-context-body", "从卡片库点开一张卡，再点「AI 解释」，题目和解析会自动带进来。现在也可以直接问复习策略。"));
      const browse = el("button", "btn btn-quiet btn-sm", "去卡片库");
      browse.type = "button";
      browse.addEventListener("click", () => void go("cards"));
      contextHost.appendChild(browse);
      return;
    }
    const tags = el("div", "w-ai-context-tags");
    tags.appendChild(el("span", "chip tone-accent", cardView.deck));
    tags.appendChild(el("span", "chip", cardView.kind));
    contextHost.appendChild(tags);
    contextHost.appendChild(el("p", "w-ai-context-title", cardView.preview || cardView.id));
    if (cardView.lists.length) {
      contextHost.appendChild(el("p", "w-ai-context-body", "在 " + cardView.lists.map((list) => list.name).join("、") + " 里"));
    }
    const open = el("button", "btn btn-quiet btn-sm", "打开卡片");
    open.type = "button";
    open.addEventListener("click", () => void go("card", { id: cardView.id }));
    contextHost.appendChild(open);
  };

  const renderActions = (): void => {
    actionsHost.replaceChildren();
    actionsHost.appendChild(el("p", "w-ai-kicker", "SHORTCUTS"));
    const grid = el("div", "w-ai-action-grid");
    for (const action of live.status.actions) {
      const button = el("button", "w-ai-action", action.label);
      button.type = "button";
      button.title = action.hint;
      button.disabled = busy || (needsCard(action) && !cardView);
      button.addEventListener("click", () => runQuick(action));
      grid.appendChild(button);
    }
    actionsHost.appendChild(grid);
    actionsHost.appendChild(el("p", "w-ai-fineprint", "快捷动作会使用当前卡片。也可以在右侧连续追问。"));
  };

  // ---- right column -----------------------------------------------------

  const thread = el("div", "w-ai-thread");
  thread.setAttribute("role", "log");
  thread.setAttribute("aria-live", "polite");
  main.appendChild(thread);

  const errorHost = el("div", "w-ai-error-host");
  main.appendChild(errorHost);

  const composer = el("div", "w-ai-composer");
  const input = el("textarea", "w-ai-input");
  input.rows = 2;
  input.maxLength = 4000;
  input.placeholder = cardView ? "追问这张卡：为什么错、怎么记、还有哪些同类题…" : "问点什么，例如：图形推理怎么练更稳？";
  input.value = taskText;
  composer.appendChild(input);

  const tools = el("div", "w-ai-composer-tools");
  let imageToggle: HTMLInputElement | null = null;
  if (cardView) {
    const label = el("label", "w-ai-check");
    imageToggle = el("input");
    imageToggle.type = "checkbox";
    label.appendChild(imageToggle);
    label.appendChild(el("span", "", "带上题图"));
    label.title = "把卡片里的第一张图一起发给模型；模型不支持读图时会报错。";
    tools.appendChild(label);
  }
  const hint = el("span", "w-ai-send-hint", "Enter 发送 · Shift+Enter 换行");
  tools.appendChild(hint);
  const send = el("button", "btn btn-primary w-ai-send");
  send.type = "button";
  send.appendChild(icon("spark", 17));
  send.appendChild(el("span", "", "发送"));
  tools.appendChild(send);
  composer.appendChild(tools);
  main.appendChild(composer);

  // ---- behaviour --------------------------------------------------------

  const renderThread = (): void => {
    thread.replaceChildren();
    if (!turns.length) {
      const intro = el("div", "w-ai-intro");
      intro.appendChild(el("p", "w-ai-intro-title", cardView ? "这张卡，哪里没想通？" : "把问题说具体一点。"));
      intro.appendChild(el("p", "w-ai-intro-body", cardView
        ? "题目和解析已经带进上下文。可以问判断步骤、易错点，或者要一个能在考场里复述的口诀。"
        : "例如「今天 9 张卡的复盘给我三条明天的建议」「资料分析 30 张卡怎么排首轮」。"));
      thread.appendChild(intro);
      return;
    }
    for (const turn of turns) thread.appendChild(messageNode(turn));
    thread.scrollTop = thread.scrollHeight;
  };

  const refreshStatus = async (): Promise<void> => {
    try {
      live.status = await api.aiStatus();
      renderStatus();
      renderActions();
    } catch {
      // A status refresh is never worth interrupting an answer.
    }
  };

  const probeModel = async (): Promise<void> => {
    try {
      const probe = await api.aiProbe();
      live.status = { ...live.status, probe };
      renderStatus();
    } catch (caught) {
      toast(caught instanceof OfflineError ? "连不上电脑。" : "测试失败。", "warn");
    }
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    send.disabled = value;
    input.disabled = value;
    send.classList.toggle("is-busy", value);
    renderActions();
  };

  const clearError = (): void => {
    errorHost.replaceChildren();
  };

  const call = async (request: WebAiChatInput, userLabel?: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    clearError();
    if (userLabel) {
      turns.push({ role: "user", text: userLabel, at: Date.now() });
      renderThread();
    }
    const started = Date.now();
    try {
      const result = await api.aiChat(request);
      applyResult(result);
      if (result.ok) {
        turns.push({ role: "assistant", text: result.text, at: Date.now() });
        renderThread();
        logEvent("info", "ai", "AI 回答成功", { chat: Boolean(request.messages), ms: Date.now() - started });
        void refreshStatus();
      } else {
        showFailure(request, result.error ?? "这次没有得到回答。", result);
      }
    } catch (caught) {
      const message = caught instanceof OfflineError ? "连不上电脑。AI 请求没有发出去。" : caught instanceof ApiError ? caught.message : "请求失败。";
      showFailure(request, message, null);
      logEvent("warn", "ai", "AI 请求失败", { chat: Boolean(request.messages) });
    } finally {
      setBusy(false);
      input.focus();
    }
  };

  const applyResult = (result: WebAiChatResult): void => {
    if (result.probe) live.status = { ...live.status, probe: result.probe };
    live.status = { ...live.status, quota: { ...live.status.quota, used: live.status.quota.limit - result.remaining } };
    renderStatus();
  };

  const showFailure = (request: WebAiChatInput, message: string, result: WebAiChatResult | null): void => {
    errorHost.replaceChildren();
    const card = el("div", "w-ai-failure");
    const probe = result?.probe ?? live.status.probe;
    card.appendChild(el("p", "w-ai-failure-title", probe && !probe.ok ? errorTitle(probe) : "没有拿到回答"));
    card.appendChild(el("p", "w-ai-failure-body", message));
    if (probe?.hint) card.appendChild(el("p", "w-ai-failure-hint", probe.hint));
    if (probe?.code && probe.code !== "AI_CONFIG") card.appendChild(el("p", "w-ai-failure-code", probe.code));
    const again = el("button", "btn btn-quiet btn-sm", "重试这一步");
    again.type = "button";
    again.addEventListener("click", () => void call(request));
    card.appendChild(again);
    errorHost.appendChild(card);
    errorHost.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const sendTurn = (): void => {
    const text = input.value.trim();
    if (!text || busy) return;
    const history = turns
      .filter((turn) => turn.role === "user" || turn.role === "assistant")
      .map((turn) => ({ role: turn.role, text: turn.text }));
    history.push({ role: "user", text });
    input.value = "";
    input.style.removeProperty("height");
    turns.push({ role: "user", text, at: Date.now() });
    renderThread();
    void call({
      messages: history,
      cardId: cardView?.id,
      withImage: imageToggle?.checked === true,
    });
  };

  const runQuick = (action: WebAiAction): void => {
    if (busy) return;
    if (needsCard(action) && !cardView) {
      toast("先打开一张卡，再点这个动作", "warn");
      return;
    }
    const question = action.id === "plan" ? input.value.trim() || taskText : undefined;
    if (action.id === "plan" && !question) {
      input.focus();
      input.placeholder = "先写要拆的任务，例如：资料分析 30 张卡首轮";
      toast("先写要拆的任务", "warn");
      return;
    }
    input.value = "";
    input.style.removeProperty("height");
    void call({
      action: action.id,
      cardId: cardView?.id,
      question,
      withImage: imageToggle?.checked === true,
    }, action.label);
  };

  send.addEventListener("click", sendTurn);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendTurn();
    }
  });
  input.addEventListener("input", () => {
    input.style.removeProperty("height");
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
  });

  renderStatus();
  renderContext();
  renderActions();
  renderThread();

  // A configured model is verified once on arrival: "configured" and "usable"
  // are different facts, and the difference should not wait for a failed answer.
  if (live.status.available && !live.status.probe) {
    window.setTimeout(() => void probeModel(), 120);
  }

  // Arriving from a card's "AI 解释" button should not need a second tap.
  const initial = live.status.actions.find((action) => action.id === wanted);
  if (initial && (!needsCard(initial) || cardView)) {
    window.setTimeout(() => runQuick(initial), 60);
  } else if (taskText) {
    input.focus();
  } else {
    input.focus();
  }

  return host;
}

function needsCard(action: WebAiAction): boolean {
  return action.id !== "recap" && action.id !== "plan";
}

function fact(label: string, value: string): HTMLElement {
  const row = el("div", "w-ai-fact");
  row.appendChild(el("dt", "", label));
  row.appendChild(el("dd", "", value));
  return row;
}

function timeAgo(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return Math.floor(seconds / 60) + " 分钟前";
  return Math.floor(seconds / 3600) + " 小时前";
}

function errorTitle(probe: WebAiProbe): string {
  const code = probe.code || "";
  if (code.startsWith("AI_AUTH")) return "Key 被拒绝了";
  if (code.startsWith("AI_RATE")) return "请求被限流";
  if (code.startsWith("AI_QUOTA")) return "额度用完";
  if (code === "AI_NETWORK" || code === "AI_TIMEOUT") return "网络没有通";
  if (code.startsWith("AI_CONFIG") || code.startsWith("AI_ENDPOINT")) return "接口地址不对";
  return "模型没有回答";
}

function messageNode(turn: Turn): HTMLElement {
  const node = el("article", "w-ai-msg is-" + turn.role);
  const meta = el("div", "w-ai-msg-meta");
  meta.appendChild(el("span", "", turn.role === "user" ? "你" : "助手"));
  meta.appendChild(el("time", "", new Date(turn.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })));
  node.appendChild(meta);
  node.appendChild(turn.role === "assistant" ? renderRich(turn.text) : el("p", "w-ai-msg-text", turn.text));
  return node;
}

/** A deliberately small markdown subset: headings, lists, bold, code, rules. */
function renderRich(text: string): HTMLElement {
  const box = el("div", "w-ai-rich");
  let list: HTMLElement | null = null;
  let listKind = "";
  const closeList = (): void => {
    list = null;
    listKind = "";
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      closeList();
      box.appendChild(el("hr", "w-ai-rule"));
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      closeList();
      const level = Math.min(4, heading[1].length + 2);
      const node = el(("h" + level) as "h3" | "h4" | "h5" | "h6", "w-ai-rich-heading");
      appendInline(node, heading[2]);
      box.appendChild(node);
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(trimmed);
    const numbered = /^\d+[.)、]\s+(.*)$/.exec(trimmed);
    if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      if (!list || listKind !== kind) {
        list = el(kind, "w-ai-rich-list");
        listKind = kind;
        box.appendChild(list);
      }
      const item = el("li");
      appendInline(item, (bullet ? bullet[1] : numbered![1]) ?? "");
      list.appendChild(item);
      continue;
    }
    closeList();
    const para = el("p", "w-ai-rich-p");
    appendInline(para, trimmed);
    box.appendChild(para);
  }
  if (!box.childNodes.length) box.appendChild(el("p", "w-ai-rich-p", text));
  return box;
}

function appendInline(parent: HTMLElement, text: string): void {
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, match.index)));
    const piece = match[0];
    if (piece.startsWith("**")) {
      const strong = el("strong");
      strong.textContent = piece.slice(2, -2);
      parent.appendChild(strong);
    } else {
      const code = el("code", "w-ai-code", piece.slice(1, -1));
      parent.appendChild(code);
    }
    cursor = match.index + piece.length;
  }
  if (cursor < text.length) parent.appendChild(document.createTextNode(text.slice(cursor)));
}
