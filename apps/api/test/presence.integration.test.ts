import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { PresenceService, ONLINE_WINDOW_MS } from "../src/auth/presence.service";
import { SessionsService } from "../src/auth/sessions.service";
import * as schema from "../src/db/schema";

/**
 * Last login, last active and the online count against a real database (setup as in sessions.integration.test.ts).
 * Works on its own test users only; the count is checked as a difference, so other accounts do not matter.
 */
const url = process.env.TEST_DATABASE_URL;
const SID = "5b2f8a40-3c1d-4e6a-9f07-1a2b3c4d5e6f";
const EMAILS = ["presence-a@test.local", "presence-b@test.local", "presence-c@test.local"];

describe.skipIf(!url)("presence against a real database", () => {
  let pool: Pool;
  let presence: PresenceService;
  let sessions: SessionsService;
  let a = "";
  let b = "";
  let c = "";
  const q = (text: string, params: unknown[] = []) => pool.query(text, params);
  const settle = () => new Promise((r) => setTimeout(r, 200));
  const row = async (id: string) => (await q(`SELECT last_login_at, last_active_at FROM users WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 5 });
    const db = drizzle(pool, { schema });
    await q(`DELETE FROM users WHERE email = ANY($1)`, [EMAILS]);
    [a, b, c] = await Promise.all(EMAILS.map(async (e) => (await q(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [e])).rows[0].id as string));
    presence = new PresenceService(db as never);
    sessions = new SessionsService(db as never, { invalidateUser: () => undefined } as never, { register: () => undefined } as never);
  });
  afterAll(async () => {
    await q(`DELETE FROM users WHERE email = ANY($1)`, [EMAILS]).catch(() => undefined);
    await pool?.end();
  });

  it("stamps last login when a new session is first seen, and not again on later use", async () => {
    expect((await row(a)).last_login_at).toBeNull();
    const t0 = Date.now();
    sessions.touch(a, SID, "203.0.113.7", "test", t0);
    await settle();
    const first = await row(a);
    expect(first.last_login_at).not.toBeNull();
    expect(first.last_active_at).not.toBeNull();
    // A later touch (past the 5 minute throttle) updates the session, not the login time.
    sessions.touch(a, SID, "203.0.113.7", "test", t0 + 6 * 60_000);
    await settle();
    expect((await row(a)).last_login_at).toEqual(first.last_login_at);
  });

  it("counts people active within 15 minutes, not older ones, deleted ones or disabled ones", async () => {
    const before = await presence.onlineCount();
    await presence.markActive(b);
    await presence.markActive(c);
    expect(await presence.onlineCount()).toBe(before + 2);
    // Just outside the window: no longer online.
    await q(`UPDATE users SET last_active_at = now() - interval '16 minutes' WHERE id = $1`, [b]);
    expect(await presence.onlineCount()).toBe(before + 1);
    await q(`UPDATE users SET is_active = false WHERE id = $1`, [c]);
    expect(await presence.onlineCount()).toBe(before);
    await q(`UPDATE users SET is_active = true, deleted_at = now() WHERE id = $1`, [c]);
    expect(await presence.onlineCount()).toBe(before);
    expect(ONLINE_WINDOW_MS).toBe(15 * 60_000);
  });

  it("writes last_active_at at most once a minute per person", async () => {
    const now = Date.now();
    await presence.markActive(a, now);
    const first = (await row(a)).last_active_at as Date;
    await q(`UPDATE users SET last_active_at = now() - interval '1 hour' WHERE id = $1`, [a]);
    await presence.markActive(a, now + 30_000);
    expect((await row(a)).last_active_at.getTime()).toBeLessThan(first.getTime());
    await presence.markActive(a, now + 61_000);
    expect((await row(a)).last_active_at.getTime()).toBeGreaterThan(first.getTime() - 1);
  });
});
