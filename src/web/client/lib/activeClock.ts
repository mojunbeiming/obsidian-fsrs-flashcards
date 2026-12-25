/**
 * A stopwatch that only counts visible time.
 *
 * Review durations are written into the vault's history, so a tab left open
 * overnight must not become a 700-minute answer. The caller pauses this on
 * visibilitychange; nothing here touches the DOM or a global clock.
 */

export interface ActiveClock {
  start(now?: number): void;
  pause(now?: number): void;
  resume(now?: number): void;
  elapsed(now?: number): number;
  isRunning(): boolean;
}

export function createActiveClock(clock: () => number = Date.now): ActiveClock {
  let accumulated = 0;
  let startedAt = 0;
  let active = false;

  return {
    start(now = clock()): void {
      accumulated = 0;
      startedAt = now;
      active = true;
    },
    pause(now = clock()): void {
      if (!active) return;
      accumulated += Math.max(0, now - startedAt);
      active = false;
    },
    resume(now = clock()): void {
      if (active) return;
      startedAt = now;
      active = true;
    },
    elapsed(now = clock()): number {
      const live = active ? Math.max(0, now - startedAt) : 0;
      return accumulated + live;
    },
    isRunning(): boolean {
      return active;
    },
  };
}
