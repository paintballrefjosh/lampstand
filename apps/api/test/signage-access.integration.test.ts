import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/db/schema";
import { AuthService } from "../src/auth/auth.service";
import type { AuthenticatedUser } from "../src/auth/current-user.decorator";
import { SignageService } from "../src/signage/signage.service";
import { SignageFolderService } from "../src/signage/folders.service";
import { SignageAccess } from "../src/signage/access.service";
import { SignageMediaService } from "../src/signage/media.service";
import { SignageController } from "../src/signage/signage.controller";
import { SignageLiveController } from "../src/signage/live.controller";

/**
 * Editing for chosen areas, through the real controllers and a real database (docs/signage.md "Editing only some screens").
 * Run on CockroachDB and YugabyteDB; it empties the signage tables and removes the people and groups it makes.
 */
const url = process.env.TEST_DATABASE_URL;
const TABLES = ["signage_access", "signage_schedule_items", "signage_schedules", "signage_screen_groups", "signage_screens", "signage_groups", "signage_playlist_items", "signage_playlists", "signage_playlist_folders", "signage_media", "signage_folders"];

describe.skipIf(!url)("signage areas against a real database", () => {
  let pool: Pool;
  let auth: AuthService;
  let content: SignageService;
  let access: SignageAccess;
  let api: SignageController;
  let live: SignageLiveController;
  let switched: string[] = [];
  const tag = randomUUID().slice(0, 8);
  const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows as Array<Record<string, string>>;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    return (await q(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(row)))[0]!.id!;
  };

  let youthUser = "";
  let youthGroup = "";
  let staffUser = "";
  let ids: Record<"lobby" | "youth" | "kids" | "mine" | "sub" | "theirs" | "myMedia" | "theirMedia" | "myFile" | "theirFile" | "shared" | "own", string>;
  const user = async (id = youthUser): Promise<AuthenticatedUser> => (await auth.loadUserById(id))!;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 6 });
    const db = drizzle(pool, { schema });
    auth = new AuthService(db as never, { publish: () => undefined, on: () => undefined } as never);
    content = new SignageService(db as never, { check: async () => undefined } as never, { zone: async () => "UTC" } as never);
    const folders = new SignageFolderService(db as never, content);
    const media = new SignageMediaService(db as never, { register: () => undefined } as never, content);
    access = new SignageAccess(db as never, auth, content, folders);
    api = new SignageController(content, {} as never, media, folders, {} as never, access);
    live = new SignageLiveController({ switchScreen: async (id: string) => switched.push(id), switchAll: async () => switched.push("many") } as never, access);
    const person = (name: string) => insert("users", { email: `${name}-${tag}@areas.test`, name });
    youthUser = await person("youth");
    staffUser = await person("staff");
    for (const [name, tier, member] of [[`youth-${tag}`, "user", youthUser], [`staff-${tag}`, "moderator", staffUser]] as const) {
      const g = await insert("groups", { name });
      if (tier === "user") youthGroup = g;
      await q(`INSERT INTO group_memberships (group_id, user_id) VALUES ($1, $2)`, [g, member]);
      await q(`INSERT INTO group_module_access (group_id, module_key, tier) VALUES ($1, 'signage', $2)`, [g, tier]);
    }
  }, 60_000);
  afterAll(async () => {
    for (const t of TABLES) await q(`DELETE FROM ${t}`);
    await q(`DELETE FROM groups WHERE name LIKE $1`, [`%-${tag}`]);
    await q(`DELETE FROM users WHERE email LIKE $1`, [`%-${tag}@areas.test`]);
    await pool.end();
  });
  beforeEach(async () => {
    for (const t of TABLES) await q(`DELETE FROM ${t}`);
    switched = [];
    const kids = await insert("signage_groups", { name: "Kids" });
    const lobby = await insert("signage_screens", { name: "Lobby" });
    const youth = await insert("signage_screens", { name: "Youth" });
    await q(`INSERT INTO signage_screen_groups (screen_id, group_id) VALUES ($1, $2)`, [youth, kids]);
    const mine = await insert("signage_playlist_folders", { name: "Youth" });
    const sub = await insert("signage_playlist_folders", { name: "Camp", parent_id: mine });
    const theirs = await insert("signage_playlist_folders", { name: "Main" });
    const myMedia = await insert("signage_folders", { name: "Youth" });
    const theirMedia = await insert("signage_folders", { name: "Main" });
    const file = (name: string, folder: string) => insert("signage_media", { name, original_name: name, status: "ready", kind: "image", folder_id: folder });
    ids = {
      kids, lobby, youth, mine, sub, theirs, myMedia, theirMedia,
      myFile: await file("a", myMedia),
      theirFile: await file("b", theirMedia),
      shared: await insert("signage_playlists", { name: "Shared", folder_id: theirs }),
      own: await insert("signage_playlists", { name: "Own", folder_id: sub }),
    };
    await access.set(youthGroup, [{ type: "screen_group", id: kids }, { type: "playlist_folder", id: mine }, { type: "media_folder", id: myMedia }]);
  });

  const entry = (items: Array<{ targetType: string; targetId: string | null; playlistId: string }>, name = "Camp night") => ({
    name, kind: "once", items, startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 7_200_000).toISOString(),
  });
  const refused = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ status: 403 });

  it("a viewer gains the area permission with the first area and loses it with the last, without waiting for a cache", async () => {
    expect((await user()).permissions).toContain("signage:write:area");
    expect((await user()).permissions).not.toContain("signage:write:any");
    await access.set(youthGroup, []);
    expect((await user()).permissions).not.toContain("signage:write:area");
    expect(await access.scope(await user())).toMatchObject({ all: false, screens: [] });
    expect(await access.scope(await user(staffUser))).toMatchObject({ all: true });
  });

  it("schedule entries: own screens with any playlist; never another screen, all screens, or an entry that shares one", async () => {
    const me = await user();
    const made = await api.createSchedule(entry([{ targetType: "screen", targetId: ids.youth, playlistId: ids.shared }]), me);
    await refused(api.createSchedule(entry([{ targetType: "all", targetId: null, playlistId: ids.shared }]), me));
    await refused(api.createSchedule(entry([{ targetType: "group", targetId: ids.kids, playlistId: ids.own }, { targetType: "screen", targetId: ids.lobby, playlistId: ids.own }]), me));
    await refused(api.updateSchedule(made.id, { targetId: ids.lobby }, me));
    await refused(api.updateSchedule(made.id, { targetType: "all" }, me));
    await refused(api.updateSchedule(made.id, { items: [{ targetType: "screen", targetId: ids.lobby, playlistId: ids.own }] }, me));
    expect((await api.updateSchedule(made.id, { name: "Camp" }, me)).name).toBe("Camp");

    const both = [ids.youth, ids.lobby].map((targetId) => ({ targetType: "screen", targetId, playlistId: ids.own }));
    const mixed = await api.createSchedule({ ...entry(both, "Both"), priority: 5 }, await user(staffUser));
    await refused(api.updateSchedule(mixed.id, { enabled: false }, me));
    await refused(api.updateSchedule(mixed.id, { items: [{ targetType: "screen", targetId: ids.youth, playlistId: ids.own }] }, me));
    await refused(api.endSchedule(mixed.id, me));
    await refused(api.deleteSchedule(mixed.id, me));
    await api.deleteSchedule(made.id, me);
    expect((await content.listSchedules()).map((s) => s.name)).toEqual(["Both"]);
  });

  it("playlists: only in own folders, not moved out of them or in from others", async () => {
    const me = await user();
    await refused(api.createPlaylist({ name: "Top" }, me));
    await refused(api.createPlaylist({ name: "Elsewhere", folderId: ids.theirs }, me));
    const p = await api.createPlaylist({ name: "New", folderId: ids.mine, items: [{ mediaId: ids.theirFile }] }, me);
    expect(p.folderId).toBe(ids.mine);
    await refused(api.updatePlaylist(ids.shared, { name: "x" }, me));
    await refused(api.updatePlaylist(ids.shared, { folderId: ids.mine }, me));
    await refused(api.updatePlaylist(p.id, { folderId: null }, me));
    await refused(api.deletePlaylist(ids.shared, me));
    expect((await api.updatePlaylist(p.id, { folderId: ids.sub }, me)).folderId).toBe(ids.sub);
    await q(`UPDATE signage_screens SET fallback_playlist_id = $1 WHERE id = $2`, [p.id, ids.lobby]);
    await refused(api.deletePlaylist(p.id, me));
    await q(`UPDATE signage_screens SET fallback_playlist_id = NULL`);
    await api.deletePlaylist(p.id, me);
  });

  it("media and folders: own folders only, and the given folder itself stays put", async () => {
    const me = await user();
    await refused(api.renameMedia(ids.theirFile, { name: "x" }, me));
    await refused(api.deleteMedia(ids.theirFile, me));
    await refused(api.moveMedia({ mediaIds: [ids.myFile, ids.theirFile], folderId: ids.myMedia }, me));
    await refused(api.moveMedia({ mediaIds: [ids.myFile], folderId: null }, me));
    await refused(api.upload(me, {} as never));
    await refused(api.upload(me, {} as never, ids.theirMedia));
    expect((await api.renameMedia(ids.myFile, { name: "Poster" }, me)).name).toBe("Poster");
    const sub = await api.createFolder({ name: "Camp", parentId: ids.myMedia }, me);
    expect(await api.moveMedia({ mediaIds: [ids.myFile], folderId: sub.id }, me)).toEqual({ moved: 1 });
    await refused(api.createFolder({ name: "Top" }, me));
    await refused(api.updateFolder(ids.myMedia, { name: "x" }, me));
    await refused(api.updateFolder(sub.id, { parentId: ids.theirMedia }, me));
    await refused(api.deleteFolder(ids.myMedia, me));
    await refused(api.updatePlaylistFolder(ids.mine, { parentId: ids.theirs }, me));
    await refused(api.createPlaylistFolder({ name: "Top" }, me));
    expect((await api.updatePlaylistFolder(ids.sub, { name: "Summer camp" }, me)).name).toBe("Summer camp");
  });

  it("live switching: own screens and groups, never every screen", async () => {
    const me = await user();
    await live.switchScreen(ids.youth, { target: "live" }, me);
    await live.switchAll({ target: "live", groupId: ids.kids }, me);
    await refused(live.switchScreen(ids.lobby, { target: "live" }, me));
    await refused(live.switchAll({ target: "live" }, me));
    expect(switched).toEqual([ids.youth, "many"]);
  });

  it("an area goes with the screen, group or folder it names, and one that does not exist is refused", async () => {
    await expect(access.set(youthGroup, [{ type: "screen", id: randomUUID() }])).rejects.toMatchObject({ status: 400 });
    await expect(access.set(randomUUID(), [])).rejects.toMatchObject({ status: 404 });
    const staff = await user(staffUser);
    await expect(api.deletePlaylistFolder(ids.mine, staff)).rejects.toMatchObject({ status: 409 });
    await content.deleteGroup(ids.kids);
    await api.updatePlaylist(ids.own, { folderId: null }, staff);
    await api.deletePlaylistFolder(ids.sub, staff);
    await api.deletePlaylistFolder(ids.mine, staff);
    const mine = (await access.list()).find((g) => g.id === youthGroup)!;
    expect(mine).toMatchObject({ tier: "user", memberCount: 1, areas: [{ type: "media_folder", id: ids.myMedia }] });
  });
});
