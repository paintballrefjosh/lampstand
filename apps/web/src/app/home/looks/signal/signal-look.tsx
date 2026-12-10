"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { BookOpen, FileText, ListChecks, StickyNote, Ticket, UserX, WifiOff, type LucideIcon } from "lucide-react";
import {
  formatTimeInZone,
  formatWeekdayInZone,
  rankNeeds,
  summarize,
  type HomeSnapshot,
  type NeedItem,
} from "@lampstand/shared";
import type { LookProps } from "../../look-props";
import { useSectionHidden } from "../../home-look-context";
import { useHomeSnapshot } from "../../use-home-snapshot";
import { Countdown } from "../../parts/countdown";
import { NeedActionButton } from "../../parts/need-action";
import { RelativeTime } from "../../parts/relative-time";
import { SearchField } from "../../parts/search-field";
import { LookPickerButton } from "../../picker/look-picker";
import s from "./signal.module.css";

/**
 * The layout Neon and Matrix share. Each look supplies its own CSS Module (the colors, glow and
 * type, which the contrast check reads), its font class and, for Matrix, a decoration layer. This
 * file is presentation only and reads the same snapshot as every other look.
 */
export interface SignalSkin {
  id: "neon" | "matrix";
  /** The look's own CSS Module root class (holds its color tokens). */
  rootClass: string;
  /** The look's font class names. */
  fontClass: string;
  /** Painted behind the content, aria-hidden. */
  backdrop?: ReactNode;
  /** The small label above the greeting. */
  kicker: string;
  /** Text of the prompt-style marks before headings. */
  mark: string;
}

const GREETING = { morning: "Good morning", afternoon: "Good afternoon", evening: "Good evening" } as const;
const SOURCE_ICON = { ticket: Ticket, system: WifiOff, team: UserX, checklist: ListChecks } as const;
const CREATE: { module: string; href: string; label: string; Icon: LucideIcon }[] = [
  { module: "tickets", href: "/tickets/new", label: "New ticket", Icon: Ticket },
  { module: "wiki", href: "/wiki/new", label: "New wiki page", Icon: BookOpen },
  { module: "notes", href: "/notes", label: "New note", Icon: StickyNote },
  { module: "checklists", href: "/checklists", label: "Checklists", Icon: ListChecks },
];

