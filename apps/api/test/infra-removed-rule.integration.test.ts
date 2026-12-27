import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { createPool } from "@lampstand/shared/db";
import { InfraCollector } from "../src/infra/infra-collector";
import { InfraService } from "../src/infra/infra.service";
import * as schema from "../src/db/schema";

/** Removing a threshold rule ends the incident it opened (setup: db-stores.integration.test.ts). */
const url = process.env.TEST_DATABASE_URL;
const HOST = "00000000-0000-4000-8000-0000000000d1";
const rule = (id: string) => ({ id, entityKind: "target", metricPath: "cpuPct", op: ">", value: 50, forSec: 0, severity: "warning" });

describe.skipIf(!url)("the incident of a removed threshold rule", () => {
  const pool = url ? createPool({ name: "test", url, max: 3 }) : (null as never);
  let infra: InfraService;
  let collector: InfraCollector;
  const open = async () =>
    (await pool.query(`SELECT rule_id FROM monitor_incidents WHERE target_id = $1 AND resolved_at IS NULL ORDER BY rule_id`, [HOST])).rows.map((r) => r.rule_id);
  const state = async () => (await pool.query(`SELECT alert_state FROM infra_targets WHERE id = $1`, [HOST])).rows[0].alert_state ?? {};
  const poll = async (ok: boolean) => {
    const target = await infra["rowById"](HOST);
    const sample = { cpuPct: 90, memPct: 1, diskPctMax: 1, metrics: {} };
    await collector["writeResults"](target, { ok, target: sample, entities: [], error: ok ? undefined : "no answer" } as never);
  };

  beforeAll(() => {
    const db = drizzle(pool, { schema }) as never;
    infra = new InfraService(db);
    const quiet = { toRoom: () => undefined } as never;
    collector = new InfraCollector(db, infra, null as never, null as never, null as never, null as never, null as never);
    Object.assign(collector as object, { realtime: quiet, fanOut: async () => undefined });
  });
  beforeEach(async () => {
    await pool.query(`DELETE FROM infra_targets WHERE id = $1`, [HOST]);
    await pool.query(`INSERT INTO infra_targets (id, name, kind, host, thresholds) VALUES ($1, 'rules', 'linux', '192.0.2.9', $2)`, [HOST, JSON.stringify([rule("a"), rule("b")])]);
    await poll(true);
    expect(await open()).toEqual(["a", "b"]);
    await pool.query(`INSERT INTO monitor_incidents (target_id, rule_id) VALUES ($1, 'host:down'), ($1, 'svc:x:y')`, [HOST]);
  });
  afterAll(async () => {
    if (!url) return;
    await pool.query(`DELETE FROM infra_targets WHERE id = $1`, [HOST]);
    // History outlives its host on purpose; this test's would sit in the way of the tests that count it.
    await pool.query(`DELETE FROM infra_metric_samples WHERE target_id = $1`, [HOST]);
    await pool.end();
  });

  it("ends when the host is saved without the rule, and nothing else does", async () => {
    await infra.update(HOST, { thresholds: [rule("b")] } as never);
    expect(await open()).toEqual(["b", "host:down", "svc:x:y"]);
    await infra.update(HOST, { thresholds: [] });
    expect(await open()).toEqual(["host:down", "svc:x:y"]);
  });

  it("an edit that does not touch the rules ends nothing", async () => {
    await infra.update(HOST, { name: "renamed" });
    expect(await open()).toEqual(["a", "b", "host:down", "svc:x:y"]);
  });

  it("the next poll ends one an older release left open, also when the host does not answer", async () => {
    await pool.query(`UPDATE infra_targets SET thresholds = $2 WHERE id = $1`, [HOST, JSON.stringify([rule("b")])]);
    await poll(false);
    expect(await open()).toEqual(["b", "host:down", "svc:x:y"]);
    expect(Object.keys(await state())).not.toContain("a");
    expect((await state()).b.open).toBe(true);
  });
});
