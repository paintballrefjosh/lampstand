import { describe, expect, it } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { HomeRoomsSection } from "../src/dashboard/home/sections/rooms.section";

const stamp = new Date("2026-12-30T12:00:00Z");
const room = { id: "r1", name: "Sanctuary", building: "Main", notes: "", mapX: 1, mapY: 2, mapWidth: 30, mapDepth: 20, createdAt: stamp, updatedAt: stamp };

/** Answers each table's rows and notes which tables were read. */
function fakeDb(rows: Record<string, unknown[]>) {
  const read: string[] = [];
  const db = {
    select: () => ({
      from: (table: Table) => {
        const name = getTableName(table);
        read.push(name);
        const chain: Record<string, unknown> = { then: (ok: (v: unknown[]) => unknown) => ok(rows[name] ?? []) };
        for (const step of ["where", "orderBy", "limit", "innerJoin"]) chain[step] = () => chain;
        return chain;
      },
    }),
  };
  return { db, read };
}

const build = async (permissions: string[]) => {
  const { db, read } = fakeDb({
    locations: [room],
    monitors: [{ id: "m1", name: "Internet", status: "down", locationId: "r1" }],
    tickets: [{ id: "t1", number: 7, title: "Projector", priority: "normal", locationId: "r1" }],
  });
  const res = await new HomeRoomsSection(db as never).build({ user: { id: "u1", permissions } } as never);
  if (res.state !== "ok") throw new Error(res.state);
  return { data: res.data, read, room: res.data.buildings[0]!.rooms[0]! };
};

describe("home rooms section (Blueprint)", () => {
  it("shows the rooms, and nothing in them, to someone who may read only rooms", async () => {
    const r = await build([]);
    expect(r.read).toEqual(["locations"]);
    expect(r.room).toMatchObject({ name: "Sanctuary", map: { x: 1, y: 2, width: 30, depth: 20 }, watched: 0, marks: [] });
    expect(r.data.canArrange).toBe(false);
  });

  it("adds each kind of mark only for a reader of it", async () => {
    const tickets = await build([PERMISSIONS.TICKETS_READ_OWN]);
    expect(tickets.read).not.toContain("monitors");
    expect(tickets.room.marks.map((m) => m.kind)).toEqual(["ticket"]);

    const both = await build([PERMISSIONS.TICKETS_READ_ANY, PERMISSIONS.MONITORS_READ_ANY]);
    expect(both.room.marks.map((m) => m.kind)).toEqual(["monitor", "ticket"]); // down sorts first
    expect(both.room.watched).toBe(1);
  });
});