function Needs({ snapshot, refresh, mark }: { snapshot: HomeSnapshot; refresh: () => void; mark: string }) {
  const needs = snapshot.needs;
  const ranked = needs.state === "ok" ? rankNeeds(needs.data) : [];
  const primaryId = ranked[0]?.id;
  return (
    <section className={`${s.panel} ${s.needsPanel}`} aria-labelledby="sig-needs-h">
      <h2 id="sig-needs-h">
        <span aria-hidden="true">{mark}</span>
        Needs you
        {ranked.length > 0 ? <span className={s.count}>{ranked.length}</span> : null}
      </h2>
      {needs.state !== "ok" ? (
        <p className={s.quiet}>The list of things that need you can't be shown right now.</p>
      ) : ranked.length === 0 ? (
        <p className={s.quiet}>Nothing needs you right now.</p>
      ) : (
        <ul className={s.needs}>
          {ranked.map((item: NeedItem) => {
            const Icon = SOURCE_ICON[item.source];
            const tone = item.severity === "urgent" ? s.hot : item.severity === "soon" ? s.warn : "";
            return (
              <li key={item.id} className={`${s.need} ${tone}`}>
                <Icon className={s.icon} aria-hidden="true" />
                <span className={s.needBody}>
                  <Link href={item.href} className={s.needTitle}>
                    {item.title}
                  </Link>
                  <span className={s.meta}>
                    {item.context}
                    {item.dueAt ? (
                      <>
                        {item.context ? ". " : ""}
                        <b className={s.due}>
                          Due <RelativeTime at={item.dueAt} serverNow={snapshot.generatedAt} />
                        </b>
                      </>
                    ) : null}
                  </span>
                </span>
                {item.actions.length > 0 ? (
                  <span className={s.acts}>
                    {item.actions.map((a, i) => (
                      <NeedActionButton
                        key={`${a.kind}-${i}`}
                        action={a}
                        meId={snapshot.user.id}
                        onChanged={refresh}
                        buttonClassName={`${s.act} ${item.id === primaryId && i === 0 ? s.actPrimary : ""}`}
                      />
                    ))}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Service({ snapshot, mark }: { snapshot: HomeSnapshot; mark: string }) {
  const sec = snapshot.service;
  // Nothing scheduled that this person can see is not an error: say nothing.
  if (sec.state === "forbidden" || (sec.state === "unavailable" && sec.reason === "no upcoming service")) return null;
  if (sec.state !== "ok") {
    return (
      <section className={s.panel} aria-labelledby="sig-svc-h">
        <h2 id="sig-svc-h">
          <span aria-hidden="true">{mark}</span>
          Next service
        </h2>
        <p className={s.quiet}>
          {sec.state === "unconfigured" ? "Planning Center isn't set up." : "Planning Center can't be reached right now."}
        </p>
      </section>
    );
  }
  const svc = sec.data;
  const tz = snapshot.timezone;
  const start = svc.startsAt ? new Date(svc.startsAt) : null;
  const times = svc.times
    .filter((t) => t.kind === "service" && t.startsAt)
    .map((t) => formatTimeInZone(new Date(t.startsAt as string), tz));
  const timesText = times.length > 1 ? `${times.slice(0, -1).join(", ")} and ${times[times.length - 1]}` : (times[0] ?? (start ? formatTimeInZone(start, tz) : ""));
  const team = svc.team;
  const total = team ? team.confirmed + team.waiting + team.declined : 0;
  return (
    <section className={s.panel} aria-labelledby="sig-svc-h">
      <h2 id="sig-svc-h">
        <span aria-hidden="true">{mark}</span>
        Next service
        <Link href={svc.href}>Plan</Link>
      </h2>
      <p className={s.big}>{svc.title}</p>
      <p className={s.meta}>
        {start ? `${formatWeekdayInZone(start, tz)} ` : ""}
        {timesText}
        {start ? (
          <>
            {timesText ? ", in " : "In "}
            <Countdown to={start} serverNow={snapshot.generatedAt} />
          </>
        ) : null}
      </p>
      {team && total > 0 ? (
        <div className={s.team}>
          <div className={s.bar} aria-hidden="true">
            {team.confirmed > 0 ? <i className={s.segOk} style={{ flex: team.confirmed }} /> : null}
            {team.waiting > 0 ? <i className={s.segWait} style={{ flex: team.waiting }} /> : null}
            {team.declined > 0 ? <i className={s.segNo} style={{ flex: team.declined }} /> : null}
          </div>
          <p className={s.meta}>
            {team.confirmed} confirmed, {team.waiting} waiting, {team.declined} declined
          </p>
        </div>
      ) : null}
    </section>
  );
}

function Systems({ snapshot, mark }: { snapshot: HomeSnapshot; mark: string }) {
  const sec = snapshot.systems;
  if (sec.state !== "ok") return null;
  const areas = sec.data.areas.filter((a) => a.state !== "forbidden");
  if (areas.length === 0) return null;
  return (
    <section className={s.panel} aria-labelledby="sig-sys-h">
      <h2 id="sig-sys-h">
        <span aria-hidden="true">{mark}</span>
        Systems
        <Link href="/monitoring">Monitoring</Link>
      </h2>
      <ul className={s.systems}>
        {areas.map((a) => {
          const ok = a.state === "ok";
          const text = !ok
            ? (a.note ?? (a.state === "unconfigured" ? "Not set up" : "Unavailable"))
            : a.down > 0
              ? `${a.down} down`
              : a.total > 0
                ? `${a.up} up`
                : (a.note ?? "Nothing monitored");
          return (
            <li key={a.key} className={ok && a.down > 0 ? s.bad : ""}>
              <Link href={a.href}>
                <span className={`${s.dot} ${ok ? "" : s.dotOff}`} aria-hidden="true" />
                <span className={s.sysLabel}>{a.label}</span>
                <span className={s.sysValue}>{text}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Recent({ snapshot, mark }: { snapshot: HomeSnapshot; mark: string }) {
  const items: { id: string; kind: "Wiki" | "Note"; title: string; href: string; at: string }[] = [];
  if (snapshot.wiki.state === "ok") for (const w of snapshot.wiki.data.recent) items.push({ id: `w-${w.id}`, kind: "Wiki", title: w.title, href: w.href, at: w.updatedAt });
  if (snapshot.notes.state === "ok") for (const n of snapshot.notes.data.recent) items.push({ id: `n-${n.id}`, kind: "Note", title: n.title, href: n.href, at: n.updatedAt });
  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const top = items.slice(0, 4);
  if (top.length === 0) return null;
  return (
    <section className={s.panel} aria-labelledby="sig-recent-h">
      <h2 id="sig-recent-h">
        <span aria-hidden="true">{mark}</span>
        Recently changed
      </h2>
      <ul className={s.recent}>
        {top.map((it) => {
          const Icon = it.kind === "Wiki" ? BookOpen : FileText;
          return (
            <li key={it.id}>
              <Link href={it.href}>
                <Icon aria-hidden="true" />
                <span>
                  {it.title}
                  <small>
                    {it.kind}, <RelativeTime at={it.at} serverNow={snapshot.generatedAt} />
                  </small>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SignalLook({ skin, ...props }: LookProps & { skin: SignalSkin }) {
  const { snapshot, refresh } = useHomeSnapshot(props.snapshot, []);
  const hidden = useSectionHidden();
  const tokens = summarize(snapshot);
  const chips = hidden("create") ? [] : CREATE.filter((c) => props.me.access[c.module] !== undefined);
  const tagline = snapshot.site.tagline.trim();
  const showNeeds = !hidden("needs");
  const side = [
    hidden("service") ? null : <Service key="svc" snapshot={snapshot} mark={skin.mark} />,
    hidden("systems") ? null : <Systems key="sys" snapshot={snapshot} mark={skin.mark} />,
    hidden("recent") ? null : <Recent key="rec" snapshot={snapshot} mark={skin.mark} />,
  ].filter(Boolean);

  return (
    <div data-look={skin.id} className={`${skin.rootClass} ${skin.fontClass} ${s.root}`}>
      {skin.backdrop}
      <div className={s.wrap}>
        <header className={`${s.panel} ${s.hero}`}>
          <p className={s.kicker}>{skin.kicker}</p>
          <h1 className={s.title}>
            {GREETING[snapshot.dayPart]}, {snapshot.user.firstName}
          </h1>
          <p className={s.summary}>
            {tokens.length === 0
              ? "Here's what needs your attention."
              : tokens.map((t, i) =>
                  t.kind === "text" ? (
                    <span key={i}>{t.text}</span>
                  ) : (
                    <Link key={i} href={t.href} className={`${s.tok} ${t.tone === "bad" ? s.tokBad : t.tone === "warn" ? s.tokWarn : ""}`}>
                      {t.text}
                    </Link>
                  ),
                )}
          </p>
          <div className={s.search} role="search">
            <SearchField
              placeholder="Search tickets, wiki pages, notes, hosts and devices"
              inputClassName={s.searchInput}
              panelClassName={s.searchPanel}
              iconClassName={s.searchIcon}
              trailing={<kbd className={s.kbd}>Ctrl K</kbd>}
            />
          </div>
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
        </header>

        {showNeeds || side.length > 0 ? (
          <main className={`${s.body} ${showNeeds ? "" : s.bodyWide}`}>
            {showNeeds ? <Needs snapshot={snapshot} refresh={() => void refresh()} mark={skin.mark} /> : null}
            {side.length > 0 ? <aside className={s.side} aria-label="Service, systems and recent changes">{side}</aside> : null}
          </main>
        ) : null}

        <footer className={s.foot}>
          {tagline ? <p>{tagline}</p> : null}
          <LookPickerButton className={s.picker} />
        </footer>
      </div>
    </div>
  );
}
