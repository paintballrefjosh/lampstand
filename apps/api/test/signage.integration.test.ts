import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/db/schema";
import { createSignageScheduleSchema } from "@lampstand/shared";
import { SignageService } from "../src/signage/signage.service";
import { SignageDevices } from "../src/signage/devices.service";
import { SignageCompiler } from "../src/signage/compiler.service";
import { SignageSetup } from "../src/signage/setup.service";
import { SignageMediaService } from "../src/signage/media.service";
import { SignageFolderService } from "../src/signage/folders.service";
import { DbSearchSources } from "../src/search/search-sources";

/**
 * Signage against a real database (docs/signage.md): content rows and the manifest compiler (a new version only when the
 * content changes, the dirty flag cleared only when nobody marked the screen again meanwhile, at most five kept), what a
 * screen shows and why, and the claims that keep two nodes from running one setup run or converting one file twice.
 * Nothing reaches a Pi: the run's and the file's work are replaced by counters. Run on CockroachDB and YugabyteDB; it
 * empties the signage tables.
 */
const url = process.env.TEST_DATABASE_URL;

const TABLES = [
  "signage_manifests",
  "signage_setup_runs",
  "signage_status_samples",
  "signage_devices",
  "signage_found",
  "signage_overrides",
  "signage_schedule_items",
  "signage_schedules",
  "signage_power_schedules",
  "signage_screen_groups",
  "signage_screenshots",
  "signage_screens",
  "signage_groups",
  "signage_playlist_items",
  "signage_playlists",
  "signage_media",
  "signage_folders",
];

