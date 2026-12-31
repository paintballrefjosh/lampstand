"use client";

import Link from "next/link";
import { Marcellus, Source_Sans_3 } from "next/font/google";
import { churchSeason, formatWeekdayInZone, rankNeeds, zonedParts } from "@lampstand/shared";
import type { LookProps } from "../../look-props";
import { useSectionHidden } from "../../home-look-context";
import { useHomeSnapshot } from "../../use-home-snapshot";
import { Countdown } from "../../parts/countdown";
import { NeedActionButton } from "../../parts/need-action";
import { RelativeTime } from "../../parts/relative-time";
import { LookSearch } from "../../parts/look-search";
import { GREETING, areaText, createShortcuts, recentItems, serviceMissing, serviceTimes, visibleAreas } from "../../parts/home-model";
import { LookPickerButton } from "../../picker/look-picker";
import { Wheel } from "./wheel";
import s from "./church-year.module.css";

const head = Marcellus({ subsets: ["latin"], weight: "400", variable: "--year-head", display: "swap" });
const body = Source_Sans_3({ subsets: ["latin"], display: "swap" });

export default function ChurchYearLook(props: LookProps) {
  const { snapshot, refresh } = useHomeSnapshot(props.snapshot, []);
  const hidden = useSectionHidden();
  const tz = snapshot.timezone;
  // The season on the site's calendar, from the snapshot's own time so server and browser agree.
  const d = zonedParts(new Date(snapshot.generatedAt), tz);
  const season = churchSeason(d.year, d.month, d.day);
  const svc = snapshot.service.state === "ok" ? snapshot.service.data : null;
  const missing = serviceMissing(snapshot);
  const needs = snapshot.needs.state === "ok" ? rankNeeds(snapshot.needs.data) : [];
  const areas = hidden("systems") ? [] : visibleAreas(snapshot);
  const recent = hidden("recent") ? [] : recentItems(snapshot);
  const chips = hidden("create") ? [] : createShortcuts(props.me.access);

  return (
    <div data-look="church-year" data-color={season.color} className={`${s.root} ${head.variable} ${body.className}`}>
      <main className={s.wrap}>
        <div className={s.hero}>
          <Wheel season={season} />
          <div className={s.heroText}>
            <h1>
              {GREETING[snapshot.dayPart]}, {snapshot.user.firstName}
            </h1>
            <p className={s.season}>
              It is {season.name}, and the color is {season.colorName}. {season.next.name} begins in {season.next.inDays} {season.next.inDays === 1 ? "day" : "days"}.
            </p>
            {svc && !hidden("service") ? (
              <p className={s.service}>
                <Link href={svc.href}>{svc.title}</Link>
                {svc.startsAt ? (
                  <>
                    , {formatWeekdayInZone(new Date(svc.startsAt), tz)} {serviceTimes(svc, tz)}, in <Countdown to={svc.startsAt} serverNow={snapshot.generatedAt} />
                  </>
                ) : null}
              </p>
            ) : missing && !hidden("service") ? (
              <p className={s.service}>{missing}</p>
            ) : null}
            <LookSearch className={s.search} />
            {chips.length > 0 ? (
              <ul className={s.chips} aria-label="Create">
                {chips.map(({ href, label, Icon }) => (
                  <li key={href}>
                    <Link href={href}>
                      <Icon aria-hidden="true" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>

        <div className={s.columns}>
          {hidden("needs") ? null : (
            <section className={s.card} aria-labelledby="year-needs-h">
              <h2 id="year-needs-h">Needs you</h2>
              {snapshot.needs.state !== "ok" ? (
                <p className={s.quiet}>The list of things that need you can't be shown right now.</p>
              ) : needs.length === 0 ? (
                <p className={s.quiet}>Nothing needs you right now.</p>
              ) : (
                <ul className={s.list}>
                  {needs.map((n) => (
                    <li key={n.id}>
                      <Link href={n.href}>{n.title}</Link>
                      <p>
                        {n.severity === "urgent" ? <strong className={s.hot}>Urgent. </strong> : null}
                        {n.context}
                        {n.dueAt ? (
                          <>
                            {n.context ? ". " : ""}Due <RelativeTime at={n.dueAt} serverNow={snapshot.generatedAt} />
                          </>
                        ) : null}
                      </p>
                      {n.actions.map((a, i) => (
                        <NeedActionButton key={`${a.kind}-${i}`} action={a} meId={snapshot.user.id} onChanged={() => void refresh()} buttonClassName={s.act} />
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {areas.length > 0 || recent.length > 0 ? (
            <div className={s.side}>
              {areas.length > 0 ? (
                <section className={s.card} aria-labelledby="year-sys-h">
                  <h2 id="year-sys-h">Systems</h2>
                  <ul className={s.systems}>
                    {areas.map((a) => (
                      <li key={a.key}>
                        <Link href={a.href}>{a.label}</Link>
                        <span className={a.state === "ok" && a.down > 0 ? s.hot : ""}>{areaText(a)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {recent.length > 0 ? (
                <section className={s.card} aria-labelledby="year-recent-h">
                  <h2 id="year-recent-h">Recently changed</h2>
                  <ul className={s.list}>
                    {recent.map((r) => (
                      <li key={r.id}>
                        <Link href={r.href}>{r.title}</Link>
                        <p>
                          {r.kind}, <RelativeTime at={r.at} serverNow={snapshot.generatedAt} />
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className={s.foot}>
          <LookPickerButton className={s.picker} />
        </div>
      </main>
    </div>
  );
}
