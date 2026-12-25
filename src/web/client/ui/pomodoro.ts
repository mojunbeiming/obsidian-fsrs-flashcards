/**
 * The pomodoro: a draggable timer that also answers questions about the card
 * you are on.
 *
 * It stays client-only -- the timer is a nudge, not a record -- so nothing here
 * touches the vault. Three things live in localStorage and nowhere else: the
 * state, the chosen lengths, and where the bubble was left. The arithmetic
 * (lengths, the long-break rule, the midnight reset) is in pomodoroState.ts so
 * it can be tested without waiting twenty-five minutes.
 *
 * The AI section is the reason this is more than a countdown: mid-session the
 * question is "why is this one different", and asking it from the timer means
 * the card behind it does not have to move.
 */

import { api, ApiError } from "../api";
import { currentCard } from "../lib/context";
import { toast } from "../store";
import { el, on } from "../ui/dom";
import { clockText, normalizeSettings, type PomodoroMode, type PomodoroSettings } from "./pomodoroState";
import { pomodoro, startPomodoroHeartbeat } from "../lib/pomodoroSession";

const POSITION_KEY = "sfc-pomodoro-pos";

const MODES: { id: PomodoroMode; label: string }[] = [
  { id: "focus", label: "专注" },
  { id: "short", label: "短休" },
  { id: "long", label: "长休" },
];

/** The three AI actions that make sense with a timer in your hand. */
const AI_CHOICES = ["explain", "recap", "plan"] as const;

function readPosition(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(POSITION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: number; y?: number };
    if (typeof parsed.x !== "number" || typeof parsed.y !== "number") return null;
    return { x: parsed.x, y: parsed.y };
  } catch {
    return null;
  }
}

function writePosition(x: number, y: number): void {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify({ x, y }));
  } catch {
    // The bubble just returns to its corner next time.
  }
}