describe.skipIf(!url)("signage against a real database", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let content: SignageService;
  let compiler: SignageCompiler;
  let zone = "UTC";
  const q = (text: string, params: unknown[] = []) => pool.query(text, params);
  const jobs = { register: () => undefined };

  beforeAll(async () => {
    process.env.AUTH_SECRET ??= "test-secret-for-signage-integration";
    pool = new Pool({ connectionString: url, max: 6 });
    db = drizzle(pool, { schema });
    const locations = { check: async () => undefined };
    const delivery = { zone: async () => zone };
    content = new SignageService(db as never, locations as never, delivery as never);
    compiler = new SignageCompiler(db as never, jobs as never, content);
  });
  afterAll(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    zone = "UTC";
    for (const t of TABLES) await q(`DELETE FROM ${t}`);
  });

  async function readyImage(name = "Welcome") {
    const r = await q(
      `INSERT INTO signage_media (name, original_name, mime, status, kind, sha256, storage_key, width, height, size_bytes)
       VALUES ($1, $1, 'image/png', 'ready', 'image', $2, $3, 1920, 1080, 1000) RETURNING id`,
      [name, `${name}-sha`.padEnd(64, "0"), `signage/media/${name}.png`],
    );
    return r.rows[0].id as string;
  }

  it("drops the stored picture when the Pi reports another playlist, not when only the file changes", async () => {
    await q(`DELETE FROM signage_devices`);
    const made = await q(`INSERT INTO signage_devices (name, ip) VALUES ('Pi', '192.168.1.50') RETURNING id`);
    const id = made.rows[0].id as string;
    const row = async () => (await db.select().from(schema.signageDevices).where(eq(schema.signageDevices.id, id)))[0]!;
    const report = async (playlist: string, source: string, media: string) => SignageDevices.prototype.recordStatus.call({ db } as never, await row(), { nowPlaying: { playlist, source, media } });
    const pictures = async () => Number((await q(`SELECT count(*) AS n FROM signage_screenshots WHERE device_id = $1`, [id])).rows[0].n);
    const take = () => q(`INSERT INTO signage_screenshots (device_id, jpeg_b64) VALUES ($1, 'x')`, [id]);

    await report("a~1", "fallback", "aaa");
    await take();
    await report("a~1", "fallback", "bbb");
    expect(await pictures()).toBe(1);
    await report("b~1", "schedule:s", "ccc");
    expect(await pictures()).toBe(0);
    await take();
    await report("b~2", "schedule:s", "ccc");
    expect(await pictures()).toBe(0);
    await q(`DELETE FROM signage_devices`);
  });

  it("compiles a screen, stores a new version only when its content changes, keeps five", async () => {
    const media = await readyImage();
    const fallback = await content.createPlaylist({ name: "Fallback", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: media, folderId: null, durationS: 10, enabled: true, validFrom: null, validUntil: null }] }, null);
    const group = await content.createGroup({ name: "Lobby", description: "" });
    const screen = await content.createScreen({ name: "Foyer", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: fallback.id, groupIds: [group.id], notes: "", enabled: true });
    expect((await content.groupIdsByScreen()).get(screen.id)).toEqual([group.id]);

    const now = new Date("2026-11-08T12:00:00Z");
    await compiler.tick(now);
    const first = await compiler.latestManifest(screen.id);
    expect(first?.manifest.version).toBe(1);
    const row1 = await content.screenRow(screen.id);
    expect(row1.manifestDirtyAt).toBeNull();
    expect(row1.manifestVersion).toBe(1);

    // Marked again with nothing changed: compiled, but the same content keeps the same version.
    await content.markDirty([screen.id]);
    await compiler.tick(now);
    expect((await compiler.latestManifest(screen.id))?.manifest.version).toBe(1);
    expect(Number((await q(`SELECT count(*) AS n FROM signage_manifests WHERE screen_id = $1`, [screen.id])).rows[0].n)).toBe(1);

    // A real change: a new version.
    await content.updatePlaylist(fallback.id, { items: [{ mediaId: media, folderId: null, durationS: 20, enabled: true, validFrom: null, validUntil: null }] });
    await content.markDirty([screen.id]);
    await compiler.tick(now);
    expect((await compiler.latestManifest(screen.id))?.manifest.version).toBe(2);

    // Seven more changes: only the newest five versions are kept.
    for (let i = 0; i < 7; i++) {
      await content.updatePlaylist(fallback.id, { items: [{ mediaId: media, folderId: null, durationS: 30 + i, enabled: true, validFrom: null, validUntil: null }] });
      await content.markDirty([screen.id]);
      await compiler.tick(now);
    }
    const versions = (await q(`SELECT version FROM signage_manifests WHERE screen_id = $1 ORDER BY version`, [screen.id])).rows.map((r) => Number(r.version));
    expect(versions).toEqual([5, 6, 7, 8, 9]);
  });

  it("says where each playlist stands: scheduled ahead or a fallback, only in the past, or nowhere", async () => {
    const mk = async (name: string) => (await content.createPlaylist({ name, description: "", defaultImageDurationS: 8, isAdhoc: false, folderId: null, items: [] }, null)).id;
    const [first, second, past, fallback, unused] = [await mk("A second"), await mk("B second item"), await mk("C past"), await mk("D fallback"), await mk("E unused")];
    const screen = await q("INSERT INTO signage_screens (name, fallback_playlist_id) VALUES ('Foyer', $1) RETURNING id", [fallback]);
    await content.createSchedule(
      createSignageScheduleSchema.parse({ name: "Sunday", kind: "weekly", daysOfWeek: [7], startTime: "08:00", endTime: "12:00", items: [{ targetType: "all", targetId: null, playlistId: first }, { targetType: "screen", targetId: screen.rows[0].id, playlistId: second }] }),
      null,
    );
    // Over, and written the way the release before entries had items wrote it (no item rows).
    await q("INSERT INTO signage_schedules (name, kind, target_type, playlist_id, days_of_week, starts_at, ends_at) VALUES ('Old', 'once', 'all', $1, '[]', '2020-01-01', '2020-01-02')", [past]);
    const by = new Map((await content.listPlaylists()).map((p) => [p.id, p.use]));
    expect([first, second, past, fallback, unused].map((id) => by.get(id))).toEqual(["active", "active", "past", "active", "unused"]);
    expect((await content.getPlaylist(past)).use).toBe("past");
  });

  it("compiles again when the site's time zone changes, with nothing marked", async () => {
    const media = await readyImage();
    const list = await content.createPlaylist({ name: "Morning", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: media, folderId: null, durationS: 10, enabled: true, validFrom: null, validUntil: null }] }, null);
    const screen = await content.createScreen({ name: "Foyer", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: null, groupIds: [], notes: "", enabled: true });
    await content.createSchedule(createSignageScheduleSchema.parse({ name: "Daily", kind: "weekly", targetType: "screen", targetId: screen.id, playlistId: list.id, daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startTime: "09:00", endTime: "10:00" }), null);

    const now = new Date("2026-11-08T12:00:00Z");
    await compiler.tick(now);
    expect((await compiler.latestManifest(screen.id))?.manifest.timeline[0]?.start).toBe("2026-11-08T09:00:00.000Z");

    zone = "America/Chicago";
    await compiler.tick(now);
    const after = await compiler.latestManifest(screen.id);
    expect(after?.manifest.version).toBe(2);
    expect(after?.manifest.timeline[0]?.start).toBe("2026-11-08T15:00:00.000Z");

    await compiler.tick(now);
    expect((await compiler.latestManifest(screen.id))?.manifest.version).toBe(2);
  });

  it("leaves the dirty flag set when the screen was marked again during a compile", async () => {
    const media = await readyImage();
    const pl = await content.createPlaylist({ name: "P", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: media, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null }] }, null);
    const screen = await content.createScreen({ name: "S", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: pl.id, groupIds: [], notes: "", enabled: true });
    const before = await content.screenRow(screen.id);
    // Somebody marks it again after the compile read the row.
    await new Promise((r) => setTimeout(r, 5));
    await content.markDirty([screen.id]);
    await compiler.compileScreen(before, [], await compiler.load(), "UTC", new Date());
    expect((await content.screenRow(screen.id)).manifestDirtyAt).not.toBeNull();
  });

  it("a one-time entry over a repeating one by priority; the same priority is refused; the preview names every candidate", async () => {
    const media = await readyImage();
    const item = { mediaId: media, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null };
    const fb = await content.createPlaylist({ name: "Fallback", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [item] }, null);
    const sched = await content.createPlaylist({ name: "Sunday", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [item] }, null);
    const ev = await content.createPlaylist({ name: "Notice", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [item] }, null);
    const group = await content.createGroup({ name: "All TVs", description: "" });
    const screen = await content.createScreen({ name: "Hall", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: fb.id, groupIds: [group.id], notes: "", enabled: true });
    await content.createSchedule(createSignageScheduleSchema.parse({ name: "Every day", kind: "weekly", targetType: "group", targetId: group.id, playlistId: sched.id, daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startTime: "00:00", endTime: "23:59" }), null);
    const at = new Date(Date.now() + 2 * 3600_000);
    at.setUTCMinutes(0, 0, 0);
    let pv = await compiler.preview(screen.id, at);
    expect(pv.playlistId).toBe(sched.id);
    const notice = { name: "Notice", kind: "once", targetType: "all", targetId: null, playlistId: ev.id, startsAt: new Date(at.getTime() - 3600_000).toISOString(), endsAt: new Date(at.getTime() + 3600_000).toISOString(), forcePowerOn: true };
    // Normal, like the daily rule, on a screen they share: refused, naming the other entry.
    await expect(content.createSchedule(createSignageScheduleSchema.parse(notice), null)).rejects.toThrow(/Every day/);
    const o = await content.createSchedule(createSignageScheduleSchema.parse({ ...notice, priority: 5 }), null);
    expect(o).toMatchObject({ kind: "once", targetName: "All screens", state: "upcoming" });
    pv = await compiler.preview(screen.id, at);
    expect(pv.playlistId).toBe(ev.id);
    expect(pv.candidates.map((c) => c.playlistName)).toEqual(["Notice", "Sunday", "Fallback"]);
    // Lowering it to Normal through an edit is refused the same way.
    await expect(content.updateSchedule(o.id, { priority: 3 })).rejects.toThrow(/same priority/);
    const listed = await content.listSchedules();
    expect(listed.find((x) => x.name === "Every day")?.targetName).toBe("All TVs");
    const ended = await content.endSchedule(o.id);
    expect("state" in ended ? ended.state : "gone").not.toBe("active");
    await expect(content.endSchedule(listed.find((x) => x.name === "Every day")!.id)).rejects.toThrow(/one-time/);
  });

  it("an entry has several screens and playlists: each screen plays its own, the most specific item wins, and a deleted screen leaves the others", async () => {
    const media = await readyImage();
    const item = { mediaId: media, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null };
    const mk = (name: string) => content.createPlaylist({ name, description: "", defaultImageDurationS: 8, isAdhoc: false, items: [item] }, null);
    const [fb, general, special] = [await mk("Fallback"), await mk("General"), await mk("Special")];
    const screen = (name: string) => content.createScreen({ name, locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: fb.id, groupIds: [], notes: "", enabled: true });
    const [one, two, three] = [await screen("One"), await screen("Two"), await screen("Three")];
    const entry = await content.createSchedule(
      createSignageScheduleSchema.parse({
        name: "Every day",
        kind: "weekly",
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        startTime: "00:00",
        endTime: "23:59",
        items: [
          { targetType: "all", playlistId: general.id },
          { targetType: "screen", targetId: one.id, playlistId: special.id },
          { targetType: "screen", targetId: two.id, playlistId: special.id },
        ],
      }),
      null,
    );
    expect(entry.items.map((i) => i.targetName)).toEqual(["All screens", "One", "Two"]);
    expect(entry).toMatchObject({ targetType: "all", playlistName: "General" });
    const at = new Date(Date.now() + 2 * 3600_000);
    at.setUTCMinutes(0, 0, 0);
    expect((await compiler.preview(one.id, at)).playlistId).toBe(special.id);
    expect((await compiler.preview(three.id, at)).playlistId).toBe(general.id);
    // The same screen twice in one entry is refused; so is a playlist that does not exist.
    await expect(content.updateSchedule(entry.id, { items: [{ targetType: "screen", targetId: one.id, playlistId: special.id }, { targetType: "screen", targetId: one.id, playlistId: general.id }] })).rejects.toThrow(/twice/);
    await expect(content.updateSchedule(entry.id, { items: [{ targetType: "all", targetId: null, playlistId: "00000000-0000-4000-8000-000000000000" }] })).rejects.toThrow();
    // A second entry on any of those screens at the same priority conflicts, once, naming the first.
    await expect(content.createSchedule(createSignageScheduleSchema.parse({ name: "Clash", kind: "weekly", daysOfWeek: [1, 2, 3, 4, 5, 6, 7], startTime: "01:00", endTime: "02:00", targetType: "screen", targetId: three.id, playlistId: special.id }), null)).rejects.toThrow(/Every day/);
    // The short form on an entry with several screens asks for items.
    await expect(content.updateSchedule(entry.id, { playlistId: special.id })).rejects.toThrow(/several screens/);
    // Deleting a screen takes its item; the first one is mirrored into the entry's own columns again.
    await content.deleteScreen(one.id);
    let now = (await content.listSchedules()).find((x) => x.id === entry.id)!;
    expect(now.items.map((i) => i.targetName)).toEqual(["All screens", "Two"]);
    // Deleting the screens the last items name removes the entry.
    await content.updateSchedule(entry.id, { items: [{ targetType: "screen", targetId: two.id, playlistId: special.id }] });
    now = (await content.listSchedules()).find((x) => x.id === entry.id)!;
    expect(now).toMatchObject({ targetName: "Two", playlistName: "Special" });
    await content.deleteScreen(two.id);
    expect((await content.listSchedules()).some((x) => x.id === entry.id)).toBe(false);
  });

  it("converts rows from before the merge: old weekly rules get a kind and a 1-5 priority, old events become one-time entries", async () => {
    const media = await readyImage();
    const pl = await content.createPlaylist({ name: "P", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: media, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null }] }, null);
    const screen = await content.createScreen({ name: "S", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: null, groupIds: [], notes: "", enabled: true });
    await q(`INSERT INTO signage_schedules (name, target_type, target_id, playlist_id, priority, days_of_week, start_time, end_time) VALUES ('Old', 'screen', $1, $2, 500, '[7]', '08:00', '12:00')`, [screen.id, pl.id]);
    const ov = await q(
      `INSERT INTO signage_overrides (name, target_type, target_id, playlist_id, starts_at, ends_at, priority, force_power_on) VALUES ('Old event', 'all', NULL, $1, now(), now() + INTERVAL '1 hour', 1000, true) RETURNING id`,
      [pl.id],
    );
    // Read correctly even before the job has run.
    expect((await content.listSchedules()).find((x) => x.name === "Old")).toMatchObject({ kind: "weekly", priority: 4 });
    // Two rows converted, then each gets the one item its own columns hold.
    expect(await content.adoptLegacySchedules()).toBe(4);
    expect(await content.adoptLegacySchedules()).toBe(0);
    expect(Number((await q(`SELECT count(*) AS n FROM signage_schedule_items`)).rows[0].n)).toBe(2);
    const all = await content.listSchedules();
    expect(all.find((x) => x.name === "Old")).toMatchObject({ kind: "weekly", priority: 4 });
    expect(all.find((x) => x.name === "Old event")).toMatchObject({ id: ov.rows[0].id, kind: "once", priority: 5, targetType: "all", forcePowerOn: true, state: "active" });
    expect(Number((await q(`SELECT count(*) AS n FROM signage_overrides`)).rows[0].n)).toBe(0);
  });

  it("one setup run is claimed by one node, even when two look at once", async () => {
    const dev = await q(`INSERT INTO signage_devices (name, ip, status) VALUES ('Pi', '10.9.9.9', 'active') RETURNING id`);
    await q(`INSERT INTO signage_setup_runs (device_id, ip, kind, status) VALUES ($1, '10.9.9.9', 'apply', 'queued')`, [dev.rows[0].id]);
    const settings = { get: async () => undefined };
    const make = () => new SignageSetup(db as never, jobs as never, settings as never, content, {} as never, {} as never);
    const a = make();
    const b = make();
    const ran = vi.fn(async () => undefined);
    (a as unknown as { execute: typeof ran }).execute = ran;
    (b as unknown as { execute: typeof ran }).execute = ran;
    await Promise.all([a.tick(), b.tick(), a.tick(), b.tick()]);
    expect(ran).toHaveBeenCalledTimes(1);
    const row = (await q(`SELECT status, claimed_until > now() AS held FROM signage_setup_runs`)).rows[0];
    expect(row.status).toBe("running");
    expect(row.held).toBe(true);
  });

  it("a run whose node died (claim lapsed) is taken over, and said to be", async () => {
    await q(`INSERT INTO signage_setup_runs (ip, kind, status, claimed_until, started_at) VALUES ('10.9.9.8', 'setup', 'running', now() - INTERVAL '1 minute', now() - INTERVAL '10 minutes')`);
    const s = new SignageSetup(db as never, jobs as never, { get: async () => undefined } as never, content, {} as never, {} as never);
    const ran = vi.fn(async (_r: unknown, _takenOver?: boolean) => undefined);
    (s as unknown as { execute: typeof ran }).execute = ran;
    await s.tick();
    expect(ran).toHaveBeenCalledTimes(1);
    expect(ran.mock.calls[0]?.[1]).toBe(true);
  });

  it("one uploaded file is converted by one node", async () => {
    await q(`INSERT INTO signage_media (name, original_name, mime, status, upload_key) VALUES ('Up', 'up.png', 'image/png', 'uploaded', 'signage/uploads/x')`);
    const make = () => new SignageMediaService(db as never, jobs as never, content);
    const a = make();
    const b = make();
    const conv = vi.fn(async () => undefined);
    (a as unknown as { convert: typeof conv }).convert = conv;
    (b as unknown as { convert: typeof conv }).convert = conv;
    await Promise.all([a.tick(), b.tick()]);
    expect(conv).toHaveBeenCalledTimes(1);
    expect((await q(`SELECT status FROM signage_media`)).rows[0].status).toBe("processing");
  });

  it("a playlist naming a folder plays what is in it and its subfolders, follows moves, and holds the folder", async () => {
    const folders = new SignageFolderService(db as never, content);
    const top = await folders.create({ name: "Christmas", parentId: null });
    const sub = await folders.create({ name: "Carols", parentId: top.id });
    const [a, b] = [await readyImage("Alpha"), await readyImage("Beta")];
    await folders.moveMedia({ mediaIds: [a], folderId: top.id });
    const pl = await content.createPlaylist({ name: "Season", description: "", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: null, folderId: top.id, durationS: 10, enabled: true, validFrom: null, validUntil: null }] }, null);
    expect(pl.items[0]).toMatchObject({ mediaId: null, folderId: top.id, folderCount: 1, mediaName: "Christmas" });
    expect(pl.loopSeconds).toBe(10);
    const screen = await content.createScreen({ name: "Foyer", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: pl.id, groupIds: [], notes: "", enabled: true });
    await compiler.tick();
    expect((await compiler.latestManifest(screen.id))?.manifest.version).toBe(1);

    // A file moved into a subfolder: the screen gets a new version with it, and no playlist was edited.
    await folders.moveMedia({ mediaIds: [b], folderId: sub.id });
    await compiler.tick();
    expect((await compiler.latestManifest(screen.id))?.manifest.version).toBe(2);
    expect((await content.getPlaylist(pl.id)).loopSeconds).toBe(20);
    expect((await new DbSearchSources(db as never).loadSignageDocs()).find((d) => d.kind === "signage_playlist")!.body).toContain("Christmas");

    await expect(folders.remove(top.id)).rejects.toThrow(/not empty/);
    await folders.moveMedia({ mediaIds: [a, b], folderId: null });
    await folders.remove(sub.id);
    await expect(folders.remove(top.id)).rejects.toThrow(/Season/);
    // The page notes an empty folder on its own entry, from this count.
    expect((await content.getPlaylist(pl.id)).items[0]).toMatchObject({ folderId: top.id, folderCount: 0 });
    await content.updatePlaylist(pl.id, { items: [] });
    await folders.remove(top.id);
  });

  it("search documents: screens by room, group and notes, playlists by what they play, media; never devices or one-off playlists", async () => {
    const media = await readyImage("Harvest supper");
    const pl = await content.createPlaylist({ name: "Foyer loop", description: "Weekday welcome", defaultImageDurationS: 8, isAdhoc: false, items: [{ mediaId: media, folderId: null, durationS: null, enabled: true, validFrom: null, validUntil: null }] }, null);
    await content.createPlaylist({ name: "One-off", description: "", defaultImageDurationS: 8, isAdhoc: true, items: [] }, null);
    const group = await content.createGroup({ name: "Lobby TVs", description: "" });
    const screen = await content.createScreen({ name: "Foyer", locationId: null, orientation: "landscape", resolution: "1080p", tvControl: "none", rokuIp: null, hdmiInput: null, fallbackPlaylistId: pl.id, groupIds: [group.id], notes: "Above the coat rack", enabled: true });
    await q(`INSERT INTO signage_devices (name, ip, status, screen_id) VALUES ('Pi', '10.9.9.7', 'active', $1)`, [screen.id]);
    const docs = await new DbSearchSources(db as never).loadSignageDocs();
    const byKind = (k: string) => docs.filter((d) => d.kind === k);
    expect(byKind("signage_screen")).toHaveLength(1);
    const s = byKind("signage_screen")[0]!;
    expect(s.url).toBe(`/signage/screens/${screen.id}`);
    expect(s.body).toContain("Lobby TVs");
    expect(s.body).toContain("coat rack");
    expect(JSON.stringify(docs)).not.toContain("10.9.9.7");
    expect(byKind("signage_playlist").map((d) => d.title)).toEqual(["Foyer loop"]);
    expect(byKind("signage_playlist")[0]!.body).toContain("Harvest supper");
    expect(byKind("signage_media").map((d) => d.title)).toEqual(["Harvest supper"]);
  });
});
