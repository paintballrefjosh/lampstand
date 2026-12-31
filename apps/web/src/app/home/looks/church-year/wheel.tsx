import type { ChurchSeason } from "@lampstand/shared";
import s from "./church-year.module.css";

const R = 82;

const point = (turn: number, r: number) => {
  const a = turn * 2 * Math.PI - Math.PI / 2;
  return { x: +(100 + r * Math.cos(a)).toFixed(2), y: +(100 + r * Math.sin(a)).toFixed(2) };
};

/** The church year as a ring of seasons, Advent at the top, with a mark at today. */
export function Wheel({ season }: { season: ChurchSeason }) {
  const total = season.year.reduce((n, x) => n + x.days, 0);
  let from = 0;
  const arcs = season.year.map((span) => {
    const start = from / total;
    from += span.days;
    // A hair of gap between seasons; Pentecost is one day and still has to show.
    const end = Math.max(start + 0.006, from / total - 0.004);
    const a = point(start, R);
    const b = point(end, R);
    return { id: span.id, d: `M ${a.x} ${a.y} A ${R} ${R} 0 ${end - start > 0.5 ? 1 : 0} 1 ${b.x} ${b.y}`, current: span.id === season.id };
  });
  const tip = point(season.progress, R + 14);
  const tail = point(season.progress, R - 16);
  return (
    <svg
      className={s.wheel}
      viewBox="0 0 200 200"
      role="img"
      aria-label={`The church year: ${season.name}, week ${season.week}. ${season.next.name} begins in ${season.next.inDays} ${season.next.inDays === 1 ? "day" : "days"}.`}
    >
      {arcs.map((a) => (
        <path key={a.id} d={a.d} className={`${s.arc} ${a.current ? s.arcNow : ""}`} />
      ))}
      <line x1={tail.x} y1={tail.y} x2={tip.x} y2={tip.y} className={s.hand} />
      <text x="100" y="98" textAnchor="middle" className={s.wheelName}>
        {season.name}
      </text>
      <text x="100" y="118" textAnchor="middle" className={s.wheelWeek}>
        {season.id === "pentecost" ? "Sunday" : `week ${season.week}`}
      </text>
    </svg>
  );
}
