/**
 * One pomodoro, shared by every surface that can show it.
 *
 * Before this module the floating bubble owned the timer: its state lived in a
 * closure in pomodoro.ts, and a second view (the focus bar) would have started a
 * second countdown over the same storage key. Here the arithmetic from
 * pomodoroState.ts is wrapped once, persisted once, and every view subscribes.
 */

import {
  DEFAULT_SETTINGS,
  finishRound,
  minutesOf,
  normalizeSettings,
  parseState,
  reset,
  secondsLeft,
  switchMode,
  toggle,
  totalSeconds,
  type PomodoroMode,
  type PomodoroSettings,
  type PomodoroState,
} from "../ui/pomodoroState";

export const POMODORO_KEY = "sfc-pomodoro";
export const POMODORO_SETTINGS_KEY = "sfc-pomodoro-settings";

export interface PomodoroStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PomodoroSnapshot {
  state: PomodoroState;
  settings: PomodoroSettings;
  left: number;
  total: number;
  ratio: number;
}

export interface PomodoroEvent {
  kind: "focus-finished" | "break-finished";
  longBreak: boolean;
  settings: PomodoroSettings;
}

export type PomodoroListener = (event?: PomodoroEvent) => void;

export interface PomodoroSession {
  snapshot(now?: number): PomodoroSnapshot;
  subscribe(listener: PomodoroListener): () => void;
  toggle(now?: number): void;
  pause(now?: number): void;
  reset(): void;
  switchMode(mode: PomodoroMode): void;
  saveSettings(raw: Partial<PomodoroSettings>): void;
  advance(now?: number): boolean;
  /** Repaint every view without changing the round (the heartbeat's tick). */
  notify(): void;
}

function browserStore(): PomodoroStore {
  try {
    return localStorage;
  } catch {
    // Private mode: the timer still works for this page, it just forgets.
    return {
      getItem: () => null,
      setItem: () => undefined,
    };
  }
}

function readSettings(store: PomodoroStore): PomodoroSettings {
  try {
    const raw = store.getItem(POMODORO_SETTINGS_KEY);
    return normalizeSettings(raw ? (JSON.parse(raw) as Partial<PomodoroSettings>) : null);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function write(store: PomodoroStore, key: string, value: unknown): void {
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // The current page keeps the value; the next visit starts fresh.
  }
}

export function createPomodoroSession(
  store: PomodoroStore,
  clock: () => number = Date.now,
): PomodoroSession {
  const settings = readSettings(store);
  let currentSettings = settings;
  let state = parseState(store.getItem(POMODORO_KEY), currentSettings, clock());
  const listeners = new Set<PomodoroListener>();

  function emit(event?: PomodoroEvent): void {
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch {
        // One broken view must not stop the timer or the other views.
      }
    }
  }

  function commit(next: PomodoroState): void {
    state = next;
    write(store, POMODORO_KEY, state);
  }

  function leftAt(now: number): number {
    return secondsLeft(state, now);
  }

  const api: PomodoroSession = {
    snapshot(now = clock()): PomodoroSnapshot {
      const left = leftAt(now);
      const total = totalSeconds(state, currentSettings);
      const ratio = total > 0 ? Math.max(0, Math.min(1, (total - left) / total)) : 0;
      return {
        state: { ...state },
        settings: { ...currentSettings },
        left,
        total,
        ratio,
      };
    },
    subscribe(listener: PomodoroListener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    toggle(now = clock()): void {
      commit(toggle(state, currentSettings, now));
      emit();
    },
    pause(now = clock()): void {
      if (!state.running) return;
      commit(toggle(state, currentSettings, now));
      emit();
    },
    reset(): void {
      commit(reset(state, currentSettings));
      emit();
    },
    switchMode(mode: PomodoroMode): void {
      commit(switchMode(state, currentSettings, mode));
      emit();
    },
    saveSettings(raw: Partial<PomodoroSettings>): void {
      currentSettings = normalizeSettings(raw);
      write(store, POMODORO_SETTINGS_KEY, currentSettings);
      // An idle focus round adopts the new length; a running round must never
      // be shortened under the person's hands.
      if (!state.running) {
        commit({ ...state, left: minutesOf(currentSettings, state.mode) * 60, endsAt: 0 });
      } else {
        emit();
      }
    },
    notify(): void {
      emit();
    },
    advance(now = clock()): boolean {
      if (!state.running || leftAt(now) > 0) return false;
      const finished = finishRound(state, currentSettings, now);
      commit(finished.state);
      emit({
        kind: finished.finished === "focus" ? "focus-finished" : "break-finished",
        longBreak: finished.longBreak,
        settings: { ...currentSettings },
      });
      return true;
    },
  };

  // A stored round that expired while the app was closed ends now, not on the
  // first repaint a minute later.
  api.advance(clock());
  return api;
}

function singletonStore(): PomodoroStore {
  try {
    return localStorage;
  } catch {
    return browserStore();
  }
}

/** The one timer this page has. Views import this, never their own copy. */
export const pomodoro = createPomodoroSession(singletonStore());

let heartbeat: number | null = null;

/** One ticker for the page; safe to call from every mounted view. */
export function startPomodoroHeartbeat(): void {
  if (heartbeat !== null || typeof window === "undefined") return;
  heartbeat = window.setInterval(() => {
    // A finished round emits its own event; every other tick still has to
    // repaint the bubble and the focus bar or they freeze on the first second.
    if (!pomodoro.advance()) pomodoro.notify();
  }, 1000);
}

