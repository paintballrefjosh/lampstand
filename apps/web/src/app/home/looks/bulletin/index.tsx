"use client";

import Link from "next/link";
import { EB_Garamond } from "next/font/google";
import { formatTimeInZone, formatWeekdayInZone, rankNeeds, zonedParts } from "@lampstand/shared";
import type { LookProps } from "../../look-props";
import { useSectionHidden } from "../../home-look-context";
import { useHomeSnapshot } from "../../use-home-snapshot";
import { NeedActionButton } from "../../parts/need-action";
import { RelativeTime } from "../../parts/relative-time";
import { LookSearch } from "../../parts/look-search";
import { GREETING, areaText, createShortcuts, recentItems, serviceMissing, visibleAreas } from "../../parts/home-model";
import { LookPickerButton } from "../../picker/look-picker";
import s from "./bulletin.module.css";

const serif = EB_Garamond({ subsets: ["latin"], weight: ["400", "500", "600"], style: ["normal", "italic"], display: "swap" });

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default function BulletinLook(props: LookProps) {
  const { snapshot, refresh } = useHomeSnapshot(props.snapshot, []);
  const hidden = useSectionHidden();
  const tz = snapshot.timezone;
  const today = zonedParts(new Date(snapshot.generatedAt), tz);
  const svc = snapshot.service.state === "ok" ? snapshot.service.data : null;
  const missing = serviceMissing(snapshot);
  const order = hidden("service") ? [] : (svc?.times ?? []).filter((t) => t.startsAt).sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!));
  const serving = hidden("serving") ? [] : (svc?.team?.positions ?? []).filter((p) => p.people.length > 0);
  const needs = snapshot.needs.state === "ok" ? rankNeeds(snapshot.needs.data) : [];
  const areas = hidden("systems") ? [] : visibleAreas(snapshot);
  const recent = hidden("recent") ? [] : recentItems(snapshot);
  const chips = hidden("create") ? [] : createShortcuts(props.me.access);

  return (
    <div data-look="bulletin" className={`${s.root} ${serif.className}`}>
      <main className={s.sheet}>
        <div className={s.masthead}>
          {snapshot.site.name ? <p className={s.church}>{snapshot.site.name}</p> : null}
          <h1>
            {GREETING[snapshot.dayPart]}, {snapshot.user.firstName}
          </h1>
          <p className={s.date}>
            {formatWeekdayInZone(new Date(snapshot.generatedAt), tz)}, {MONTHS[today.month - 1]} {today.day}, {today.year}
          </p>
          <LookSearch className={s.search} />
        </div>

        <div className={s.fold}>
          <div className={s.page}>
            {svc && !hidden("service") ? (
              <section aria-labelledby="bul-order-h">
                <h2 id="bul-order-h">Order of service</h2>
                <p className={s.lede}>
                  <Link href={svc.href}>{svc.title}</Link>
                  {svc.startsAt ? `, ${formatWeekdayInZone(new Date(svc.startsAt), tz)}` : ""}
                </p>
                <ul className={s.order}>
                  {order.map((t) => (
                    <li key={t.id}>
                      <span>{t.name || (t.kind === "rehearsal" ? "Rehearsal" : "Service")}</span>
                      <i aria-hidden="true" />
                      <span>{formatTimeInZone(new Date(t.startsAt!), tz)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : missing && !hidden("service") ? (
              <p className={s.quiet}>{missing}</p>
            ) : null}

            {serving.length > 0 ? (
              <section aria-labelledby="bul-serving-h">
                <h2 id="bul-serving-h">Serving</h2>
                <dl className={s.serving}>
                  {serving.map((p) => (
                    <div key={p.name}>
                      <dt>{p.name}</dt>
                      <dd>
                        {p.people.map((person, i) => (
                          <span key={`${person.name}-${i}`}>
                            {i > 0 ? ", " : ""}
                            {person.name}
                            {person.status === "waiting" ? <em> (not yet answered)</em> : person.status === "declined" ? <em> (cannot come)</em> : null}
                          </span>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}

            {areas.length > 0 ? (
              <section aria-labelledby="bul-sys-h">
                <h2 id="bul-sys-h">The building</h2>
                <ul className={s.order}>
                  {areas.map((a) => (
                    <li key={a.key} className={a.state === "ok" && a.down > 0 ? s.rubric : ""}>
                      <Link href={a.href}>{a.label}</Link>
                      <i aria-hidden="true" />
                      <span>{areaText(a)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          <div className={s.page}>
            {hidden("needs") ? null : (
              <section aria-labelledby="bul-needs-h">
                <h2 id="bul-needs-h">Announcements</h2>
                {snapshot.needs.state !== "ok" ? (
                  <p className={s.quiet}>Announcements can't be shown right now.</p>
                ) : needs.length === 0 ? (
                  <p className={s.quiet}>Nothing needs you today.</p>
                ) : (
                  <ul className={s.notices}>
                    {needs.map((n) => (
                      <li key={n.id}>
                        <Link href={n.href} className={n.severity === "urgent" ? s.urgent : ""}>
                          {n.title}
                        </Link>
                        <p>
                          {n.severity === "urgent" ? <strong>Urgent. </strong> : null}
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

            {recent.length > 0 ? (
              <section aria-labelledby="bul-read-h">
                <h2 id="bul-read-h">Further reading</h2>
                <ul className={s.reading}>
                  {recent.map((r) => (
                    <li key={r.id}>
                      <Link href={r.href}>{r.title}</Link>
                      <em>
                        {" "}
                        {r.kind}, <RelativeTime at={r.at} serverNow={snapshot.generatedAt} />
                      </em>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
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
          {snapshot.site.tagline.trim() ? <p>{snapshot.site.tagline}</p> : null}
          <LookPickerButton className={s.picker} />
        </div>
      </main>
    </div>
  );
}
