"use client";

import Link from "next/link";
import { Barlow_Condensed, Barlow } from "next/font/google";
import { formatTimeInZone, formatWeekdayInZone, rankNeeds, zonedParts, type HomeSnapshot, type NeedItem } from "@lampstand/shared";
import type { LookProps } from "../../look-props";
import { useSectionHidden } from "../../home-look-context";
import { useHomeSnapshot } from "../../use-home-snapshot";
import { Countdown } from "../../parts/countdown";
import { NeedActionButton } from "../../parts/need-action";
import { RelativeTime } from "../../parts/relative-time";
import { LookSearch } from "../../parts/look-search";
import { GREETING, areaText, createShortcuts, recentItems, serviceMissing, serviceTimes, visibleAreas } from "../../parts/home-model";
import { LookPickerButton } from "../../picker/look-picker";
import { Flaps } from "./flap";
import s from "./departures.module.css";

const head = Barlow_Condensed({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--dep-head", display: "swap" });
const body = Barlow({ subsets: ["latin"], weight: ["400", "500", "600"], display: "swap" });

const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The board's clock column: the time today, the weekday this week, else the date. */
function boardTime(at: string | null, snapshot: HomeSnapshot): string {
  if (!at) return "Now";
  const d = new Date(at);
  const then = zonedParts(d, snapshot.timezone);
  const now = zonedParts(new Date(snapshot.generatedAt), snapshot.timezone);
  if (then.year === now.year && then.month === now.month && then.day === now.day) {
    return formatTimeInZone(d, snapshot.timezone).replace(" ", "").replace("m", "");
  }
  const away = Math.abs(d.getTime() - Date.parse(snapshot.generatedAt)) / 86_400_000;
  return away < 6 ? WEEKDAY[then.weekday - 1]! : `${then.month}/${then.day}`;
}

function status(item: NeedItem, now: string): { text: string; tone?: "hot" | "warn" } {
  if (item.dueAt && Date.parse(item.dueAt) < Date.parse(now)) return { text: "Late", tone: "hot" };
  if (item.severity === "urgent") return { text: "Urgent", tone: "hot" };
  if (item.severity === "soon") return { text: "Soon", tone: "warn" };
  return { text: "Open" };
}

export default function DeparturesLook(props: LookProps) {
  const { snapshot, refresh } = useHomeSnapshot(props.snapshot, []);
  const hidden = useSectionHidden();
  const chips = hidden("create") ? [] : createShortcuts(props.me.access);
  const ranked = snapshot.needs.state === "ok" ? rankNeeds(snapshot.needs.data) : [];
  const svc = snapshot.service.state === "ok" ? snapshot.service.data : null;
  const missing = serviceMissing(snapshot);
  const areas = hidden("systems") ? [] : visibleAreas(snapshot);
  const recent = hidden("recent") ? [] : recentItems(snapshot);
  const now = new Date(snapshot.generatedAt);

  return (
    <div data-look="departures" className={`${s.root} ${head.variable} ${body.className}`}>
      <main className={s.wrap}>
        <div className={s.sign}>
          <h1 className={s.title}>Departures</h1>
          <p className={s.greet}>
            {GREETING[snapshot.dayPart]}, {snapshot.user.firstName}. {formatWeekdayInZone(now, snapshot.timezone)}
          </p>
          <p className={s.clock}>
            <Flaps text={formatTimeInZone(now, snapshot.timezone)} />
          </p>
        </div>

        <div className={s.stack}>
          {svc ? (
            <section className={s.next} aria-labelledby="dep-next-h">
              <h2 id="dep-next-h">Next service</h2>
              <p className={s.destination}>
                <Link href={svc.href}>{svc.title}</Link>
              </p>
              <p className={s.sub}>
                {svc.startsAt ? `${formatWeekdayInZone(new Date(svc.startsAt), snapshot.timezone)} ` : ""}
                {serviceTimes(svc, snapshot.timezone)}
                {svc.team ? `. ${svc.team.confirmed} confirmed, ${svc.team.waiting} waiting, ${svc.team.declined} declined` : ""}
              </p>
              {svc.startsAt ? (
                <p className={s.countdown}>
                  Departs in{" "}
                  <strong>
                    <Countdown to={svc.startsAt} serverNow={snapshot.generatedAt} />
                  </strong>
                </p>
              ) : null}
            </section>
          ) : missing ? (
            <p className={s.note}>{missing}</p>
          ) : null}

          {hidden("needs") ? null : (
            <section className={s.board} aria-labelledby="dep-needs-h">
              <h2 id="dep-needs-h">Waiting on you</h2>
              {snapshot.needs.state !== "ok" ? (
                <p className={s.quiet}>The board can't be filled right now.</p>
              ) : ranked.length === 0 ? (
                <p className={s.quiet}>Nothing is waiting on you.</p>
              ) : (
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th scope="col">Time</th>
                      <th scope="col">Item</th>
                      <th scope="col">Status</th>
                      <th scope="col">
                        <span className={s.srOnly}>Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map((item) => {
                      const st = status(item, snapshot.generatedAt);
                      return (
                        <tr key={item.id}>
                          <td className={s.time}>
                            <Flaps text={boardTime(item.dueAt, snapshot)} width={6} />
                          </td>
                          <td className={s.item}>
                            <Link href={item.href}>{item.title}</Link>
                            <span>{item.context}</span>
                          </td>
                          <td className={s.status}>
                            <Flaps text={st.text} width={6} tone={st.tone} />
                          </td>
                          <td className={s.acts}>
                            {item.actions.map((a, i) => (
                              <NeedActionButton key={`${a.kind}-${i}`} action={a} meId={snapshot.user.id} onChanged={() => void refresh()} buttonClassName={s.act} />
                            ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {areas.length > 0 ? (
            <section className={s.board} aria-labelledby="dep-sys-h">
              <h2 id="dep-sys-h">Lines</h2>
              <ul className={s.lines}>
                {areas.map((a) => {
                  const down = a.state === "ok" && a.down > 0;
                  const good = a.state === "ok" && a.down === 0 && a.total > 0;
                  return (
                    <li key={a.key}>
                      <Link href={a.href}>
                        <span className={s.lineName}>{a.label}</span>
                        <Flaps text={good ? "On time" : down ? areaText(a) : "No data"} width={8} tone={down ? "hot" : good ? "good" : undefined} />
                        <span className={s.lineNote}>{areaText(a)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>

        <div className={s.foot}>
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
          {recent.length > 0 ? (
            <section aria-labelledby="dep-recent-h">
              <h2 id="dep-recent-h">Recently changed</h2>
              <ul className={s.recent}>
                {recent.map((r) => (
                  <li key={r.id}>
                    <Link href={r.href}>{r.title}</Link>
                    <span>
                      {r.kind}, <RelativeTime at={r.at} serverNow={snapshot.generatedAt} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <LookPickerButton className={s.picker} />
        </div>
      </main>
    </div>
  );
}
