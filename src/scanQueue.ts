/**
 * Serialises vault scans.
 *
 * Extracted from the plugin because the rule it enforces is the subtle part, and
 * `main.ts` cannot be tested without an Obsidian instance.
 *
 * Two scans running at once merge into the same card map, and the one that
 * finishes second prunes against a `seen` set that never contained the other's
 * results -- so they orphan each other's work. Serialising is therefore
 * necessary.
 *
 * What is *also* necessary, and what the first version got wrong: a caller that
 * arrives while a scan is running must be able to **await the real outcome**.
 * Returning a placeholder ("busy, 0 files") makes `await scan(...)` a lie, and
 * the caller then acts on data that has not been gathered yet. In this plugin
 * that surfaced as "the card was written but the scanner found no card with it"
 * -- intermittently, and only when a scan happened to be in flight.
 *
 * So a queued call waits for the in-flight scan, then runs its own work and
 * reports that.
 */

export interface ScanQueueOptions<T> {
  /** The work to serialise. Called with the arguments of the most recent request. */
  run: () => Promise<T>;
  /**
   * Extra work to fold in when a request arrives while one is running.
   *
   * A queued call must not silently discard what it learned -- a file that
   * changed, or a request that was upgraded to a full scan.
   */
  merge?: () => void;
}

export class ScanQueue<T> {
  private inFlight: Promise<T> | null = null;

  constructor(private readonly options: ScanQueueOptions<T>) {}

  get busy(): boolean {
    return this.inFlight !== null;
  }

  /**
   * Run, or wait for the running scan and then run.
   *
   * Always resolves with the result of work that actually happened.
   */
  async run(): Promise<T> {
    if (this.inFlight) {
      // Capture the current promise before awaiting: awaiting inside would let
      // the field be reassigned first.
      const pending = this.inFlight;
      this.options.merge?.();
      try {
        await pending;
      } catch {
        // The scan we were queued behind failed. That is **its** failure, not
        // this call's, and it must not be inherited: this caller asked for a scan
        // and has not had one. Letting the rejection through surfaced a stale
        // error to a request that was never attempted -- and in the plugin it
        // meant one failed scan silently skipped every edit queued behind it.
        //
        // Swallowing it is also the right bet: the usual reason a scan throws is
        // something the next attempt handles (a file that vanished mid-read, a
        // transient vault error).
      }
      // Tail-recurse rather than returning `pending`'s value. A third caller may
      // have queued in the meantime, and this call must still do its own work --
      // returning someone else's result is the same class of lie as returning a
      // placeholder.
      return this.run();
    }

    this.inFlight = this.options.run();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }
}