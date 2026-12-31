import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { PERMISSIONS, groupLocations, sectionOk, type RoomsDigest, type Section } from "@lampstand/shared";
import { DB, type Db } from "../../../db/db.module";
import { infraTargets, locations, monitors, printers, signageDevices, signageScreens, tickets } from "../../../db/schema";
import { toLocation } from "../../../assets/locations.service";
import type { HomeContext, SectionBuilder } from "../home.types";

type Room = RoomsDigest["buildings"][number]["rooms"][number];

/** The most open tickets read for the plan; a church helpdesk is well below this. */
const TICKET_SCAN = 200;

/**
 * Every room with what is wrong in it, for the Blueprint look. Rooms are readable by anyone signed in (as `/locations`);
 * each kind of mark is added only for a reader of that kind of thing.
 */
@Injectable()
export class HomeRoomsSection implements SectionBuilder<RoomsDigest> {
  constructor(@Inject(DB) private readonly db: Db) {}

  async build(ctx: HomeContext): Promise<Section<RoomsDigest>> {
    const can = (p: string) => ctx.user.permissions.includes(p);
    const list = (await this.db.select().from(locations).orderBy(asc(locations.building), asc(locations.name))).map(toLocation);
    const rooms = new Map<string, Room>(
      list.map((l) => [l.id, { id: l.id, name: l.name, href: `/rooms/${l.id}`, map: l.map, watched: 0, marks: [] }]),
    );
    const see = (id: string | null) => (id ? rooms.get(id) : undefined);

    if (can(PERMISSIONS.MONITORS_READ_ANY)) {
      const [mons, hosts] = await Promise.all([
        this.db
          .select({ id: monitors.id, name: monitors.name, status: monitors.status, locationId: monitors.locationId })
          .from(monitors)
          .where(and(eq(monitors.enabled, true), isNotNull(monitors.locationId))),
        this.db
          .select({ id: infraTargets.id, name: infraTargets.name, status: infraTargets.status, locationId: infraTargets.locationId })
          .from(infraTargets)
          .where(and(eq(infraTargets.enabled, true), isNotNull(infraTargets.locationId))),
      ]);
      for (const m of mons) {
        const room = see(m.locationId);
        if (!room) continue;
        room.watched++;
        if (m.status === "down") room.marks.push({ kind: "monitor", title: m.name, detail: "Down", tone: "bad", href: `/monitoring/${m.id}` });
      }
      for (const h of hosts) {
        const room = see(h.locationId);
        if (!room) continue;
        room.watched++;
        if (h.status === "down" || h.status === "degraded") {
          room.marks.push({ kind: "host", title: h.name, detail: h.status === "down" ? "Down" : "Degraded", tone: h.status === "down" ? "bad" : "warn", href: `/monitoring/infra/${h.id}` });
        }
      }
    }

    if (can(PERMISSIONS.SIGNAGE_READ_ANY)) {
      // "Offline" is the signage-watch job's judgment, as on the rest of the home page (signage-health.ts).
      const rows = await this.db
        .select({ id: signageScreens.id, name: signageScreens.name, locationId: signageScreens.locationId, offline: signageDevices.offlineAlerted })
        .from(signageDevices)
        .innerJoin(signageScreens, eq(signageScreens.id, signageDevices.screenId))
        .where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true)));
      for (const s of rows) {
        const room = see(s.locationId);
        if (!room) continue;
        room.watched++;
        if (s.offline) room.marks.push({ kind: "screen", title: s.name, detail: "Screen not answering", tone: "bad", href: `/signage/screens/${s.id}` });
      }
    }

    if (can(PERMISSIONS.PRINTERS_READ_ANY)) {
      const rows = await this.db
        .select({ id: printers.id, name: printers.name, status: printers.lastStatus, locationId: printers.locationId })
        .from(printers)
        .where(and(eq(printers.enabled, true), isNotNull(printers.locationId)));
      for (const p of rows) {
        const room = see(p.locationId);
        if (!room) continue;
        room.watched++;
        if (p.status === "red" || p.status === "yellow") {
          room.marks.push({ kind: "printer", title: p.name, detail: p.status === "red" ? "Printer stopped" : "Printer needs attention", tone: p.status === "red" ? "bad" : "warn", href: "/printers" });
        }
      }
    }

    if (can(PERMISSIONS.TICKETS_READ_ANY) || can(PERMISSIONS.TICKETS_READ_OWN)) {
      const mine = can(PERMISSIONS.TICKETS_READ_ANY) ? undefined : eq(tickets.createdByUserId, ctx.user.id);
      const rows = await this.db
        .select({ id: tickets.id, number: tickets.number, title: tickets.title, priority: tickets.priority, locationId: tickets.locationId })
        .from(tickets)
        .where(and(isNotNull(tickets.locationId), inArray(tickets.status, ["open", "in_progress", "waiting"]), mine))
        .limit(TICKET_SCAN);
      for (const t of rows) {
        see(t.locationId)?.marks.push({ kind: "ticket", title: t.title, detail: `Ticket ${t.number}`, tone: t.priority === "urgent" ? "bad" : "warn", href: `/tickets/${t.id}` });
      }
    }

    for (const r of rooms.values()) r.marks.sort((a, b) => (a.tone === b.tone ? a.title.localeCompare(b.title) : a.tone === "bad" ? -1 : 1));
    return sectionOk({
      buildings: groupLocations(list).map((g) => ({ name: g.building, rooms: g.rooms.map((l) => rooms.get(l.id)!) })),
      canArrange: can(PERMISSIONS.LOCATIONS_ADMIN),
    });
  }
}
