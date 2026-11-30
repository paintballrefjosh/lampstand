import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { DashboardService } from "../src/dashboard/dashboard.service";
import { InfraCollector } from "../src/infra/infra-collector";
import * as schema from "../src/db/schema";

/**
 * The rollup SQL (byte figures and the busiest filesystem's mount) and the per-person host page layout against a
 * migrated scratch database. It empties the tables it touches.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("infra rollups and host page layout", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const target = "00000000-0000-4000-8000-0000000000a1";

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 3 });
    db = drizzle(pool, { schema });
    await pool.query("DELETE FROM infra_metric_rollups");
    await pool.query("DELETE FROM infra_metric_samples");
    await pool.query("DELETE FROM users WHERE email = 'layout@test.local'");
    await pool.query("DELETE FROM infra_targets WHERE id = $1", [target]);
    await db.insert(schema.infraTargets).values({ id: target, name: "rollup-test", kind: "linux", host: "192.0.2.1" } as never);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("rolls bytes up, keeps the latest mount, and copes with rows that have percentages only", async () => {
    const bucket = Math.floor(Date.now() / 300_000) * 300_000 - 300_000;
    const add = async (offsetMs: number, entity: string, metrics: unknown) => {
      await db.insert(schema.infraMetricSamples).values({
        targetId: target, entityKind: "target", entityId: entity, ts: new Date(bucket + offsetMs),
        cpuPct: 10, memPct: 50, diskPctMax: 60, metrics: metrics as never,
      });
    };
    await add(1_000, "new", { memory: { usedBytes: 1000, totalBytes: 4000 }, busiestFs: { mount: "/old", usedBytes: 10, totalBytes: 100 } });
    await add(2_000, "new", { memory: { usedBytes: 3000, totalBytes: 4000 }, busiestFs: { mount: "/data", usedBytes: 30, totalBytes: 100 } });
    await add(1_000, "old", {});
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector["rollup"]();
    await collector["rollup"]();
    const rows = await db.select().from(schema.infraMetricRollups);
    const of = (id: string) => rows.find((r) => r.entityId === id && r.bucket === "5m")!.metrics as Record<string, never>;
    expect(of("new")).toMatchObject({ memUsedBytes: { avg: 2000 }, memTotalBytes: { avg: 4000 }, diskUsedBytes: { avg: 20 }, diskMount: "/data" });
    expect(of("old")).toMatchObject({ memUsedBytes: { avg: null }, diskMount: null });
    expect(rows.some((r) => r.bucket === "1h")).toBe(true);
  });

  it("keeps one layout per person and removes it with the account", async () => {
    const user = (await pool.query<{ id: string }>("INSERT INTO users (email, name) VALUES ('layout@test.local','l') RETURNING id")).rows[0]!.id;
    const svc = new DashboardService(db as never, null as never);
    expect(await svc.getInfraLayout(user)).toEqual([]);
    await svc.saveInfraLayout(user, [{ id: "alerts", x: 0, y: 0, w: 12, h: 5 }]);
    await svc.saveInfraLayout(user, [{ id: "alerts", x: 0, y: 0, w: 6, h: 5, hidden: true }]);
    expect(await svc.getInfraLayout(user)).toEqual([{ id: "alerts", x: 0, y: 0, w: 6, h: 5, hidden: true }]);
    await svc.resetInfraLayout(user);
    expect(await svc.getInfraLayout(user)).toEqual([]);
    await svc.saveInfraLayout(user, [{ id: "alerts", x: 0, y: 0, w: 6, h: 5 }]);
    await pool.query("DELETE FROM users WHERE id = $1", [user]);
    expect((await pool.query("SELECT 1 FROM infra_layouts WHERE user_id = $1", [user])).rowCount).toBe(0);
  });
});
