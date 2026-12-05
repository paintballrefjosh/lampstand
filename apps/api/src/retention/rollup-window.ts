/**
 * Where a rollup starts reading: `lookbackMs` ago, moved back to the start of the bucket it falls in. A rollup replaces a
 * bucket's row with what it read, so starting partway through a bucket would replace a full aggregate with one of its tail.
 */
export function rollupSince(seconds: number, lookbackMs: number, now = Date.now()): Date {
  const width = seconds * 1000;
  return new Date(Math.floor((now - lookbackMs) / width) * width);
}
