/**
 * The Western church year, for the "Church year" home look: which season a calendar date falls in, and its color.
 * Traditions differ (blue or violet in Advent, how long Christmas runs); this follows the common usage of churches
 * that keep the Revised Common Lectionary, with violet-blue for Advent. Pure and date-only: the caller gives the
 * date on the site's calendar.
 */

export type SeasonId = "advent" | "christmas" | "epiphany" | "lent" | "holy-week" | "easter" | "pentecost" | "ordinary";
export type SeasonColor = "blue" | "white" | "green" | "violet" | "red";

export const SEASONS: Record<SeasonId, { name: string; color: SeasonColor; colorName: string }> = {
  advent: { name: "Advent", color: "blue", colorName: "blue" },
  christmas: { name: "Christmas", color: "white", colorName: "white and gold" },
  epiphany: { name: "Epiphany", color: "green", colorName: "green" },
  lent: { name: "Lent", color: "violet", colorName: "violet" },
  "holy-week": { name: "Holy Week", color: "red", colorName: "red" },
  easter: { name: "Easter", color: "white", colorName: "white and gold" },
  pentecost: { name: "Pentecost", color: "red", colorName: "red" },
  ordinary: { name: "Ordinary Time", color: "green", colorName: "green" },
};

const DAY = 86_400_000;
const at = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day);

/** Easter Sunday (Gregorian computus), as a UTC midnight. */
export function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return at(year, Math.floor(n / 31), (n % 31) + 1);
}

/** The fourth Sunday before Christmas Day. */
export function adventSunday(year: number): number {
  const christmas = at(year, 12, 25);
  const weekday = new Date(christmas).getUTCDay(); // 0 = Sunday
  return christmas - (weekday === 0 ? 7 : weekday) * DAY - 21 * DAY;
}

export interface SeasonSpan {
  id: SeasonId;
  /** First day, as a UTC midnight. */
  start: number;
  /** Days in the season. */
  days: number;
}

/** The seasons of the church year that begins on Advent Sunday of `year`, in order, with no gaps. */
export function seasonsFrom(year: number): SeasonSpan[] {
  const easter = easterSunday(year + 1);
  const starts: Array<[SeasonId, number]> = [
    ["advent", adventSunday(year)],
    ["christmas", at(year, 12, 25)],
    ["epiphany", at(year + 1, 1, 7)],
    ["lent", easter - 46 * DAY],
    ["holy-week", easter - 7 * DAY],
    ["easter", easter],
    ["pentecost", easter + 49 * DAY],
    ["ordinary", easter + 50 * DAY],
  ];
  const end = adventSunday(year + 1);
  return starts.map(([id, start], i) => ({ id, start, days: Math.round(((starts[i + 1]?.[1] ?? end) - start) / DAY) }));
}

export interface ChurchSeason {
  id: SeasonId;
  name: string;
  color: SeasonColor;
  colorName: string;
  /** 1-based day and week within the season. */
  day: number;
  week: number;
  next: { id: SeasonId; name: string; inDays: number };
  /** The whole church year the date is in, for the wheel. */
  year: SeasonSpan[];
  /** How far through that year the date is, 0 to 1. */
  progress: number;
}

/** The season of a calendar date (`month` 1 to 12). */
export function churchSeason(year: number, month: number, day: number): ChurchSeason {
  const date = at(year, month, day);
  const startYear = date >= adventSunday(year) ? year : year - 1;
  const spans = seasonsFrom(startYear);
  let i = 0;
  while (i + 1 < spans.length && date >= spans[i + 1]!.start) i++;
  const span = spans[i]!;
  const into = Math.round((date - span.start) / DAY);
  const nextSpan = spans[i + 1];
  const nextStart = nextSpan?.start ?? adventSunday(startYear + 1);
  const nextId: SeasonId = nextSpan?.id ?? "advent";
  const total = spans.reduce((n, s) => n + s.days, 0);
  return {
    id: span.id,
    ...SEASONS[span.id],
    day: into + 1,
    week: Math.floor(into / 7) + 1,
    next: { id: nextId, name: SEASONS[nextId].name, inDays: Math.round((nextStart - date) / DAY) },
    year: spans,
    progress: (date - spans[0]!.start) / DAY / total,
  };
}
