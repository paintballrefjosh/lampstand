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
});
