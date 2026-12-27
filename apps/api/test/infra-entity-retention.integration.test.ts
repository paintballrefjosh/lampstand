import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { InfraCollector } from "../src/infra/infra-collector";
import { InfraService } from "../src/infra/infra.service";
import * as schema from "../src/db/schema";

/**
 * What happens to a container that disappears: listed for a day, deleted after a week. Against a migrated scratch
 * database; it empties the tables it touches.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("gone infra entities", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const target = "00000000-0000-4000-8000-0000000000a2";
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 3 });
    db = drizzle(pool, { schema });
    await pool.query("DELETE FROM infra_entities");
    await pool.query("DELETE FROM infra_targets WHERE id = $1", [target]);
    await db.insert(schema.infraTargets).values({ id: target, name: "entity-test", kind: "linux", host: "192.0.2.2" } as never);
    const rows = [
      ["here", true, ago(24 * 30)],
      ["just-gone", false, ago(1)],
      ["gone-two-days", false, ago(48)],
      ["gone-long", false, ago(24 * 8)],
    ] as const;
    for (const [name, present, lastSeenAt] of rows) {
      await db.insert(schema.infraEntities).values({
        targetId: target, entityKind: "container", externalId: name, name, status: "running", present, lastSeenAt,
      });
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("lists present and recently gone entities only", async () => {
    const service = new InfraService(db as never, ...([] as never[]));
    const names = (await service.entities(target)).map((e) => e.name);
    expect(names).toEqual(["here", "just-gone"]);
  });

  it("deletes only what has been gone for a week", async () => {
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector.prune();
    const rows = await db.select().from(schema.infraEntities);
    expect(rows.map((r) => r.name).sort()).toEqual(["gone-two-days", "here", "just-gone"]);
  });

  it("leaves a kind the poll could not list, and marks the rest absent", async () => {
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    const write = (skippedKinds?: string[]) =>
      collector["writeResults"](
        { id: target, name: "entity-test", status: "up", capabilities: [], options: {} } as never,
        { ok: true, target: { cpuPct: null, memPct: null, diskPctMax: null, metrics: {} }, entities: [], skippedKinds } as never,
      ).catch(() => {}); // alerting and realtime after the write have no collaborators here
    const present = async () => (await db.select().from(schema.infraEntities)).filter((r) => r.present).map((r) => r.name);
    await write(["container"]);
    expect(await present()).toEqual(["here"]);
    await write();
    expect(await present()).toEqual([]);
  });

  it("saves what a poll found in batches: new, changed, listed twice and back again", async () => {
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    const one = (n: number, over: object = {}) => ({ entityKind: "container", externalId: `b${n}`, name: `batch-${n}`, status: "running", state: { n }, ...over });
    const write = (entities: unknown[]) =>
      collector["writeResults"](
        { id: target, name: "entity-test", status: "up", capabilities: [], options: {} } as never,
        { ok: true, target: { cpuPct: null, memPct: null, diskPctMax: null, metrics: {} }, entities } as never,
      ).catch(() => {});
    const batch = async () => (await db.select().from(schema.infraEntities)).filter((r) => r.name.startsWith("batch-"));
    const many = Array.from({ length: 230 }, (_, n) => one(n, { groupKey: "app", health: "healthy" }));
    await write(many);
    const first = await batch();
    expect(first).toHaveLength(230);
    await write([...many.slice(2), one(1, { status: "exited", state: { n: "new" } }), one(5, { name: "batch-5-last" })]);
    const rows = new Map((await batch()).map((r) => [r.externalId, r]));
    expect(rows.size).toBe(230);
    expect(rows.get("b0")).toMatchObject({ present: false, health: "healthy" });
    // Every field is the new row's own, an empty one included, and the row keeps its id and first sighting.
    expect(rows.get("b1")).toMatchObject({ present: true, status: "exited", state: { n: "new" }, groupKey: null, health: null });
    expect(rows.get("b5")).toMatchObject({ name: "batch-5-last" });
    const was = first.find((r) => r.externalId === "b1")!;
    expect(rows.get("b1")).toMatchObject({ id: was.id, firstSeenAt: was.firstSeenAt });
    await write(many);
    expect((await batch()).every((r) => r.present && r.groupKey === "app")).toBe(true);
  });
});
