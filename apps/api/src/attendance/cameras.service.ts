import { BadRequestException, Inject, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { SAVED_CAMERA_URL, countDetections, type AttendanceCamera, type ComposeBackgroundInput, type CreateCameraInput, type Detection, type UpdateCameraInput } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { attendanceCameraPictures, attendanceCameras, locations } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { decryptStoredSecret, encryptSecret } from "../settings/crypto";
import { UnifiService } from "../unifi/unifi.service";
import { outboundFetch, outboundBlockedMessage } from "../net/outbound";
import { assertFetchableHost, runProgram } from "../livestreams/livestream-reader";
import { EventsService } from "./events.service";
import { imageSize } from "../switch-models/image-size";

type CameraRow = typeof attendanceCameras.$inferSelect;

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const TICK_MS = 10_000;
const CLAIM_SEC = 90;
const MAX_AT_ONCE = 4;
const MAX_PICTURE_BYTES = 12 * 1024 * 1024;

export interface VisionReply {
  detections: Detection[];
}

/**
 * Cameras and the head count read from them (docs/attendance.md). A camera is read only while an event that uses cameras is
 * on in its room (`cameraEventsNow`); each reading is one picture (ffmpeg from an RTSP stream, a still-picture address, or a UniFi
 * Protect snapshot) sent to the `vision` service, which answers where the people are. The address is stored encrypted and never
 * returned. A camera is CLAIMED with `claimed_until` before it is read, so two nodes never read it at once.
 */
@Injectable()
export class CamerasService implements OnModuleInit {
  private readonly logger = new Logger(CamerasService.name);
  private readonly inFlight = new Set<string>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly events: EventsService,
    private readonly unifi: UnifiService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "attendance-camera-reads", everyMs: TICK_MS, initialDelayMs: 30_000, run: () => this.tick() });
  }

  private toCamera(r: CameraRow, locationName: string, hasPicture: boolean): AttendanceCamera {
    return {
      id: r.id,
      name: r.name,
      locationId: r.locationId,
      locationName,
      hasSourceUrl: !!r.sourceUrlEnc,
      unifiCameraId: r.unifiCameraId,
      intervalSec: r.intervalSec,
      confidence: r.confidence,
      zone: r.zone ?? null,
      fisheye: r.fisheye ?? null,
      enabled: r.enabled,
      lastCount: r.lastCount,
      lastReadAt: r.lastReadAt ? r.lastReadAt.toISOString() : null,
      lastError: r.lastError,
      hasPicture,
      detections: r.detections ?? [],
    };
  }

  async list(locationId?: string): Promise<AttendanceCamera[]> {
    const rows = await this.db
      .select({ c: attendanceCameras, loc: locations.name, pic: attendanceCameraPictures.cameraId })
      .from(attendanceCameras)
      .innerJoin(locations, eq(locations.id, attendanceCameras.locationId))
      .leftJoin(attendanceCameraPictures, eq(attendanceCameraPictures.cameraId, attendanceCameras.id))
      .where(locationId ? eq(attendanceCameras.locationId, locationId) : undefined)
      .orderBy(asc(locations.name), asc(attendanceCameras.name));
    return rows.map(({ c, loc, pic }) => this.toCamera(c, loc, !!pic));
  }

  private async row(id: string): Promise<CameraRow> {
    const [r] = await this.db.select().from(attendanceCameras).where(eq(attendanceCameras.id, id)).limit(1);
    if (!r) throw new NotFoundException("Camera not found");
    return r;
  }

  async get(id: string): Promise<AttendanceCamera> {
    return (await this.list()).find((c) => c.id === id) ?? Promise.reject(new NotFoundException("Camera not found"));
  }

  private async checkRoom(locationId: string): Promise<void> {
    const [l] = await this.db.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId)).limit(1);
    if (!l) throw new BadRequestException("That room does not exist.");
  }

  async create(input: CreateCameraInput): Promise<AttendanceCamera> {
    await this.checkRoom(input.locationId);
    const [row] = await this.db
      .insert(attendanceCameras)
      .values({
        name: input.name,
        locationId: input.locationId,
        sourceUrlEnc: input.unifiCameraId ? null : encryptSecret(input.sourceUrl.trim()),
        unifiCameraId: input.unifiCameraId,
        intervalSec: input.intervalSec,
        confidence: input.confidence,
        zone: input.zone,
        fisheye: input.fisheye,
        enabled: input.enabled,
      })
      .returning();
    return this.get(row!.id);
  }

  async update(id: string, input: UpdateCameraInput): Promise<AttendanceCamera> {
    const cur = await this.row(id);
    if (input.locationId !== undefined) await this.checkRoom(input.locationId);
    const set: Partial<typeof attendanceCameras.$inferInsert> = {};
    if (input.name !== undefined) set.name = input.name;
    if (input.locationId !== undefined) set.locationId = input.locationId;
    if (input.intervalSec !== undefined) set.intervalSec = input.intervalSec;
    if (input.confidence !== undefined) set.confidence = input.confidence;
    if (input.zone !== undefined) set.zone = input.zone;
    if (input.fisheye !== undefined) set.fisheye = input.fisheye;
    if (input.enabled !== undefined) set.enabled = input.enabled;
    // The source is one of the two. `[saved]` keeps the address; choosing a UniFi camera clears it, and an address clears the UniFi camera.
    if (input.unifiCameraId !== undefined && input.unifiCameraId) {
      set.unifiCameraId = input.unifiCameraId;
      set.sourceUrlEnc = null;
    } else if (input.sourceUrl !== undefined && input.sourceUrl !== SAVED_CAMERA_URL && input.sourceUrl.trim() !== "") {
      set.sourceUrlEnc = encryptSecret(input.sourceUrl.trim());
      set.unifiCameraId = null;
    } else if (input.unifiCameraId === null && !cur.sourceUrlEnc && input.sourceUrl === undefined) {
      throw new BadRequestException("Give the camera an address, or pick a UniFi camera.");
    }
    if (Object.keys(set).length) await this.db.update(attendanceCameras).set({ ...set, nextReadAt: null }).where(eq(attendanceCameras.id, id));
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.row(id);
    await this.db.delete(attendanceCameras).where(eq(attendanceCameras.id, id));
  }

  async picture(id: string): Promise<{ jpeg: Buffer; takenAt: Date } | null> {
    const [r] = await this.db.select().from(attendanceCameraPictures).where(eq(attendanceCameraPictures.cameraId, id)).limit(1);
    return r ? { jpeg: Buffer.from(r.jpegB64, "base64"), takenAt: r.takenAt } : null;
  }

  private async storePicture(id: string, jpeg: Buffer, at: Date): Promise<void> {
    const b64 = jpeg.toString("base64");
    await this.db
      .insert(attendanceCameraPictures)
      .values({ cameraId: id, jpegB64: b64, takenAt: at })
      .onConflictDoUpdate({ target: attendanceCameraPictures.cameraId, set: { jpegB64: b64, takenAt: at } });
  }

  /** A picture from the camera right now, kept as its latest one and nothing else (no counting): for lining up a fisheye camera. */
  async snapshot(id: string): Promise<AttendanceCamera> {
    const cam = await this.row(id);
    if (this.inFlight.has(id)) throw new BadRequestException("This camera is being read right now. Try again in a moment.");
    this.inFlight.add(id);
    try {
      await this.storePicture(id, await this.grab(cam), new Date());
    } catch (err) {
      throw new BadRequestException((err as Error).message.slice(0, 300));
    } finally {
      this.inFlight.delete(id);
    }
    return this.get(id);
  }

  /** A picture typed in by hand (saved from the camera's own app), for a camera the dashboard cannot reach yet. */
  async setPicture(id: string, bytes: Buffer): Promise<AttendanceCamera> {
    await this.row(id);
    const size = imageSize(bytes);
    if (!size || size.type !== "image/jpeg") throw new BadRequestException("The picture must be a JPEG file.");
    if (bytes.length > MAX_PICTURE_BYTES) throw new BadRequestException("The picture is larger than 12 MiB.");
    await this.storePicture(id, bytes, new Date());
    return this.get(id);
  }

  /**
   * The flat top-down picture of a room made from its fisheye cameras' latest pictures, drawn by the `vision` service from the lens
   * setups given (typed on the screen, not necessarily saved). Returns the picture bytes and what the service says about coverage.
   */
  async composeBackground(locationId: string, input: ComposeBackgroundInput, room: { widthFt: number; depthFt: number }, format: "png" | "jpeg", ppf: number): Promise<{ data: Buffer; contentType: string; info: string }> {
    const base = process.env.VISION_URL;
    if (!base) throw new ServiceUnavailableException("This install has no vision service.");
    const cameras: Array<Record<string, unknown>> = [];
    for (const c of input.cameras) {
      const [row] = await this.db.select().from(attendanceCameras).where(eq(attendanceCameras.id, c.cameraId)).limit(1);
      if (!row || row.locationId !== locationId) throw new BadRequestException("A camera in the list is not one of this room's cameras.");
      const pic = await this.picture(c.cameraId);
      if (!pic) throw new BadRequestException(`"${row.name}" has no picture yet. Take one first.`);
      cameras.push({ ...c.fisheye, jpegB64: pic.jpeg.toString("base64") });
    }
    let res: Response;
    try {
      res = await fetch(`${base.replace(/\/+$/, "")}/compose`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ planW: room.widthFt, planD: room.depthFt, ppf, format, cameras }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new ServiceUnavailableException(`The vision service did not answer (${(err as Error).message}).`);
    }
    if (!res.ok) {
      const msg = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      throw new BadRequestException(msg ?? `The vision service answered ${res.status}.`);
    }
    return { data: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "image/png", info: res.headers.get("x-compose-info") ?? "{}" };
  }

  /** The UniFi Protect cameras that can be picked (empty, with the reason, when Protect is off or unreachable). */
  unifiChoices() {
    return this.unifi.cameras();
  }

  // ---- reading ----

  /** Start every due camera whose room has an event on now that wants cameras. */
  async tick(now: Date = new Date()): Promise<void> {
    const cams = await this.db
      .select()
      .from(attendanceCameras)
      .where(and(eq(attendanceCameras.enabled, true), or(isNull(attendanceCameras.nextReadAt), lt(attendanceCameras.nextReadAt, now))));
    const started: Promise<unknown>[] = [];
    for (const c of cams) {
      if (this.inFlight.size >= MAX_AT_ONCE) break;
      if (this.inFlight.has(c.id)) continue;
      const active = await this.events.cameraEventsNow(c.locationId, now);
      if (active.length === 0) {
        // Nothing to count for: look again in a minute, without reading the camera.
        await this.db.update(attendanceCameras).set({ nextReadAt: new Date(now.getTime() + 60_000) }).where(eq(attendanceCameras.id, c.id));
        continue;
      }
      started.push(this.claimAndRead(c.id, active.map((e) => e.id)));
    }
    await Promise.all(started);
  }

  private async claimAndRead(id: string, eventIds: string[]): Promise<void> {
    this.inFlight.add(id);
    try {
      const claimed = await this.db
        .update(attendanceCameras)
        .set({ claimedUntil: sql`now() + (${CLAIM_SEC}::int * INTERVAL '1 second')` })
        .where(and(eq(attendanceCameras.id, id), or(isNull(attendanceCameras.claimedUntil), lt(attendanceCameras.claimedUntil, sql`now()`))))
        .returning();
      if (claimed.length === 0) return;
      try {
        const r = await this.readOne(claimed[0]!);
        for (const e of eventIds) await this.events.recordCamera(e, id, r.count);
      } finally {
        await this.db.update(attendanceCameras).set({ claimedUntil: null }).where(eq(attendanceCameras.id, id));
      }
    } catch (err) {
      this.logger.warn(`camera ${id}: ${(err as Error).message}`);
    } finally {
      this.inFlight.delete(id);
    }
  }

  /** "Read now" from the camera's page: one reading, shown and kept as the camera's last, but not added to any event. */
  async readNow(id: string): Promise<AttendanceCamera> {
    const cam = await this.row(id);
    if (this.inFlight.has(id)) throw new BadRequestException("This camera is being read right now. Try again in a moment.");
    this.inFlight.add(id);
    try {
      await this.readOne(cam);
    } finally {
      this.inFlight.delete(id);
    }
    return this.get(id);
  }

  /** One reading: picture, detections, count; the result (or the error) is written on the camera. */
  private async readOne(cam: CameraRow): Promise<{ count: number }> {
    const now = new Date();
    try {
      const jpeg = await this.grab(cam);
      const detections = await this.detect(jpeg);
      const count = countDetections(detections, cam.confidence, cam.zone ?? null);
      await this.db.update(attendanceCameras).set({ lastCount: count, lastReadAt: now, lastError: null, detections, nextReadAt: new Date(now.getTime() + cam.intervalSec * 1000) }).where(eq(attendanceCameras.id, cam.id));
      await this.storePicture(cam.id, jpeg, now);
      return { count };
    } catch (err) {
      const message = (err as Error).message.slice(0, 300);
      await this.db.update(attendanceCameras).set({ lastError: message, lastReadAt: now, nextReadAt: new Date(now.getTime() + Math.max(cam.intervalSec, 60) * 1000) }).where(eq(attendanceCameras.id, cam.id));
      throw err;
    }
  }

  private async grab(cam: CameraRow): Promise<Buffer> {
    if (cam.unifiCameraId) return this.unifi.cameraSnapshot(cam.unifiCameraId);
    if (!cam.sourceUrlEnc) throw new Error("This camera has no address.");
    const url = decryptStoredSecret(cam.sourceUrlEnc, "camera address");
    await assertFetchableHost(url).catch((e: Error) => {
      throw new Error(e.message);
    });
    if (/^https?:/i.test(url)) {
      try {
        const res = await outboundFetch(url, { signal: AbortSignal.timeout(15_000) });
        const type = res.headers.get("content-type") ?? "";
        if (res.ok && type.startsWith("image/")) {
          const bytes = Buffer.from(await res.arrayBuffer());
          if (bytes.length > MAX_PICTURE_BYTES) throw new Error("The picture is too large.");
          return bytes;
        }
      } catch (err) {
        const blocked = outboundBlockedMessage(err);
        if (blocked) throw new Error(blocked);
        // Not a still picture: fall through and let ffmpeg try it as a stream.
      }
    }
    return this.ffmpegFrame(url);
  }

  private async ffmpegFrame(url: string): Promise<Buffer> {
    const rtsp = /^rtsps?:/i.test(url);
    const args = [
      "-nostdin", "-hide_banner", "-loglevel", "error",
      "-protocol_whitelist", "rtsp,rtsps,rtp,tcp,udp,tls,crypto,http,https",
      ...(rtsp ? ["-rtsp_transport", "tcp"] : []),
      "-timeout", "10000000",
      "-i", url,
      "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "3", "-",
    ];
    const res = await runProgram(FFMPEG, args, { timeoutMs: 25_000, maxStdout: MAX_PICTURE_BYTES });
    if (res.timedOut) throw new Error("The camera did not answer in time.");
    if (res.code !== 0 || res.stdout.length < 1000) throw new Error(`No picture from the camera (${res.stderr.trim().split("\n").pop()?.slice(0, 160) || "ffmpeg failed"}).`);
    return res.stdout;
  }

  /** Ask the vision service where the people are. Every detection down to a low floor comes back; the camera's own confidence picks the count. */
  async detect(jpeg: Buffer): Promise<Detection[]> {
    const base = process.env.VISION_URL;
    if (!base) throw new ServiceUnavailableException("Camera counting is not set up on this install (no vision service).");
    let res: Response;
    try {
      res = await fetch(`${base.replace(/\/+$/, "")}/detect?min_score=0.1`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: new Uint8Array(jpeg), signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      throw new Error(`The vision service did not answer (${(err as Error).message}).`);
    }
    if (!res.ok) throw new Error(`The vision service answered ${res.status}.`);
    const data = (await res.json()) as Partial<VisionReply>;
    const list = Array.isArray(data.detections) ? data.detections : [];
    return list
      .filter((d): d is Detection => [d?.x, d?.y, d?.w, d?.h, d?.score].every((n) => typeof n === "number" && Number.isFinite(n)))
      .map((d) => ({ x: clamp01(d.x), y: clamp01(d.y), w: clamp01(d.w), h: clamp01(d.h), score: clamp01(d.score) }))
      .slice(0, 500);
  }

  /** Is the vision service there? For the cameras page: it says "not set up" instead of failing every reading. */
  async visionStatus(): Promise<{ configured: boolean; ok: boolean; error: string | null; model: string | null }> {
    const base = process.env.VISION_URL;
    if (!base) return { configured: false, ok: false, error: null, model: null };
    try {
      const res = await fetch(`${base.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return { configured: true, ok: false, error: `It answered ${res.status}.`, model: null };
      const body = (await res.json().catch(() => ({}))) as { model?: string };
      return { configured: true, ok: true, error: null, model: body.model ?? null };
    } catch (err) {
      return { configured: true, ok: false, error: (err as Error).message, model: null };
    }
  }
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}
