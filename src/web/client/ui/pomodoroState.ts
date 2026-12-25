/**
 * The pomodoro's arithmetic, with no DOM and no clock of its own.
 *
 * The component in pomodoro.ts owns the pixels; this owns the rules people ask
 * about ("can I set 40 minutes", "does the fourth one become a long break",
 * "does the counter reset tomorrow"). Keeping it pure is what lets the tests
 * pin those answers down without waiting twenty-five real minutes.
 */

export type PomodoroMode = "focus" | "short" | "long";

export interface PomodoroSettings {
  /** Minutes for one focus round. */
  focus: number;
  /** Minutes for a short break. */
  short: number;
  /** Minutes for the long break after every longEvery focus rounds. */
  long: number;
  /** Focus rounds between long breaks. */
  longEvery: number;
}

export const DEFAULT_SETTINGS: PomodoroSettings = { focus: 25, short: 5, long: 15, longEvery: 4 };

/** Bounds a person cannot reasonably mean: five seconds to an hour and a half. */
export const FOCUS_RANGE: [number, number] = [1, 90];
export const BREAK_RANGE: [number, number] = [1, 60];
export const LONG_EVERY_RANGE: [number, number] = [2, 8];

export interface PomodoroState {
  mode: PomodoroMode;
  /** Epoch ms when the current run ends; 0 while paused or idle. */
  endsAt: number;
  /** Seconds left while paused. */
  left: number;
  running: boolean;
  /** Completed focus rounds today, with the day they belong to. */
  day: string;
  done: number;
  /** Focus rounds since the last long break, for the long-break rule. */
  cycles: number;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function normalizeSettings(raw: Partial<PomodoroSettings> | null | undefined): PomodoroSettings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  return {
    focus: clamp(Number(raw.focus), FOCUS_RANGE[0], FOCUS_RANGE[1]),
    short: clamp(Number(raw.short), BREAK_RANGE[0], BREAK_RANGE[1]),
    long: clamp(Number(raw.long), BREAK_RANGE[0], BREAK_RANGE[1]),
    longEvery: clamp(Number(raw.longEvery), LONG_EVERY_RANGE[0], LONG_EVERY_RANGE[1]),
  };
}

export function dayOf(now: number): string {
  const date = new Date(now);
  return date.getFullYear() + "-"
    + String(date.getMonth() + 1).padStart(2, "0") + "-"
    + String(date.getDate()).padStart(2, "0");
}

export function minutesOf(settings: PomodoroSettings, mode: PomodoroMode): number {
  if (mode === "short") return settings.short;
  if (mode === "long") return settings.long;
  return settings.focus;
}

export function freshState(settings: PomodoroSettings, now: number): PomodoroState {
  return {
    mode: "focus",
    endsAt: 0,
    left: minutesOf(settings, "focus") * 60,
    running: false,
    day: dayOf(now),
    done: 0,
    cycles: 0,
  };
}

function isMode(value: unknown): value is PomodoroMode {
  return value === "focus" || value === "short" || value === "long";
}

/**
 * Parse what storage held.
 *
 * Old builds wrote no settings and no cycles, so a stored state with a 25 minute
 * left value still has to behave; anything unreadable falls back to a fresh
 * state instead of throwing away the timer for the whole session.
 */
export function parseState(
  text: string | null,
  settings: PomodoroSettings,
  now: number,
): PomodoroState {
  const fallback = freshState(settings, now);
  if (!text) return fallback;
  let parsed: Partial<PomodoroState>;
  try {
    parsed = JSON.parse(text) as Partial<PomodoroState>;
  } catch {
    return fallback;
  }
  const mode: PomodoroMode = isMode(parsed.mode) ? parsed.mode : "focus";
  const state: PomodoroState = {
    mode,
    endsAt: typeof parsed.endsAt === "number" && parsed.endsAt > 0 ? parsed.endsAt : 0,
    left: typeof parsed.left === "number" && parsed.left >= 0 ? parsed.left : minutesOf(settings, mode) * 60,
    running: parsed.running === true,
    day: typeof parsed.day === "string" ? parsed.day : dayOf(now),
    done: typeof parsed.done === "number" && parsed.done >= 0 ? Math.floor(parsed.done) : 0,
    cycles: typeof parsed.cycles === "number" && parsed.cycles >= 0 ? Math.floor(parsed.cycles) : 0,
  };
  if (state.day !== dayOf(now)) {
    state.day = dayOf(now);
    state.done = 0;
  }
  return state;
}

export function secondsLeft(state: PomodoroState, now: number): number {
  if (state.running && state.endsAt > 0) return Math.max(0, Math.round((state.endsAt - now) / 1000));
  return Math.max(0, state.left);
}

export function totalSeconds(state: PomodoroState, settings: PomodoroSettings): number {
  return minutesOf(settings, state.mode) * 60;
}

export function toggle(state: PomodoroState, settings: PomodoroSettings, now: number): PomodoroState {
  if (state.running) {
    return { ...state, running: false, endsAt: 0, left: secondsLeft(state, now) };
  }
  // Starting from a finished round begins the same round again rather than a
  // zero-second run.
  const left = secondsLeft(state, now) || totalSeconds(state, settings);
  return { ...state, running: true, left, endsAt: now + left * 1000 };
}

export function reset(state: PomodoroState, settings: PomodoroSettings): PomodoroState {
  return { ...state, running: false, endsAt: 0, left: totalSeconds(state, settings) };
}

export function switchMode(
  state: PomodoroState,
  settings: PomodoroSettings,
  mode: PomodoroMode,
): PomodoroState {
  return { ...state, mode, running: false, endsAt: 0, left: minutesOf(settings, mode) * 60 };
}

export interface Finish {
  state: PomodoroState;
  /** "focus" or "break", for which sentence the page says. */
  finished: "focus" | "break";
  /** True when this focus round earned a long break. */
  longBreak: boolean;
}

/**
 * What happens when a round reaches zero.
 *
 * A finished focus round counts toward today, advances the cycle counter, and
 * picks the next round: long break when the cycle just filled, short otherwise.
 * It then starts that break immediately, because a break nobody starts is a
 * break nobody takes. A finished break returns to focus, paused, so the person
 * decides when the next block begins.
 */
export function finishRound(
  state: PomodoroState,
  settings: PomodoroSettings,
  now: number,
): Finish {
  if (state.mode === "focus") {
    const cycles = state.cycles + 1;
    const longBreak = cycles % settings.longEvery === 0;
    const next: PomodoroMode = longBreak ? "long" : "short";
    return {
      finished: "focus",
      longBreak,
      state: {
        ...state,
        mode: next,
        done: state.done + 1,
        cycles,
        running: true,
        left: minutesOf(settings, next) * 60,
        endsAt: now + minutesOf(settings, next) * 60 * 1000,
      },
    };
  }
  return {
    finished: "break",
    longBreak: false,
    state: {
      ...state,
      mode: "focus",
      running: false,
      endsAt: 0,
      left: minutesOf(settings, "focus") * 60,
    },
  };
}

/** Settings changed mid-session: an idle round adopts the new length. */
export function applySettings(
  state: PomodoroState,
  settings: PomodoroSettings,
): PomodoroState {
  if (state.running) return state;
  const left = state.left === minutesOf(settings, state.mode) * 60
    ? state.left
    : secondsLeft(state, 0) > 0 && state.left > 0
      ? state.left
      : state.left;
  return { ...state, left: left || totalSeconds(state, settings) };
}

export function clockText(total: number): string {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
}
