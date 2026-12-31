"use client";

import { SearchField } from "./search-field";
import s from "./look-search.module.css";

/**
 * The embedded search, drawn from the look's own tokens: `--input --ink --ink-2 --edge --panel --ring`. A look lists
 * those pairs in scripts/check-look-contrast.mjs like any other.
 */
export function LookSearch({ className = "" }: { className?: string }) {
  return (
    <div className={className} role="search">
      <SearchField
        placeholder="Search tickets, wiki pages, notes, hosts and devices"
        inputClassName={s.input}
        panelClassName={s.panel}
        iconClassName={s.icon}
      />
    </div>
  );
}
