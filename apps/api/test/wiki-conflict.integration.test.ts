import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { WikiService } from "../src/wiki/wiki.service";
import type { AuthenticatedUser } from "../src/auth/current-user.decorator";
import * as schema from "../src/db/schema";

/** Two people editing one page: the second save is refused, not written over the first. Against a migrated scratch database. */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("saving a wiki page somebody else changed", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let wiki: WikiService;
  let user: AuthenticatedUser;
  const email = "wiki-conflict@test.local";
  const clean = async () => {
    await pool.query("DELETE FROM wiki_pages WHERE owner_user_id IN (SELECT id FROM users WHERE email = $1)", [email]);
    await pool.query("DELETE FROM users WHERE email = $1", [email]);
  };
  const read = async (id: string) => (await db.select().from(schema.wikiPages).where(eq(schema.wikiPages.id, id)))[0]!;
  // updated_at comes from the database's own clock here, with microseconds.
  const page = async () => (await db.insert(schema.wikiPages).values({ title: "T", body: "old", ownerUserId: user.id }).returning())[0]!;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 5 });
    db = drizzle(pool, { schema });
    await clean();
    const [u] = await db.insert(schema.users).values({ email, name: "w" }).returning();
    user = { id: u!.id, email, name: "w", permissions: ["wiki:read:own", "wiki:write:own"], groupIds: [] } as unknown as AuthenticatedUser;
    const none = { changed: () => undefined, record: async () => undefined, notify: async () => undefined, assertExists: async () => undefined };
    wiki = new WikiService(db as never, none as never, none as never, none as never, none as never, none as never, { get: async () => null } as never);
  });
  afterAll(async () => {
    await clean();
    await pool?.end();
  });

  it("accepts a save of the version that was read, and refuses the next one made from it", async () => {
    const p = await page();
    const opts = { expectedUpdatedAt: new Date(p.updatedAt.toISOString()) };
    const saved = await wiki.update(user, p.id, { body: "first" }, opts);
    expect(saved.body).toBe("first");
    const err = await wiki.update(user, p.id, { body: "second" }, opts).catch((e: { getStatus(): number; getResponse(): unknown }) => e);
    expect((err as { getStatus(): number }).getStatus()).toBe(409);
    expect((err as { getResponse(): unknown }).getResponse()).toMatchObject({ code: "wiki_page_changed", updatedAt: saved.updatedAt.toISOString() });
    expect((await read(p.id)).body).toBe("first");
    // "Replace it with mine": the version the refusal named is accepted.
    await wiki.update(user, p.id, { body: "second" }, { expectedUpdatedAt: saved.updatedAt });
    expect((await read(p.id)).body).toBe("second");
  });

  it("lets only one of two simultaneous saves through", async () => {
    for (let i = 0; i < 5; i++) {
      const p = await page();
      const opts = { expectedUpdatedAt: p.updatedAt };
      const r = await Promise.allSettled([wiki.update(user, p.id, { body: "a" }, opts), wiki.update(user, p.id, { body: "b" }, opts)]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    }
  });

  it("still saves without a version, for scripts that never sent one", async () => {
    const p = await page();
    expect((await wiki.update(user, p.id, { title: "New" })).title).toBe("New");
  });
});