export function mountPomodoro(host: HTMLElement): void {
  let open = false;

  const root = el("div", "pomo");
  const bubble = el("button", "pomo-bubble");
  bubble.type = "button";
  bubble.setAttribute("aria-label", "番茄钟，可拖动");
  const initial = pomodoro.snapshot();
  const bubbleTime = el("span", "pomo-bubble-time", clockText(initial.left));
  const bubbleRing = el("span", "pomo-bubble-ring");
  bubble.append(bubbleRing, bubbleTime);

  const panel = el("div", "pomo-panel");
  const head = el("div", "pomo-head");
  head.appendChild(el("span", "pomo-title", "番茄钟"));
  const close = el("button", "pomo-close");
  close.type = "button";
  close.setAttribute("aria-label", "收起番茄钟");
  close.textContent = "×";
  head.appendChild(close);

  const modes = el("div", "pomo-modes");
  const time = el("div", "pomo-time", clockText(initial.left));
  const note = el("div", "pomo-note", "");
  const actions = el("div", "pomo-actions");
  const toggleButton = el("button", "btn btn-primary pomo-toggle", "开始");
  toggleButton.type = "button";
  const resetButton = el("button", "btn btn-ghost pomo-reset", "重置");
  resetButton.type = "button";
  actions.append(toggleButton, resetButton);

  // Lengths. A fieldset that stays folded until asked for keeps the common
  // case (one tap to start) as short as it was.
  const settingsToggle = el("button", "pomo-link", "设置时长");
  settingsToggle.type = "button";
  const settingsBox = el("div", "pomo-settings");
  settingsBox.hidden = true;
  const fields: Record<keyof PomodoroSettings, HTMLInputElement> = {} as never;
  const SETTING_FIELDS: { key: keyof PomodoroSettings; label: string; min: number; max: number }[] = [
    { key: "focus", label: "专注", min: 1, max: 90 },
    { key: "short", label: "短休", min: 1, max: 60 },
    { key: "long", label: "长休", min: 1, max: 60 },
    { key: "longEvery", label: "每几轮长休", min: 2, max: 8 },
  ];
  for (const field of SETTING_FIELDS) {
    const row = el("label", "pomo-field");
    row.appendChild(el("span", "pomo-field-label", field.label));
    const input = document.createElement("input");
    input.type = "number";
    input.className = "pomo-field-input";
    input.min = String(field.min);
    input.max = String(field.max);
    input.value = String(initial.settings[field.key]);
    fields[field.key] = input;
    row.appendChild(input);
    settingsBox.appendChild(row);
  }
  const saveSettings = el("button", "btn btn-ghost btn-wide", "保存时长");
  saveSettings.type = "button";
  settingsBox.appendChild(saveSettings);

  // AI. The chips come from the server so a phone never guesses an action id;
  // the answer area starts empty and only fills on demand.
  const aiTitle = el("div", "pomo-ai-title", "问 AI");
  const aiChips = el("div", "pomo-ai-chips");
  const aiAnswer = el("div", "pomo-ai-answer");
  const aiBox = el("div", "pomo-ai");
  aiBox.append(aiTitle, aiChips, aiAnswer);

  panel.append(head, modes, time, note, actions, settingsToggle, settingsBox, aiBox);
  root.append(bubble, panel);
  host.appendChild(root);

  // --- dragging ------------------------------------------------------------
  // A press that moves more than a few pixels becomes a drag; anything shorter
  // is still a tap. Without that threshold the timer could never be opened
  // again once the browser starts reporting a pixel of jitter.
  const position = readPosition();
  let moved = false;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  function place(x: number, y: number): void {
    const rect = root.getBoundingClientRect();
    const width = rect.width || 56;
    const height = rect.height || 56;
    const maxX = Math.max(8, window.innerWidth - width - 8);
    const maxY = Math.max(8, window.innerHeight - height - 8);
    const left = Math.min(maxX, Math.max(8, x));
    const top = Math.min(maxY, Math.max(8, y));
    root.classList.add("is-moved");
    root.style.left = left + "px";
    root.style.top = top + "px";
    return;
  }

  if (position) {
    root.classList.add("is-moved");
    // Clamped on the way in: a spot saved on a wide desktop window must not
    // strand the bubble past the right edge of a phone.
    place(position.x, position.y);
  }

  function keepInView(): void {
    if (!root.classList.contains("is-moved")) return;
    const rect = root.getBoundingClientRect();
    place(rect.left, rect.top);
  }



  on(bubble, "pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (pointer.button !== undefined && pointer.button !== 0) return;
    moved = false;
    startX = pointer.clientX;
    startY = pointer.clientY;
    const rect = root.getBoundingClientRect();
    originX = rect.left;
    originY = rect.top;
    bubble.setPointerCapture(pointer.pointerId);
  });

  on(bubble, "pointermove", (event) => {
    const pointer = event as PointerEvent;
    if (!bubble.hasPointerCapture(pointer.pointerId)) return;
    const dx = pointer.clientX - startX;
    const dy = pointer.clientY - startY;
    if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    moved = true;
    place(originX + dx, originY + dy);
  });

  on(bubble, "pointerup", (event) => {
    const pointer = event as PointerEvent;
    if (bubble.hasPointerCapture(pointer.pointerId)) bubble.releasePointerCapture(pointer.pointerId);
    if (moved) {
      const rect = root.getBoundingClientRect();
      writePosition(Math.round(rect.left), Math.round(rect.top));
      return;
    }
    open = !open;
    render();
  });

  on(bubble, "pointercancel", () => {
    moved = false;
  });

  // Kept on the element itself so no listener outlives the page shell, and so
  // the type is the bubble's rather than the window's.
  on(bubble, "contextmenu", (event) => {
    // Long-pressing the bubble on a phone would otherwise open the browser's
    // menu mid-drag; the timer only needs the pointer events above.
    event.preventDefault();
  });

  // Rotating the phone must not strand the bubble off screen.
  window.addEventListener("resize", keepInView);

  // --- rendering -----------------------------------------------------------
  function renderModes(mode: PomodoroMode): void {
    modes.replaceChildren();
    for (const choice of MODES) {
      const button = el("button", "pomo-mode" + (choice.id === mode ? " is-active" : ""), choice.label);
      button.type = "button";
      button.setAttribute("aria-pressed", choice.id === mode ? "true" : "false");
      on(button, "click", () => {
        // Switching mode abandons the current round: the point is to choose
        // what happens next, and a silent carry-over would confuse both.
        pomodoro.switchMode(choice.id);
      });
      modes.appendChild(button);
    }
  }

  function renderSettings(settings: PomodoroSettings): void {
    for (const field of SETTING_FIELDS) fields[field.key].value = String(settings[field.key]);
  }

  function settingsSummary(settings: PomodoroSettings): string {
    return settings.focus + " / " + settings.short + " / " + settings.long + " 分钟 · 每 "
      + settings.longEvery + " 轮长休";
  }

  function render(): void {
    const snap = pomodoro.snapshot();
    const state = snap.state;
    const settings = snap.settings;
    time.textContent = clockText(snap.left);
    bubbleTime.textContent = clockText(snap.left);
    bubble.classList.toggle("is-running", state.running);
    root.classList.toggle("is-open", open);
    toggleButton.textContent = state.running ? "暂停" : snap.left < snap.total ? "继续" : "开始";
    root.style.setProperty("--pomo-progress", String(snap.ratio));
    note.textContent = state.done > 0
      ? "今天已完成 " + state.done + " 个专注 · " + settingsSummary(settings)
      : settingsSummary(settings);
    renderModes(state.mode);
    if (open) renderAi();
  }

  on(close, "click", () => {
    open = false;
    render();
  });
  on(toggleButton, "click", () => {
    pomodoro.toggle();
  });
  on(resetButton, "click", () => {
    pomodoro.reset();
  });
  on(settingsToggle, "click", () => {
    settingsBox.hidden = !settingsBox.hidden;
    settingsToggle.textContent = settingsBox.hidden ? "设置时长" : "收起设置";
    if (!settingsBox.hidden) renderSettings(pomodoro.snapshot().settings);
  });
  on(saveSettings, "click", () => {
    // The session adopts the new length only when the round is idle, so saving
    // can never silently shorten a round in progress.
    pomodoro.saveSettings(normalizeSettings({
      focus: Number(fields.focus.value),
      short: Number(fields.short.value),
      long: Number(fields.long.value),
      longEvery: Number(fields.longEvery.value),
    }));
    renderSettings(pomodoro.snapshot().settings);
    toast("时长已保存", "ok");
  });

  // --- AI ------------------------------------------------------------------
  let aiLoaded = false;
  let aiAvailable = false;
  let aiMessage = "";
  let aiBusy = false;

  async function loadAi(force = false): Promise<void> {
    if (aiLoaded && !force) return;
    aiLoaded = true;
    try {
      const status = await api.aiStatus();
      aiAvailable = status.available;
      aiMessage = status.available ? status.label : status.message;
    } catch (caught) {
      aiAvailable = false;
      aiMessage = caught instanceof ApiError ? caught.message : "AI 现在连不上。";
    }
    renderAi();
  }

  async function ask(action: string, question?: string): Promise<void> {
    if (aiBusy) return;
    const card = currentCard();
    if (action === "explain" && !card) {
      toast("先在复习或卡片页打开一张卡，再问这道题", "warn");
      return;
    }
    aiBusy = true;
    aiAnswer.textContent = "想一想…";
    aiAnswer.classList.add("is-busy");
    try {
      const result = await api.aiChat({
        action,
        cardId: card ? card.id : undefined,
        question,
      });
      if (!result.ok) {
        aiAnswer.textContent = result.error ?? "AI 没有回答。";
        aiAnswer.classList.add("is-error");
      } else {
        aiAnswer.textContent = result.text;
        aiAnswer.classList.remove("is-error");
      }
    } catch (caught) {
      aiAnswer.textContent = caught instanceof ApiError ? caught.message : "AI 现在连不上。";
      aiAnswer.classList.add("is-error");
    } finally {
      aiBusy = false;
      aiAnswer.classList.remove("is-busy");
    }
  }

  function renderAi(): void {
    if (!open) return;
    void loadAi();
    aiChips.replaceChildren();
    if (!aiAvailable) {
      aiTitle.textContent = "问 AI";
      const hint = el("div", "pomo-ai-hint", aiMessage || "还没有配置模型。");
      aiChips.appendChild(hint);
      return;
    }
    aiTitle.textContent = "问 AI · " + aiMessage;
    const card = currentCard();
    const choices: { id: string; label: string; question?: string; disabled?: boolean }[] = [
      { id: "explain", label: "解释这张卡", disabled: !card },
      { id: "recap", label: "今日复盘" },
      { id: "plan", label: "25 分钟做哪步", question: "把今天没做完的任务拆成能在一个番茄钟里做完的一步。" },
    ];
    for (const choice of choices) {
      if (!(AI_CHOICES as readonly string[]).includes(choice.id)) continue;
      const chip = el("button", "chip chip-button", choice.label);
      chip.type = "button";
      if (choice.disabled) {
        chip.setAttribute("disabled", "disabled");
        chip.classList.add("is-disabled");
      }
      on(chip, "click", () => {
        if (choice.disabled) return;
        void ask(choice.id, choice.question);
      });
      aiChips.appendChild(chip);
    }
  }

  // The session is the only clock. A finished round says one sentence here,
  // because this view is mounted for the whole page's life.
  pomodoro.subscribe((event) => {
    if (event) {
      if (event.kind === "focus-finished") {
        toast(
          event.longBreak
            ? "长休一下，让刚才的组块沉下去"
            : "专注结束，短休 " + event.settings.short + " 分钟",
          "ok",
        );
      } else {
        toast("休息结束，准备好再开始下一轮", "ok");
      }
    }
    render();
  });
  startPomodoroHeartbeat();
  render();
}