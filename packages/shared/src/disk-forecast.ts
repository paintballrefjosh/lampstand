/**
 * When a filesystem will be full, from its stored used and total bytes (the busiest filesystem's hourly history, see "Infra
 * memory and disk bytes" in .claude/rules/monitoring.md). A straight line through the used bytes, fitted by least squares: a
 * disk that fills in steps or in a sawtooth (logs rotated) is only roughly right, and `fit` says how well the line matches so the
 * page can say "rough". Pure, unit-tested in apps/api/test/disk-forecast.test.ts.
 */

export interface DiskPoint {
  /** Milliseconds since the epoch. */
  t: number;
  usedBytes: number;
  totalBytes: number;
}

export type DiskForecastStatus =
  /** Growing: it reaches the total in `days` days. */
  | "filling"
  /** Not growing (or so slowly it is more than `DISK_FORECAST_HORIZON_DAYS` away). */
  | "stable"
  /** Getting emptier. */
  | "shrinking"
  /** Already at the total. */
  | "full"
  /** Too little history to say. */
  | "not_enough_data";

export interface DiskForecast {
  status: DiskForecastStatus;
  mount: string | null;
  usedBytes: number | null;
  totalBytes: number | null;
  /** Bytes per day along the fitted line (negative = shrinking). */
  bytesPerDay: number | null;
  /** Days from the last reading until the line reaches the total; set when `status` is "filling". */
  days: number | null;
  /** The calendar day it is expected, as an ISO date (UTC); set with `days`. */
  fullOn: string | null;
  /** How well a straight line describes the history, 0 to 1 (R squared). Below `DISK_FORECAST_ROUGH_FIT` the page says "rough". */
  fit: number | null;
  /** How many days of history the line was fitted to. */
  basisDays: number | null;
}

/** Fewer points than this, or a shorter span, is "not enough data". */
export const DISK_FORECAST_MIN_POINTS = 12;
export const DISK_FORECAST_MIN_SPAN_DAYS = 2;
/** How far ahead a forecast is worth saying; beyond it the disk is called stable. */
export const DISK_FORECAST_HORIZON_DAYS = 3650;
export const DISK_FORECAST_ROUGH_FIT = 0.5;
/** Growth below this share of the disk per 30 days counts as no growth (noise between two readings). */
const FLAT_SHARE_PER_30_DAYS = 0.001;
const DAY_MS = 86_400_000;

const empty = (status: DiskForecastStatus, mount: string | null, last?: DiskPoint): DiskForecast => ({
  status,
  mount,
  usedBytes: last?.usedBytes ?? null,
  totalBytes: last?.totalBytes ?? null,
  bytesPerDay: null,
  days: null,
  fullOn: null,
  fit: null,
  basisDays: null,
});

/** `points` in any order, all for one filesystem (the caller drops readings of another mount). */
export function forecastDiskFull(points: DiskPoint[], mount: string | null, now: Date): DiskForecast {
  const pts = points.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.usedBytes) && Number.isFinite(p.totalBytes) && p.totalBytes > 0).sort((a, b) => a.t - b.t);
  const last = pts[pts.length - 1];
  if (!last) return empty("not_enough_data", mount);
  if (last.usedBytes >= last.totalBytes) return { ...empty("full", mount, last), fullOn: new Date(now).toISOString().slice(0, 10), days: 0 };
  const spanDays = (last.t - pts[0]!.t) / DAY_MS;
  if (pts.length < DISK_FORECAST_MIN_POINTS || spanDays < DISK_FORECAST_MIN_SPAN_DAYS) return empty("not_enough_data", mount, last);

  // Least squares on days since the first reading (keeps the numbers small).
  const t0 = pts[0]!.t;
  const n = pts.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) {
    const x = (p.t - t0) / DAY_MS;
    sx += x;
    sy += p.usedBytes;
    sxx += x * x;
    sxy += x * p.usedBytes;
    syy += p.usedBytes * p.usedBytes;
  }
  const denom = n * sxx - sx * sx;
  if (denom <= 0) return empty("not_enough_data", mount, last);
  const slope = (n * sxy - sx * sy) / denom;
  const varY = n * syy - sy * sy;
  const r = varY > 0 ? (n * sxy - sx * sy) / Math.sqrt(denom * varY) : 0;
  const base: DiskForecast = { ...empty("stable", mount, last), bytesPerDay: slope, fit: Math.round(r * r * 100) / 100, basisDays: Math.round(spanDays * 10) / 10 };

  const flat = (last.totalBytes * FLAT_SHARE_PER_30_DAYS) / 30;
  if (Math.abs(slope) <= flat) return base;
  if (slope < 0) return { ...base, status: "shrinking" };
  const days = (last.totalBytes - last.usedBytes) / slope;
  if (days > DISK_FORECAST_HORIZON_DAYS) return base;
  return { ...base, status: "filling", days: Math.round(days * 10) / 10, fullOn: new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10) };
}

/** The forecast in a sentence for a person ("/mnt/md0 full in about 40 days"). */
export function describeDiskForecast(f: DiskForecast): string {
  const where = f.mount ?? "The disk";
  switch (f.status) {
    case "full":
      return `${where} is full`;
    case "filling": {
      const d = f.days ?? 0;
      const when = d < 1 ? "less than a day" : d < 14 ? `about ${Math.round(d)} day${Math.round(d) === 1 ? "" : "s"}` : d < 120 ? `about ${Math.round(d / 7)} weeks` : d < 730 ? `about ${Math.round(d / 30)} months` : `about ${(d / 365).toFixed(1)} years`;
      return `${where} full in ${when}${f.fit !== null && f.fit < DISK_FORECAST_ROUGH_FIT ? " (rough: use varies a lot)" : ""}`;
    }
    case "stable":
      return `${where} is not growing`;
    case "shrinking":
      return `${where} is getting emptier`;
    default:
      return "Not enough history to forecast yet (needs about two days)";
  }
}
