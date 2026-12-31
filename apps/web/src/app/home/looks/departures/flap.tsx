import s from "./departures.module.css";

/**
 * A word on split flaps: one tile per character. A tile is keyed by its character, so only the ones that change on a
 * refresh turn over (and only when motion is allowed). A screen reader gets the word, not the letters.
 */
export function Flaps({ text, width, tone }: { text: string; width?: number; tone?: "hot" | "warn" | "good" }) {
  const chars = [...text.toUpperCase().padEnd(width ?? 0, " ")];
  return (
    <span className={`${s.flaps} ${tone ? s[tone] : ""}`}>
      <span className={s.srOnly}>{text}</span>
      <span aria-hidden="true">
        {chars.map((c, i) => (
          <span key={`${i}-${c}`} className={s.flap}>
            {c === " " ? "\u00a0" : c}
          </span>
        ))}
      </span>
    </span>
  );
}
