import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Reflector } from "@nestjs/core";
import { drizzle } from "drizzle-orm/node-postgres";
import { firstValueFrom, from, throwError, type Observable } from "rxjs";
import { createPool } from "@lampstand/shared/db";
import { AuditInterceptor } from "../src/audit/audit.interceptor";
import { AuditService } from "../src/audit/audit.service";
import { AUDITED_STATE } from "../src/audit/audit-state";
import { Audited, recordAuditEntry, startDynamicAudit, type AuditMeta } from "../src/audit/audit.decorator";
import { AuthController } from "../src/auth/auth.controller";
import { TicketsService } from "../src/tickets/tickets.service";
import * as schema from "../src/db/schema";

/** The audit log says what a change replaced and who failed to sign in; tickets come in pages (setup: db-stores.integration.test.ts). */
const url = process.env.TEST_DATABASE_URL;
process.env.AUTH_SECRET ??= "test-secret";
const internalToken = () => createHash("sha256").update(`internal-api:${process.env.AUTH_SECRET}`).digest("hex");
const EMAIL = "audit-changes@test.local";

describe.skipIf(!url)("audit rows and ticket pages, against a real database", () => {
  const pool = url ? createPool({ name: "test", url, max: 6 }) : (null as never);
  const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
  const values = new Map<string, unknown>();
  let audit: AuditService;
  let interceptor: AuditInterceptor;
  let userId = "";

  /** Run a handler as the interceptor would for a real route, and return the rows it wrote. */
  async function run(meta: AuditMeta, params: Record<string, string>, handler: (req: object) => Promise<unknown>, body?: unknown) {
    const target = {};
    Audited(meta)(target, "h", { value: handler } as never);
    const req = { method: "PATCH", url: "/x", params, body, headers: { "user-agent": "test" }, ip: "192.0.2.1" };
    const written: Record<string, unknown>[] = [];
    const spy = vi.spyOn(audit, "write").mockImplementation(async (e) => void written.push(e as never));
    try {
      const ctx = { getHandler: () => handler, getClass: () => class {}, switchToHttp: () => ({ getRequest: () => req }) };
      const out = (await interceptor.intercept(ctx as never, { handle: () => from(handler(req)) as Observable<unknown> })) as Observable<unknown>;
      await firstValueFrom(out).catch(() => undefined);
    } finally {
      spy.mockRestore();
    }
    return written as { action: string; resourceId: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null; actorUserId: string | null }[];
  }

  beforeAll(async () => {
    const db = drizzle(pool, { schema }) as never;
    audit = new AuditService(db, { get: async (k: string) => values.get(k) } as never, { register: () => undefined } as never, {} as never);
    interceptor = new AuditInterceptor(new Reflector(), audit);
    await q(`DELETE FROM users WHERE email = $1`, [EMAIL]);
    userId = (await q(`INSERT INTO users (email, name) VALUES ($1, 'Before') RETURNING id`, [EMAIL]))[0].id;
  });
  afterAll(async () => {
    if (!url) return;
    await q(`DELETE FROM tickets WHERE created_by_user_id = $1`, [userId]);
    await q(`DELETE FROM users WHERE email = $1`, [EMAIL]);
    await pool.end();
  });

  it("an edit stores the old values of what changed; a removal stores what was removed", async () => {
    const [m] = await q(`INSERT INTO monitors (name, kind, target) VALUES ('audit-mon', 'http', 'http://old.test') RETURNING id`);
    const edit = await run({ action: "monitor.update", resourceType: "monitor" }, { id: m.id }, () => q(`UPDATE monitors SET target = 'http://new.test' WHERE id = $1`, [m.id]));
    expect(edit).toHaveLength(1);
    expect(edit[0]!.before).toEqual({ target: "http://old.test" });
    expect(edit[0]!.after).toMatchObject({ name: "audit-mon", target: "http://new.test" });
    expect(edit[0]!.resourceId).toBe(m.id);
    const gone = await run({ action: "monitor.delete", resourceType: "monitor" }, { id: m.id }, async () => (await q(`DELETE FROM monitors WHERE id = $1`, [m.id]), { ok: true }));
    expect(gone[0]).toMatchObject({ before: { name: "audit-mon", target: "http://new.test" }, after: null });
  });

  it("a setting's row holds its value, and a secret's never does", async () => {
    values.set("site.name", "Old name");
    const [plain] = await run({ action: "setting.set", resourceType: "setting" }, { key: "site.name" }, async () => (values.set("site.name", "New name"), { ok: true, key: "site.name" }));
    expect(plain).toMatchObject({ before: { value: "Old name" }, after: { key: "site.name", value: "New name" } });
    values.set("smtp.password", "hunter1");
    const [secret] = await run({ action: "setting.set", resourceType: "setting" }, { key: "smtp.password" }, async () => (values.set("smtp.password", "hunter2"), { ok: true }));
    expect(secret!.before).toEqual({ value: "********" });
    expect(JSON.stringify(secret)).not.toContain("hunter");
  });

  it("a person's groups are part of what changed", async () => {
    const [g] = await q(`INSERT INTO groups (name) VALUES ('audit-group') RETURNING id`);
    try {
      const [r] = await run({ action: "user.setGroups", resourceType: "user" }, { id: userId }, () => q(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2)`, [g.id, userId]));
      expect(r!.before).toEqual({ groups: [] });
      expect(r!.after).toMatchObject({ email: EMAIL, groups: ["audit-group"] });
      const [out] = await run({ action: "group.removeMember", resourceType: "group" }, { id: g.id, userId }, () => q(`DELETE FROM group_memberships WHERE group_id = $1`, [g.id]));
      expect(out).toMatchObject({ before: { member: true }, after: { group: "audit-group", person: EMAIL, member: false } });
    } finally {
      await q(`DELETE FROM groups WHERE id = $1`, [g.id]);
    }
  });

  it("every reader runs against the real tables", async () => {
    const id = "11111111-2222-4333-8444-555555555555";
    const params = Object.fromEntries(["id", "locationId", "taskId", "assigneeId", "portRowId", "backendId", "certId", "recordId", "endpointId", "nodeId", "itemId", "cid", "groupId", "ticketId", "userId"].map((k) => [k, id]));
    const ctx = { params: { ...params, key: "none", mac: "none", vlanId: "4000" }, body: null, userId: id, setting: async () => null };
    const db = drizzle(pool, { schema }) as never;
    for (const [action, reader] of AUDITED_STATE) await reader.load(db, ctx).catch((e: Error) => expect.fail(`${action}: ${e.message}`));
  });

  it("an id that is no id, or a refused change, writes no wrong row", async () => {
    const [bad] = await run({ action: "monitor.update", resourceType: "monitor" }, { id: "not-a-uuid" }, async () => ({ id: "x", name: "answer" }));
    expect(bad).toMatchObject({ before: null, after: { name: "answer" } });
    expect(await run({ action: "monitor.update", resourceType: "monitor" }, { id: userId }, () => firstValueFrom(throwError(() => new Error("no"))))).toEqual([]);
  });

  it("what a handler recorded before it refused is kept", async () => {
    const rows = await run({ action: "auth.create", resourceType: "auth" }, {}, async (req) => {
      startDynamicAudit(req);
      recordAuditEntry(req, { action: "auth.signin_failed", resourceType: "user" });
      throw new Error("refused");
    });
    expect(rows.map((r) => r.action)).toEqual(["auth.signin_failed"]);
  });

  it("sign-ins: a wrong password names the account, an unknown one never repeats what was typed", async () => {
    await q(`INSERT INTO credentials (user_id, password_hash) VALUES ($1, 'x')`, [userId]);
    let right = false;
    let failures = 0;
    const ctrl = new AuthController(
      { verifyPasswordOrDecoy: async () => right } as never,
      { get: async () => null } as never,
      { failures: async () => ({ count: failures, retryAfterSec: 1 }), recordFailure: async () => undefined, clearFailures: async () => undefined } as never,
      drizzle(pool, { schema }) as never,
    );
    const signIn = (email: string) =>
      run({ action: "x", resourceType: "auth" }, {}, (req) => {
        Object.assign((req as { headers: object }).headers, { "x-internal-token": internalToken() });
        return ctrl.verifyCredentials(req as never, { email, password: "Sup3rSecret!" });
      });
    const [wrong] = await signIn(EMAIL);
    expect(wrong).toMatchObject({ action: "auth.signin_failed", resourceId: userId, actorUserId: null, after: { account: EMAIL, reason: "wrong password" } });
    const [unknown] = await signIn("MyPassword123");
    expect(unknown).toMatchObject({ action: "auth.signin_failed", resourceId: null });
    expect(JSON.stringify(unknown).toLowerCase()).not.toMatch(/mypassword|sup3r/);
    failures = 9;
    expect((await signIn(EMAIL))[0]!.after).toMatchObject({ lockedOut: true });
    failures = 0;
    right = true;
    expect((await signIn(EMAIL))[0]).toMatchObject({ action: "auth.signin", actorUserId: userId, resourceId: userId, after: { method: "password", twoFactor: false } });
  });

  it("tickets: pages do not overlap, miss none, and carry the total", async () => {
    for (let i = 0; i < 7; i++) await q(`INSERT INTO tickets (title, created_by_user_id, updated_at) VALUES ($1, $2, '2026-01-01')`, [`page ${i}`, userId]);
    const none = {} as never;
    const svc = new TicketsService(drizzle(pool, { schema }) as never, none, none, none, none);
    const user = { id: userId, permissions: [] } as never;
    const seen: string[] = [];
    for (const offset of [0, 3, 6, 9]) {
      const { rows, total } = await svc.page(user, { scope: "own", limit: 3, offset });
      expect(total).toBe(7);
      seen.push(...rows.map((r) => r.id));
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });
});
