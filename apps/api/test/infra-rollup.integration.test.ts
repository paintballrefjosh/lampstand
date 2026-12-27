import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { InfraCollector, flowTotals } from "../src/infra/infra-collector";
import * as schema from "../src/db/schema";

/**
 * The rollup SQL (byte figures and the busiest filesystem's mount) against a migrated scratch database. It empties the
 * tables it touches.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("infra rollups", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const target = "00000000-0000-4000-8000-0000000000a1";

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 3 });
    db = drizzle(pool, { schema });
    await pool.query("DELETE FROM infra_metric_rollups");
    await pool.query("DELETE FROM infra_metric_samples");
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
    await add(1_000, "flow", flowTotals({ interfaces: [{ rxBytesPerSec: 10, txBytesPerSec: 1 }, { rxBytesPerSec: 30, txBytesPerSec: 3 }], disks: [{ readBytesPerSec: 5, writeBytesPerSec: 7 }] }));
    await add(2_000, "flow", flowTotals({ interfaces: [{ rxBytesPerSec: 60, txBytesPerSec: 6 }], disks: [] }));
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector["rollup"]();
    await collector["rollup"]();
    const rows = await db.select().from(schema.infraMetricRollups);
    const of = (id: string) => rows.find((r) => r.entityId === id && r.bucket === "5m")!.metrics as Record<string, never>;
    expect(of("new")).toMatchObject({ memUsedBytes: { avg: 2000 }, memTotalBytes: { avg: 4000 }, diskUsedBytes: { avg: 20 }, diskMount: "/data" });
    expect(of("old")).toMatchObject({ memUsedBytes: { avg: null }, diskMount: null });
    // Devices are summed per sample, then the samples averaged.
    expect(of("flow")).toMatchObject({ netRxBytesPerSec: { min: 40, avg: 50, max: 60 }, netTxBytesPerSec: { avg: 5 }, diskReadBytesPerSec: { avg: 5 }, diskWriteBytesPerSec: { avg: 7 } });
    expect(of("old")).toMatchObject({ netRxBytesPerSec: { avg: null }, diskReadBytesPerSec: { avg: null } });
    expect(rows.some((r) => r.bucket === "1h")).toBe(true);
  });

  it("recomputes the oldest bucket of the lookback from the whole bucket, not just its tail", async () => {
    // The hour the 2 h lookback starts in: one sample at its start, one at its end.
    const hour = Math.floor((Date.now() - 2 * 3_600_000) / 3_600_000) * 3_600_000;
    for (const offsetMs of [0, 3_599_000]) {
      await db.insert(schema.infraMetricSamples).values({
        targetId: target, entityKind: "target", entityId: "edge", ts: new Date(hour + offsetMs),
        cpuPct: 10, memPct: 50, diskPctMax: 60, metrics: {} as never,
      });
    }
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector["rollup"]();
    const rows = await db.select().from(schema.infraMetricRollups);
    expect(rows.find((r) => r.entityId === "edge" && r.bucket === "1h")?.samples).toBe(2);
  });
  it("rolls many series up in batches, each from its own samples, and adds later samples to a filling bucket", async () => {
    await pool.query("DELETE FROM infra_metric_samples");
    await pool.query("DELETE FROM infra_metric_rollups");
    const bucket = Math.floor(Date.now() / 300_000) * 300_000;
    const add = (n: number, kind: string, cpuPct: number, offsetMs: number) => ({
      targetId: target, entityKind: kind, entityId: `s${n}`, ts: new Date(bucket + offsetMs), cpuPct, memPct: 1, diskPctMax: 1, metrics: {} as never,
    });
    const many = Array.from({ length: 120 }, (_, n) => n);
    await db.insert(schema.infraMetricSamples).values([...many.map((n) => add(n, "container", n, 0)), add(3, "guest", 77, 0)]);
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector["rollup"]();
    const cpu = async () =>
      new Map((await db.select().from(schema.infraMetricRollups)).filter((r) => r.bucket === "5m").map((r) => [`${r.entityKind} ${r.entityId}`, [(r.metrics as { cpuPct: { avg: number } }).cpuPct.avg, r.samples]]));
    let got = await cpu();
    expect(got.size).toBe(121);
    for (const n of many) expect(got.get(`container s${n}`)).toEqual([n, 1]);
    expect(got.get("guest s3")).toEqual([77, 1]);
    // The next run starts at the bucket still filling and must not lose what it already held.
    await db.insert(schema.infraMetricSamples).values(add(3, "container", 5, 1_000));
    await collector["rollup"]();
    got = await cpu();
    expect(got.get("container s3")).toEqual([4, 2]);
    expect(got.get("container s4")).toEqual([4, 1]);
  });
});
