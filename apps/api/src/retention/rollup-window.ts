/**
 * Where a rollup starts reading: `lookbackMs` ago, moved back to the start of the bucket it falls in. A rollup replaces a
 * bucket's row with what it read, so starting partway through a bucket would replace a full aggregate with one of its tail.
 */
export function rollupSince(seconds: number, lookbackMs: number, now = Date.now()): Date {
  const width = seconds * 1000;
  return new Date(Math.floor((now - lookbackMs) / width) * width);
}

/** A sample may be stored this long after the time it carries (a slow write, or another node's clock running behind). */
const LATE_MS = 2 * 60_000;
/** The whole lookback is read again this often, whatever was read before. */
const FULL_EVERY_MS = 60 * 60_000;

/**
 * How far each bucket size has been rolled up, so a run reads only the buckets that can still have changed instead of the
 * whole lookback: an hour that has passed is not added up again every five minutes. Kept per process: the first run after
 * a start, and one an hour, read the whole lookback, and so does a run after a long gap (a node that took the job over).
 */
export class RollupProgress {
  private readonly done = new Map<number, { last: number; full: number }>();

  /** Run `work` from where the last successful run left off. One that fails is not counted, so the next covers it too. */
  async run(seconds: number, lookbackMs: number, work: (since: Date) => Promise<void>, now = Date.now()): Promise<void> {
    const before = this.done.get(seconds);
    const full = !before || now - before.full >= FULL_EVERY_MS || now < before.last;
    const span = full ? lookbackMs : Math.min(lookbackMs, now - before.last + LATE_MS);
    await work(rollupSince(seconds, span, now));
    this.done.set(seconds, { last: now, full: full ? now : before.full });
  }
}
