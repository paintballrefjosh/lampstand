import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { createProPresenterSchema } from "@lampstand/shared";
import * as schema from "../src/db/schema";
import { decryptSecret, encryptSecret } from "../src/settings/crypto";
import { ADOPTED_PROPRESENTER_ID, PropresenterService } from "../src/propresenter/propresenter.service";
import { PropresenterNavAlerts } from "../src/propresenter/propresenter.nav-alerts";
import { lanAddress } from "./lan-address";

/**
 * Several ProPresenter computers against a real database, with stand-ins for the computers (docs/propresenter.md). Nothing reaches
 * a real ProPresenter. Run on CockroachDB and YugabyteDB; it empties the ProPresenter and signage screen tables.
 */
const url = process.env.TEST_DATABASE_URL;
process.env.AUTH_SECRET ??= "test-secret-for-propresenter";

describe.skipIf(!url)("several ProPresenters against a real database", () => {
  let pool: Pool;
  let pp: PropresenterService;
  const servers: Server[] = [];
  const seen: Array<{ who: string; url: string; auth: string | undefined }> = [];
  const ports: number[] = [];
  let settings: Record<string, unknown> = {};

  const add = (name: string, port: number, more: object = {}) => pp.create(createProPresenterSchema.parse({ name, host: lanAddress(), port, ...more }));

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 4 });
    for (const who of ["one", "two"]) {
      const s = createServer((req, res) => {
        seen.push({ who, url: req.url ?? "", auth: req.headers.authorization });
        if (req.url === "/v1/timers/current") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify([{ id: { uuid: "t", name: `Timer ${who}` }, state: "running" }]));
        res.writeHead(204).end();
      });
      await new Promise<void>((resolve) => s.listen(0, lanAddress(), resolve));
      servers.push(s);
      ports.push((s.address() as { port: number }).port);
    }
    const store = { get: async (k: string) => settings[k], set: async (k: string, v: unknown) => void (settings[k] = v) };
    pp = new PropresenterService(drizzle(pool, { schema }) as never, store as never, { register: () => undefined } as never);
  });
  afterAll(async () => {
    for (const s of servers) s.close();
    await pool?.end();
  });
  beforeEach(async () => {
    for (const t of ["signage_live_states", "signage_devices", "signage_screens", "propresenters"]) await pool.query(`DELETE FROM ${t}`);
    settings = {};
    seen.length = 0;
  });

  it("sends a command to the one that is named, and to none when it is not said", async () => {
    await expect(pp.require()).rejects.toThrow(/not configured/);
    const one = await add("Sanctuary", ports[0]!);
    await (await pp.require()).machine.next(); // the only one
    const two = await add("Youth", ports[1]!);
    seen.length = 0;
    await expect(pp.require()).rejects.toThrow(/Several ProPresenters.*Sanctuary, Youth/);
    expect(seen).toEqual([]);
    await (await pp.require(two.id)).machine.next();
    expect(seen.map((s) => `${s.who} ${s.url}`)).toEqual(["two /v1/trigger/next"]);
    await pp.remove(one.id);
    await expect(pp.require(one.id)).rejects.toThrow(/no longer set up/); // never falls back to the one that is left
  });

  it("brings over the one from the old settings, once, with its password and the screens that follow it", async () => {
    settings = { "propresenter.host": lanAddress(), "propresenter.port": ports[0], "propresenter.password": "sesame" };
    await pool.query("INSERT INTO signage_screens (name, live_input, live_timer_uuid) VALUES ('Lobby', 'InputHDMI2', 't'), ('Hall', NULL, NULL)");
    await pp.adoptSettings();
    await pp.adoptSettings();
    const list = await pp.list(true);
    expect(list).toEqual([expect.objectContaining({ id: ADOPTED_PROPRESENTER_ID, name: "ProPresenter", host: lanAddress(), port: ports[0], password: "[saved]" })]);
    const { rows } = await pool.query("SELECT name, live_propresenter_id AS pp FROM signage_screens ORDER BY name");
    expect(rows).toEqual([{ name: "Hall", pp: null }, { name: "Lobby", pp: ADOPTED_PROPRESENTER_ID }]);
    await (await pp.require()).machine.next();
    expect(seen[0]!.auth).toBe(`Basic ${Buffer.from(":sesame").toString("base64")}`);
  });

  it("keeps the old one when another is added before it was brought over, and does not bring back a removed one", async () => {
    settings = { "propresenter.host": lanAddress(), "propresenter.port": ports[0] };
    const two = await add("Youth", ports[1]!);
    expect((await pp.list(false)).map((m) => m.name)).toEqual(["ProPresenter", "Youth"]);
    await pp.remove(ADOPTED_PROPRESENTER_ID);
    await pp.remove(two.id);
    await pp.adoptSettings();
    expect(await pp.list(true)).toEqual([]);
    expect((await pp.health()).configured).toBe(false);
  });

  it("is not removed while a screen follows one of its timers", async () => {
    const one = await add("Sanctuary", ports[0]!);
    await pool.query("INSERT INTO signage_screens (name, live_input, live_timer_uuid, live_propresenter_id) VALUES ('Lobby', 'InputHDMI2', 't', $1)", [one.id]);
    await expect(pp.remove(one.id)).rejects.toThrow(/Lobby follows a timer/);
    await pool.query("UPDATE signage_screens SET live_timer_uuid = NULL");
    await expect(pp.remove(one.id)).resolves.toMatchObject({ id: one.id });
  });

  it("never shows the password, hides addresses from non-admins, and never sends a stored password to a new address", async () => {
    const one = await add("Sanctuary", ports[0]!, { password: "sesame" });
    expect(JSON.stringify(await pp.list(true))).not.toContain("sesame");
    expect(await pp.list(false)).toEqual([expect.objectContaining({ name: "Sanctuary", host: null, port: null, password: null })]);
    const stored = async () => (await pool.query("SELECT password_enc FROM propresenters")).rows[0].password_enc as string | null;
    expect(await stored()).toMatch(/^enc:v1:/);
    await expect(pp.update(one.id, { port: ports[1]! })).rejects.toThrow(/enter the password again/);
    await expect(pp.update(one.id, { port: ports[1]!, password: "[saved]" })).rejects.toThrow(/enter the password again/);
    expect(await pp.test({ id: one.id, host: lanAddress(), port: ports[1]!, password: "[saved]" })).toMatchObject({ ok: false, message: expect.stringMatching(/password again/) });
    expect(seen).toEqual([]);
    await pp.update(one.id, { name: "Main", password: "[saved]" });
    expect(decryptSecret((await stored())!)).toBe("sesame");
    await pp.update(one.id, { port: ports[1]!, password: "" });
    expect(await stored()).toBeNull();
  });

  it("refuses a second one of the same name, and addresses inside the stack", async () => {
    await add("Sanctuary", ports[0]!);
    await expect(add("sanctuary", ports[1]!)).rejects.toThrow(/already a ProPresenter called/);
    for (const host of ["127.0.0.1", "api", "http://10.0.0.8", "10.0.0.8/x", ""]) {
      expect(createProPresenterSchema.safeParse({ name: "x", host }).success, host).toBe(false);
      expect(await pp.test({ host, port: 1025, password: "" }), host).toMatchObject({ ok: false });
    }
  });

  it("says which one is away, and reads the timers of the others", async () => {
    await add("Sanctuary", ports[0]!);
    const alerts = new PropresenterNavAlerts({ register: () => undefined } as never, pp);
    expect(await alerts.collect()).toEqual([]);
    const two = await add("Youth", 9); // nothing listens there
    expect(await pp.health()).toMatchObject({ configured: true, reachable: false, error: expect.stringMatching(/^Youth: /) });
    expect(await alerts.collect()).toEqual([expect.objectContaining({ id: `unreachable:${two.id}`, text: expect.stringMatching(/"Youth" is not answering/) })]);
    expect(await pp.allTimers()).toEqual([expect.objectContaining({ name: "Sanctuary", reachable: true, timers: [expect.objectContaining({ name: "Timer one" })] }), expect.objectContaining({ name: "Youth", reachable: false, timers: [] })]);
    expect(await pp.timersOf(null)).toMatchObject({ configured: false }); // which one is not said: no guess
  });

  it("says so when a stored password cannot be read any more", async () => {
    const one = await add("Sanctuary", ports[0]!, { password: "sesame" });
    const other = encryptSecret("x").replace(/.{6}$/, "AAAAAA");
    await pool.query("UPDATE propresenters SET password_enc = $1", [other]);
    await expect((await pp.require(one.id)).machine.next()).rejects.toThrow(/cannot be read/);
    expect(seen).toEqual([]);
  });
});
