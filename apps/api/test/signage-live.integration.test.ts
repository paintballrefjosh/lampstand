import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { SignageLiveTimers } from "@lampstand/shared";
import * as schema from "../src/db/schema";
import { SignageService } from "../src/signage/signage.service";
import { LIVE_MAX_ATTEMPTS, SignageLive } from "../src/signage/live.service";

/**
 * Live feed switching against a real database (docs/signage.md "Live feed switching"): the watcher with a fake ProPresenter, and
 * the claimed worker with stand-in TVs. Nothing reaches a TV or ProPresenter. Run on CockroachDB and YugabyteDB; it empties
 * the signage screen tables.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("signage live feed against a real database", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let content: SignageService;
  let live: SignageLive;

  let timers: SignageLiveTimers;
  let timersOf: (id: string | null) => Promise<SignageLiveTimers>;
  let power = "on";
  let fail = false;
  let sent: string[] = [];
  let notices: Array<{ kind: string; title: string }> = [];
  let onSend: (() => Promise<void>) | null = null;

  const timer = (state: string): SignageLiveTimers => ({ configured: true, reachable: true, error: null, timers: [{ uuid: "t1", name: "Lobby TV Live Feed", state }] });
  const at = (s: number) => new Date(Date.now() + s * 1000);

  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 6 });
    db = drizzle(pool, { schema });
    content = new SignageService(db as never, { check: async () => undefined } as never, { zone: async () => "UTC" } as never);
    content.recipientIds = async () => ["00000000-0000-0000-0000-000000000001"];
    const devices = {
      screenTv: async (_id: string, action: string, input?: string) => {
        if (action === "state") return { ok: true, message: "", via: "pi", output: { power } };
        sent.push(input!);
        if (onSend) await onSend();
        return fail ? { ok: false, message: "the Pi did not answer", via: "pi" } : { ok: true, message: `TV input set to ${input}.`, via: "pi" };
      },
    };
    const notifications = { createMany: async (n: Array<{ kind: string; title: string }>) => void notices.push(...n) };
    live = new SignageLive(db as never, { register: () => undefined } as never, { get: async () => undefined } as never, notifications as never, content, devices as never, { timersOf: (id: string | null) => timersOf(id), nameOf: async (id: string | null) => (id ? `PP ${id.slice(0, 1)}` : null) } as never);
  });
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    for (const table of ["signage_live_states", "signage_devices", "signage_screen_groups", "signage_screens", "propresenters"]) await pool.query(`DELETE FROM ${table}`);
    timers = timer("stopped");
    timersOf = async () => timers;
    power = "on";
    fail = false;
    sent = [];
    notices = [];
    onSend = null;
  });

  const base = { name: "Lobby", locationId: null, orientation: "landscape", resolution: "1080p" as const, tvControl: "cec" as const, rokuIp: null, hdmiInput: "InputHDMI1" as const, liveInput: "InputHDMI2" as const, liveTimerUuid: "t1", liveTimerName: "Lobby TV Live Feed", fallbackPlaylistId: null, groupIds: [], notes: "", enabled: true };

  async function cycle(now = new Date()) {
    for (const id of await live.watch(now)) await live.apply(id, () => now);
  }

  it("switches when the timer starts and back when it stops, once each", async () => {
    const s = await content.createScreen(base);
    await cycle();
    expect(sent).toEqual([]);
    timers = timer("running");
    await cycle();
    await cycle();
    expect(sent).toEqual(["InputHDMI2"]);
    timers = timer("stopped");
    await cycle();
    await cycle();
    expect(sent).toEqual(["InputHDMI2", "InputHDMI1"]);
    expect((await live.status(s.id)).last).toMatchObject({ target: "slides", ok: true });
  });

  it("changes nothing while ProPresenter is away, and returns at the time limit", async () => {
    const s = await content.createScreen(base);
    timers = timer("running");
    await cycle();
    timers = { configured: true, reachable: false, error: "timed out", timers: [] };
    await cycle(at(60));
    expect(sent).toEqual(["InputHDMI2"]);
    expect((await live.status(s.id)).problems.join()).toMatch(/cannot be reached/);
    await cycle(at(91 * 60));
    expect(sent).toEqual(["InputHDMI2", "InputHDMI1"]);
  });

  it("leaves a TV in standby alone", async () => {
    const s = await content.createScreen(base);
    power = "standby";
    timers = timer("running");
    await cycle();
    expect(sent).toEqual([]);
    expect((await live.status(s.id)).last).toMatchObject({ ok: true, message: expect.stringMatching(/off/) });
  });

  it("tries a failing switch three times, then says so once", async () => {
    await content.createScreen(base);
    fail = true;
    timers = timer("running");
    for (let i = 0; i < LIVE_MAX_ATTEMPTS + 3; i++) await cycle(at(i * 10));
    expect(sent).toHaveLength(LIVE_MAX_ATTEMPTS);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: "signage.live_failed", title: "Lobby did not switch to the live feed" });
  });

  it("sends a decision made during a switch after it, from one worker", async () => {
    const s = await content.createScreen(base);
    let second: unknown = "unset";
    onSend = async () => {
      onSend = null;
      timers = timer("stopped");
      await live.watch(); // the stop is decided here, while the start is still being sent
      second = await live.apply(s.id); // claimed: a second worker gets nothing
    };
    timers = timer("running");
    await cycle();
    expect(second).toBeNull();
    expect(sent).toEqual(["InputHDMI2", "InputHDMI1"]);
    expect((await live.status(s.id)).pending).toBe(false);
  });

  it("does what the buttons say, and the unchanged timer does not undo it", async () => {
    const s = await content.createScreen(base);
    await cycle();
    expect(await live.switchScreen(s.id, "live")).toMatchObject({ ok: true });
    await cycle();
    expect(sent).toEqual(["InputHDMI2"]);
    expect((await live.switchAll("slides", null)).results).toEqual([expect.objectContaining({ ok: true })]);
    expect(sent).toEqual(["InputHDMI2", "InputHDMI1"]);
  });

  it("refuses a live input that cannot work, and starts afresh when the timer is changed", async () => {
    await expect(content.createScreen({ ...base, hdmiInput: null })).rejects.toThrow(/Pi is plugged into/);
    const s = await content.createScreen(base);
    await expect(content.updateScreen(s.id, { tvControl: "none" })).rejects.toThrow(/TV control/);
    timers = timer("running");
    await cycle();
    await content.updateScreen(s.id, { liveTimerUuid: null, liveTimerName: null });
    expect((await pool.query("SELECT 1 FROM signage_live_states")).rowCount).toBe(0);
    await cycle();
    expect(sent).toEqual(["InputHDMI2"]);
  });

  describe("with two ProPresenters", () => {
    const A = "a0000000-0000-4000-8000-000000000000";
    const B = "b0000000-0000-4000-8000-000000000000";
    beforeEach(async () => {
      await pool.query("INSERT INTO propresenters (id, name, host) VALUES ($1, 'Sanctuary', '10.0.0.8'), ($2, 'Youth', '10.0.0.9')", [A, B]);
    });

    it("follows the timer of the chosen one only, even when both have a timer with the same id", async () => {
      await content.createScreen({ ...base, liveProPresenterId: A });
      const now: Record<string, SignageLiveTimers> = { [A]: timer("stopped"), [B]: timer("running") };
      timersOf = async (id) => now[id!]!;
      await cycle();
      expect(sent).toEqual([]);
      now[A] = timer("running");
      await cycle();
      expect(sent).toEqual(["InputHDMI2"]);
    });

    it("does not let one that is off delay the screens of the other", async () => {
      const lobby = await content.createScreen({ ...base, liveProPresenterId: A });
      await content.createScreen({ ...base, name: "Youth room", liveProPresenterId: B });
      const a = { current: timer("stopped") };
      let asked = 0;
      let release: (t: SignageLiveTimers) => void = () => undefined;
      timersOf = (id) => {
        if (id === A) return Promise.resolve(a.current);
        asked++;
        return new Promise((resolve) => (release = resolve));
      };
      await cycle(); // B is given a little time the first time only
      a.current = timer("running");
      const start = Date.now();
      await cycle();
      expect(Date.now() - start).toBeLessThan(1_200);
      expect(sent).toEqual(["InputHDMI2"]);
      expect((await live.status(lobby.id)).timer).toMatchObject({ machine: "PP a", running: true });
      expect(asked).toBe(1); // still the first question: no pile of them
      // A late answer counts at the next look.
      release(timer("running"));
      await cycle();
      expect(sent).toEqual(["InputHDMI2", "InputHDMI2"]);
    });

    it("throws away a late answer that is no longer news", async () => {
      await content.createScreen({ ...base, liveProPresenterId: A });
      let release: (t: SignageLiveTimers) => void = () => undefined;
      timersOf = () => new Promise((resolve) => (release = resolve));
      await cycle();
      release(timer("running"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      timersOf = async () => timer("stopped");
      const real = Date.now;
      Date.now = () => real() + 60_000; // another node watched for a minute
      try {
        await cycle();
      } finally {
        Date.now = real;
      }
      expect(sent).toEqual([]);
    });

    it("needs to be told which one, and starts afresh when that changes", async () => {
      await expect(content.createScreen(base)).rejects.toThrow(/which ProPresenter/);
      await expect(content.createScreen({ ...base, liveProPresenterId: "c0000000-0000-4000-8000-000000000000" })).rejects.toThrow(/no longer set up/);
      const s = await content.createScreen({ ...base, liveProPresenterId: A });
      timers = timer("running");
      await cycle();
      await content.updateScreen(s.id, { notes: "x" });
      expect((await pool.query("SELECT 1 FROM signage_live_states")).rowCount).toBe(1);
      expect((await content.updateScreen(s.id, { liveProPresenterId: B })).liveProPresenterId).toBe(B);
      expect((await pool.query("SELECT 1 FROM signage_live_states")).rowCount).toBe(0);
      expect((await content.updateScreen(s.id, { liveTimerUuid: null })).liveProPresenterId).toBeNull();
    });

    it("takes the only one there is when none is named", async () => {
      await pool.query("DELETE FROM propresenters WHERE id = $1", [B]);
      expect((await content.createScreen(base)).liveProPresenterId).toBe(A);
    });
  });
});
