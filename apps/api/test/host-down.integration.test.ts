import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { HOST_DOWN_RULE_ID } from "@lampstand/shared";
import { InfraCollector } from "../src/infra/infra-collector";
import { HOST_DOWN_AFTER_MS } from "../src/infra/host-reachability";
import * as schema from "../src/db/schema";

/** A host that stops answering opens one incident, tells people once, and resolves it. Against a migrated scratch database. */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("a host that does not answer", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let sent: { kind: string; title: string }[] = [];
  let maintenance = false;
  const id = "00000000-0000-4000-8000-0000000000d1";
  const cpu = { breachingSince: null, open: true, incidentId: null };
  /** The rule that state belongs to. Its metric is never reported, so a poll leaves it as it is. */
  const cpuRule = { id: "cpu", entityKind: "target", metricPath: "metrics.absent", op: ">", value: 90, forSec: 0, severity: "warning" };

  const collector = () =>
    new InfraCollector(
      db as never,
      { monitoringRecipientIds: async () => ["u"] } as never,
      { createMany: async (rows: { kind: string; title: string }[]) => void sent.push(...rows) } as never,
      { record: async () => undefined } as never,
      { get: async (k: string) => (k === "monitoring.maintenance_mode" ? maintenance : null) } as never,
      { toRoom: () => undefined } as never,
      null as never,
    );
  const row = async () => (await db.select().from(schema.infraTargets).where(eq(schema.infraTargets.id, id)))[0]!;
  const incidents = () => db.select().from(schema.monitorIncidents).where(eq(schema.monitorIncidents.targetId, id));
  const poll = async (ok: boolean) =>
    collector()["writeResults"](
      await row(),
      (ok ? { ok, target: { cpuPct: 1, memPct: 1, diskPctMax: 1, metrics: {} }, entities: [] } : { ok, error: "connect ETIMEDOUT", entities: [] }) as never,
    );
  /** Pretend the first failure was long enough ago. */
  const age = async () => {
    const t = await row();
    const state = t.alertState as Record<string, { breachingSince: string }>;
    state[HOST_DOWN_RULE_ID]!.breachingSince = new Date(Date.now() - HOST_DOWN_AFTER_MS - 1000).toISOString();
    await db.update(schema.infraTargets).set({ alertState: state }).where(eq(schema.infraTargets.id, id));
  };

  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 3 });
    db = drizzle(pool, { schema });
  });
  beforeEach(async () => {
    sent = [];
    maintenance = false;
    await pool.query("DELETE FROM infra_targets WHERE id = $1", [id]);
    await db.insert(schema.infraTargets).values({ id, name: "nas", kind: "linux", host: "192.0.2.9", lastPolledAt: new Date(), thresholds: [cpuRule], alertState: { cpu } } as never);
  });
  afterAll(async () => {
    await pool?.query("DELETE FROM infra_targets WHERE id = $1", [id]);
    await pool?.end();
  });

  it("opens once after the wait and resolves on the first good poll", async () => {
    await poll(false);
    expect((await row()).status).toBe("down");
    expect(await incidents()).toHaveLength(0);
    await age();
    await poll(false);
    await poll(false);
    expect(await incidents()).toMatchObject([{ ruleId: HOST_DOWN_RULE_ID, resolvedAt: null, reason: "not answering: connect ETIMEDOUT" }]);
    expect(sent.map((s) => s.title)).toEqual(["nas is not answering"]);
    await poll(true);
    expect((await incidents())[0]!.resolvedAt).not.toBeNull();
    expect(sent.map((s) => s.kind)).toEqual(["infra.alert.opened", "infra.alert.resolved"]);
    // The threshold rules' own state is untouched.
    expect((await row()).alertState).toEqual({ cpu });
  });

  it("keeps an incident that is already open instead of opening another", async () => {
    await poll(false);
    await age();
    await poll(false);
    await db.update(schema.infraTargets).set({ alertState: {} }).where(eq(schema.infraTargets.id, id));
    await poll(false);
    await age();
    await poll(false);
    expect(await incidents()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("records but does not announce in maintenance mode", async () => {
    maintenance = true;
    await poll(false);
    await age();
    await poll(false);
    expect(await incidents()).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });
});
