import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { InfraCollector } from "../src/infra/infra-collector";
import { InfraService } from "../src/infra/infra.service";
import * as schema from "../src/db/schema";

/**
 * Deleting a host leaves its history to the purge job, which must take that and nothing else. Against a migrated scratch
 * database; it empties the tables it touches.
 */
const url = process.env.TEST_DATABASE_URL;
const TABLES = ["infra_metric_samples", "infra_metric_rollups", "service_metric_samples", "service_metric_rollups"];

describe.skipIf(!url)("history of a deleted host", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const gone = "00000000-0000-4000-8000-0000000000b1";
  const kept = "00000000-0000-4000-8000-0000000000b2";
  const goneService = "00000000-0000-4000-8000-0000000000c1";
  const keptService = "00000000-0000-4000-8000-0000000000c2";

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 3 });
    db = drizzle(pool, { schema });
    for (const t of TABLES) await pool.query(`DELETE FROM ${t}`);
    await pool.query("DELETE FROM infra_targets WHERE id IN ($1, $2)", [gone, kept]);
    for (const [host, service] of [[gone, goneService], [kept, keptService]]) {
      await db.insert(schema.infraTargets).values({ id: host, name: `purge-${host}`, kind: "linux", host: "192.0.2.3" } as never);
      await pool.query("INSERT INTO service_instances (id, target_id, template_key, name) VALUES ($1, $2, 't', 's')", [service, host]);
      await db.insert(schema.infraMetricSamples).values({ targetId: host!, entityKind: "target", entityId: "" });
      await db.insert(schema.infraMetricRollups).values({ targetId: host!, entityKind: "target", entityId: "", bucket: "5m", ts: new Date() });
      await db.insert(schema.serviceMetricSamples).values({ instanceId: service!, values: { a: 1 } });
      await db.insert(schema.serviceMetricRollups).values({ instanceId: service!, bucket: "5m", ts: new Date(), metric: "a" });
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  const owners = async () => {
    const out: Record<string, string[]> = {};
    for (const t of TABLES) {
      const column = t.startsWith("infra") ? "target_id" : "instance_id";
      out[t] = (await pool.query(`SELECT DISTINCT ${column} AS id FROM ${t} ORDER BY 1`)).rows.map((r) => r.id);
    }
    return out;
  };

  it("goes after the host, by the purge job, and leaves other hosts' history", async () => {
    await new InfraService(db as never).delete(gone);
    // The delete itself does not touch history.
    expect((await owners()).infra_metric_samples).toEqual([gone, kept]);
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector.purgeOrphans();
    expect(await owners()).toEqual({
      infra_metric_samples: [kept],
      infra_metric_rollups: [kept],
      service_metric_samples: [keptService],
      service_metric_rollups: [keptService],
    });
  });

  it("records nothing for a poll that finishes after its host was deleted", async () => {
    const collector = new InfraCollector(db as never, null as never, null as never, null as never, null as never, null as never, null as never);
    await collector["writeResults"]({ id: gone } as never, { ok: true, target: { cpuPct: 1, memPct: 1, diskPctMax: 1, metrics: {} }, entities: [] } as never);
    expect((await owners()).infra_metric_samples).toEqual([kept]);
  });
});
