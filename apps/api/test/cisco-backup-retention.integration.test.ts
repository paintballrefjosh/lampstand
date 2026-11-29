import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { CiscoPoller } from "../src/cisco/cisco.poller";
import * as schema from "../src/db/schema";

/**
 * Keeping the newest 30 configuration copies of a switch, against a real database (see db-stores.integration.test.ts for
 * the setup). The clean-up query was malformed, so from the 31st copy on every save failed, and with it every push.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Cisco backup retention against a real database", () => {
  let pool: Pool;
  let switchId = "";
  const q = (text: string, params: unknown[] = []) => pool.query(text, params);

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 5 });
    await q(`DELETE FROM cisco_switches WHERE hostname = 'retention-test-sw'`);
    switchId = (await q(`INSERT INTO cisco_switches (hostname, ip_address, username) VALUES ('retention-test-sw', '192.0.2.77', 'x') RETURNING id`)).rows[0].id;
  });
  afterAll(async () => {
    await q(`DELETE FROM cisco_config_backups WHERE switch_id = $1`, [switchId]);
    await q(`DELETE FROM cisco_switches WHERE id = $1`, [switchId]);
    await pool?.end();
  });

  it("keeps saving past the limit and holds on to the newest 30", async () => {
    const db = drizzle(pool, { schema });
    const poller = new CiscoPoller(db as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    for (let n = 1; n <= 33; n++) {
      await expect(poller.saveBackup(switchId, `hostname retention-test-sw\nsnmp-server location rack ${n}\n`, "pre-change")).resolves.toBe(true);
    }
    const { rows } = await q(`SELECT config_text FROM cisco_config_backups WHERE switch_id = $1`, [switchId]);
    expect(rows).toHaveLength(30);
    expect(rows.some((r) => r.config_text.endsWith("rack 33"))).toBe(true);
    expect(rows.some((r) => r.config_text.endsWith("rack 3"))).toBe(false);
  });
});
