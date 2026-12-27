import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConflictException } from "@nestjs/common";
import { drizzle } from "drizzle-orm/node-postgres";
import { createPool } from "@lampstand/shared/db";
import { GroupsService } from "../src/groups/groups.service";
import { UsersService } from "../src/users/users.service";
import * as schema from "../src/db/schema";

/**
 * Nobody can take away the last administrator, and group and access changes are all or nothing, against a real database
 * (setup: db-stores.integration.test.ts). Meant for a throwaway database: it takes every OTHER account out of the admin group.
 */
const url = process.env.TEST_DATABASE_URL;
const EMAILS = ["last-a@test.local", "last-b@test.local"];
const NOWHERE = "11111111-2222-4333-8444-555555555555";

describe.skipIf(!url)("the last administrator", () => {
  const pool = url ? createPool({ name: "test", url, max: 6 }) : (null as never);
  let users: UsersService;
  let groups: GroupsService;
  let admin = "";
  let plain = "";
  let a = "";
  let b = "";
  const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
  const groupId = async (name: string) =>
    (await q(`SELECT id FROM groups WHERE name = $1`, [name]))[0]?.id ?? (await q(`INSERT INTO groups (name) VALUES ($1) RETURNING id`, [name]))[0].id;
  const admins = async () => (await q(`SELECT user_id FROM group_memberships m JOIN users u ON u.id = m.user_id WHERE group_id = $1 AND is_active AND deleted_at IS NULL`, [admin])).map((r) => r.user_id).sort();

  beforeAll(async () => {
    const db = drizzle(pool, { schema }) as never;
    const auth = { invalidateUser: () => undefined, invalidateAllUsers: () => undefined } as never;
    users = new UsersService(db, auth, {} as never, {} as never, {} as never, {} as never, {} as never);
    groups = new GroupsService(db, auth);
    admin = await groupId("admin");
    plain = await groupId("last-admin-test");
  });
  beforeEach(async () => {
    await q(`DELETE FROM users WHERE email = ANY($1)`, [EMAILS]);
    await q(`DELETE FROM group_memberships WHERE group_id = $1`, [admin]);
    [a, b] = (await Promise.all(EMAILS.map((e) => q(`INSERT INTO users (email) VALUES ($1) RETURNING id`, [e])))).map((r) => r[0].id) as [string, string];
    await q(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2)`, [admin, a]);
  });
  afterAll(async () => {
    if (!url) return;
    await q(`DELETE FROM users WHERE email = ANY($1)`, [EMAILS]);
    await q(`DELETE FROM groups WHERE id = $1`, [plain]);
    await pool.end();
  });

  it("cannot be disabled, rejected, deleted or taken out of the group", async () => {
    for (const attempt of [() => users.update(a, { isActive: false }), () => users.reject(a), () => users.delete(a), () => users.setGroups(a, [plain]), () => users.setGroups(a, []), () => groups.removeMember(admin, a)]) {
      await expect(attempt()).rejects.toBeInstanceOf(ConflictException);
      expect(await admins()).toEqual([a]);
    }
  });
  it("is not saved by an admin who is disabled, deleted or awaiting approval", async () => {
    await q(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2)`, [admin, b]);
    for (const state of ["is_active = false", "deleted_at = now()", "approval_status = 'pending'"]) {
      await q(`UPDATE users SET ${state} WHERE id = $1`, [b]);
      await expect(users.delete(a), state).rejects.toBeInstanceOf(ConflictException);
      await q(`UPDATE users SET is_active = true, deleted_at = NULL, approval_status = 'approved' WHERE id = $1`, [b]);
    }
    await users.delete(a);
    expect(await admins()).toEqual([b]);
  });
  it("other changes go through: a rename, keeping the group, someone who is no admin", async () => {
    await users.update(a, { displayName: "A" });
    await users.setGroups(a, [admin, plain, plain]);
    expect((await users.getAssignments(a)).groupIds.sort()).toEqual([admin, plain].sort());
    await users.update(b, { isActive: false });
    await users.delete(b);
  });
  it("two admins removing each other at once leave one", async () => {
    for (let i = 0; i < 5; i++) {
      await q(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`, [admin, a, b]);
      const done = await Promise.allSettled([groups.removeMember(admin, a), users.setGroups(b, [])]);
      expect(done.filter((d) => d.status === "fulfilled")).toHaveLength(1);
      expect((done.find((d) => d.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);
      expect(await admins()).toHaveLength(1);
    }
  });
  it("a group change that fails halfway changes nothing", async () => {
    await users.setGroups(b, [plain]);
    await expect(users.setGroups(b, [admin, NOWHERE])).rejects.toThrow();
    expect((await users.getAssignments(b)).groupIds).toEqual([plain]);
    await groups.setModuleAccess(plain, { wiki: "user", notes: "user" });
    await groups.setModuleAccess(plain, { wiki: "moderator" });
    expect(await groups.getModuleAccess(plain)).toEqual({ wiki: "moderator" });
  });
});
