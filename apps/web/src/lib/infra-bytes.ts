/**
 * Used and total bytes behind a host's memory and disk figures, read from the
 * metrics blob of either a raw sample (`memory`, `busiestFs`) or a rollup point
 * (`memUsedBytes.avg`, `diskUsedBytes.avg`, `diskMount`). Rows written before
 * bytes were recorded have neither, so every reader returns null for them and
 * the UI says so instead of showing a figure it does not have.
 */

type Rec = Record<string, unknown>;

export interface Bytes {
  used: number;
  total: number;
}

export interface DiskBytes extends Bytes {
  /** The mount (or pool) the figures belong to; null when the reading did not record one. */
  mount: string | null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const asRec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const avgOf = (v: unknown): number | null => {
  const avg = asRec(v)?.avg;
  return isNum(avg) ? avg : null;
};

/** Memory bytes from a raw sample's metrics, or the averages of a rollup point's metrics. */
export function memBytesFrom(metrics: Rec | null | undefined): Bytes | null {
  const raw = asRec(metrics?.memory);
  if (raw && isNum(raw.usedBytes) && isNum(raw.totalBytes)) return { used: raw.usedBytes, total: raw.totalBytes };
  const used = avgOf(metrics?.memUsedBytes);
  const total = avgOf(metrics?.memTotalBytes);
  return used !== null && total !== null ? { used, total } : null;
}

/** Busiest-filesystem bytes from a raw sample's metrics, or the averages of a rollup point's metrics. */
export function diskBytesFrom(metrics: Rec | null | undefined): DiskBytes | null {
  const raw = asRec(metrics?.busiestFs);
  if (raw && isNum(raw.usedBytes) && isNum(raw.totalBytes)) {
    return { used: raw.usedBytes, total: raw.totalBytes, mount: typeof raw.mount === "string" ? raw.mount : null };
  }
  const used = avgOf(metrics?.diskUsedBytes);
  const total = avgOf(metrics?.diskTotalBytes);
  if (used === null || total === null) return null;
  return { used, total, mount: typeof metrics?.diskMount === "string" ? metrics.diskMount : null };
}
