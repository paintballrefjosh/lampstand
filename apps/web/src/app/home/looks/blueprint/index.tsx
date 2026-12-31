"use client";

import Link from "next/link";
import { Architects_Daughter, Overpass } from "next/font/google";
import { formatWeekdayInZone, rankNeeds, type RoomsDigest } from "@lampstand/shared";
import type { LookProps } from "../../look-props";
import { useSectionHidden } from "../../home-look-context";
import { useHomeSnapshot } from "../../use-home-snapshot";
import { NeedActionButton } from "../../parts/need-action";
import { LookSearch } from "../../parts/look-search";
import { GREETING, createShortcuts, serviceMissing, serviceTimes } from "../../parts/home-model";
import { LookPickerButton } from "../../picker/look-picker";
import { cloudPath, sheetBounds } from "./plan";
import s from "./blueprint.module.css";

const hand = Architects_Daughter({ subsets: ["latin"], weight: "400", variable: "--plan-hand", display: "swap" });
const body = Overpass({ subsets: ["latin"], display: "swap" });

type Building = RoomsDigest["buildings"][number];
type Room = Building["rooms"][number];

/** One building's sheet: rooms where they are, a cloud and a number round each one with something wrong. */
function Sheet({ building, numbers }: { building: Building; numbers: Map<string, number> }) {
  const placed = building.rooms.filter((r): r is Room & { map: NonNullable<Room["map"]> } => r.map !== null);
  if (placed.length === 0) return null;
  const box = sheetBounds(placed.map((r) => r.map));
  const font = Math.max(box.width / 46, 1.8);
  const name = building.name || "The building";
  return (
    <section className={s.sheet} aria-label={name}>
      <h2>{name}</h2>
      <div className={s.scroll} tabIndex={0} role="region" aria-label={`Plan of ${name}`}>
        <svg viewBox={`${box.x} ${box.y} ${box.width} ${box.depth}`} style={{ fontSize: font }} role="group" aria-label={`Rooms of ${name}`}>
          {placed.map((r) => {
            const n = numbers.get(r.id);
            const worst = r.marks[0]?.tone;
            const chars = Math.max(4, Math.floor(r.map.width / (font * 0.6)));
            const label = r.name.length > chars ? `${r.name.slice(0, chars - 1)}…` : r.name;
            // The spoken name starts with what is drawn in the link (the label, shortened or not).
            const state = r.marks.length > 0 ? `${r.marks.length} to look at, note ${n}` : r.watched > 0 ? "all well" : "nothing watched";
            const said = `${label}: ${label === r.name ? "" : `${r.name}, `}${state}`;
            return (
              <g key={r.id}>
                <a href={r.href} aria-label={said} className={s.room}>
                  <rect x={r.map.x} y={r.map.y} width={r.map.width} height={r.map.depth} className={s.walls} />
                  <text x={r.map.x + r.map.width / 2} y={r.map.y + r.map.depth / 2} textAnchor="middle" dominantBaseline="middle" className={s.roomName}>
                    {label}
                  </text>
                </a>
                {n && worst ? (
                  <g aria-hidden="true">
                    <path d={cloudPath(r.map, font * 1.5)} className={`${s.cloud} ${worst === "bad" ? s.cloudBad : s.cloudWarn}`} />
                    {/* The revision triangle drafters key a cloud to its note with. */}
                    <path
                      d={`M ${r.map.x + r.map.width} ${r.map.y - font * 1.4} l ${font * 1.3} ${font * 2.2} h ${-font * 2.6} Z`}
                      className={`${s.tag} ${worst === "bad" ? s.tagBad : s.tagWarn}`}
                    />
                    <text x={r.map.x + r.map.width} y={r.map.y + font * 0.2} textAnchor="middle" className={s.tagText}>
                      {n}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

export default function BlueprintLook(props: LookProps) {
  const { snapshot, refresh } = useHomeSnapshot(props.snapshot, ["rooms"]);
  const hidden = useSectionHidden();
  const rooms = snapshot.rooms?.state === "ok" ? snapshot.rooms.data : null;
  const all = rooms?.buildings.flatMap((b) => b.rooms.map((r) => ({ ...r, building: b.name }))) ?? [];
  const marked = all.filter((r) => r.marks.length > 0);
  const numbers = new Map(marked.map((r, i) => [r.id, i + 1]));
  const placed = all.filter((r) => r.map !== null).length;
  const needs = snapshot.needs.state === "ok" ? rankNeeds(snapshot.needs.data) : [];
  const svc = snapshot.service.state === "ok" ? snapshot.service.data : null;
  const missing = serviceMissing(snapshot);
  const chips = hidden("create") ? [] : createShortcuts(props.me.access);

  return (
    <div data-look="blueprint" className={`${s.root} ${hand.variable} ${body.className}`}>
      <main className={s.wrap}>
        <div className={s.titleBlock}>
          <div>
            <h1>
              {GREETING[snapshot.dayPart]}, {snapshot.user.firstName}
            </h1>
            <p>
              {marked.length === 0 ? "No room has anything marked against it." : `${marked.length} ${marked.length === 1 ? "room has" : "rooms have"} something to look at.`}
              {snapshot.site.name ? ` Drawing of ${snapshot.site.name}.` : ""}
            </p>
          </div>
          <LookSearch className={s.search} />
        </div>

        <div className={s.body}>
          <div className={s.plans}>
            {rooms === null ? (
              <p className={s.note}>The plan can't be drawn right now.</p>
            ) : (
              <>
                {rooms.buildings.map((b) => (
                  <Sheet key={b.name || "-"} building={b} numbers={numbers} />
                ))}
                {placed === 0 ? (
                  <p className={s.note}>
                    {all.length === 0 ? "There are no rooms yet. " : "No rooms have been placed on the plan yet. "}
                    {rooms.canArrange ? <Link href={all.length === 0 ? "/rooms" : "/rooms/map"}>{all.length === 0 ? "Add rooms" : "Arrange the rooms"}</Link> : "Ask an administrator to arrange them."}
                  </p>
                ) : rooms.canArrange ? (
                  <p>
                    <Link href="/rooms/map">Arrange the rooms</Link>
                  </p>
                ) : null}
              </>
            )}
          </div>

          <div className={s.side}>
            {marked.length > 0 ? (
              <section className={s.sheet} aria-labelledby="bp-rev-h">
                <h2 id="bp-rev-h">Revision notes</h2>
                <ol className={s.revisions}>
                  {marked.map((r) => (
                    <li key={r.id}>
                      <span className={s.num} aria-hidden="true">
                        {numbers.get(r.id)}
                      </span>
                      <div>
                        <Link href={r.href}>{r.name}</Link>
                        {r.map === null ? <span className={s.dim}> (not on the plan)</span> : null}
                        <ul>
                          {r.marks.map((m, i) => (
                            <li key={`${m.href}-${i}`}>
                              <Link href={m.href}>{m.title}</Link>
                              <span className={m.tone === "bad" ? s.hot : s.warn}> {m.detail}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {hidden("needs") ? null : (
              <section className={s.sheet} aria-labelledby="bp-needs-h">
                <h2 id="bp-needs-h">Needs you</h2>
                {snapshot.needs.state !== "ok" ? (
                  <p className={s.note}>The list of things that need you can't be shown right now.</p>
                ) : needs.length === 0 ? (
                  <p className={s.note}>Nothing needs you right now.</p>
                ) : (
                  <ul className={s.needs}>
                    {needs.map((n) => (
                      <li key={n.id}>
                        <Link href={n.href}>{n.title}</Link>
                        <p>{n.context}</p>
                        {n.actions.map((a, i) => (
                          <NeedActionButton key={`${a.kind}-${i}`} action={a} meId={snapshot.user.id} onChanged={() => void refresh()} buttonClassName={s.act} />
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {hidden("service") || (!svc && !missing) ? null : (
              <section className={s.sheet} aria-labelledby="bp-svc-h">
                <h2 id="bp-svc-h">Next service</h2>
                {svc ? (
                  <p>
                    <Link href={svc.href}>{svc.title}</Link>
                    {svc.startsAt ? `, ${formatWeekdayInZone(new Date(svc.startsAt), snapshot.timezone)} ${serviceTimes(svc, snapshot.timezone)}` : ""}
                  </p>
                ) : (
                  <p className={s.note}>{missing}</p>
                )}
              </section>
            )}
          </div>
        </div>

        <div className={s.foot}>
          {chips.length > 0 ? (
            <ul aria-label="Create">
              {chips.map(({ href, label }) => (
                <li key={href}>
                  <Link href={href}>{label}</Link>
                </li>
              ))}
            </ul>
          ) : null}
          <LookPickerButton className={s.picker} />
        </div>
      </main>
    </div>
  );
}
