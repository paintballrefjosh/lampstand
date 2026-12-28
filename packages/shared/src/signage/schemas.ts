import type { SignagePlaylistUse } from "./playlist-use";
import { z } from "zod";

/**
 * Signage (docs/signage.md): request schemas and the shapes the API returns. Times of day are wall-clock "HH:MM" on the
 * site's time zone (`site.timezone`), dates are DATE-ONLY "YYYY-MM-DD" on the same calendar, instants are ISO strings.
 */

/** The mode a screen's Pi forces on its HDMI output. Pictures and videos stay one copy of at most 1080p whatever it is: the player scales them. */
export const SIGNAGE_RESOLUTIONS = ["720p", "1080p", "4k"] as const;
export type SignageResolution = (typeof SIGNAGE_RESOLUTIONS)[number];
export const SIGNAGE_RESOLUTION_MODES: Record<SignageResolution, { width: number; height: number; mode: string; label: string }> = {
  "720p": { width: 1280, height: 720, mode: "1280x720@60", label: "720p (older TVs)" },
  "1080p": { width: 1920, height: 1080, mode: "1920x1080@60", label: "1080p (the default)" },
  "4k": { width: 3840, height: 2160, mode: "3840x2160@30", label: "4K at 30 Hz (Raspberry Pi 4 and 5 only)" },
};

export const SIGNAGE_LIMITS = {
  /** Largest upload accepted for one media file. */
  maxUploadBytes: 500 * 1024 * 1024,
  /** Days of timeline a manifest carries. */
  manifestDays: 14,
  /** Manifests kept per screen. */
  manifestsKept: 5,
  /** A display time for one item, in seconds. */
  minItemSeconds: 1,
  maxItemSeconds: 24 * 3600,
  /** Items in one playlist. */
  maxItems: 500,
  /** Largest subnet one scan may cover (a /22). */
  maxScanAddresses: 1024,
  /** Identify: how long the codes stay up by default, and the range allowed. */
  identifyDefaultSec: 60,
  identifyMinSec: 10,
  identifyMaxSec: 300,
  /** A device that has not answered this long while its screen should be on is offline. */
  offlineAfterMin: 5,
  /** Content more than this behind is a problem. */
  syncBehindMin: 60,
  /** Files bigger than this wait for the bulk window unless needed within a day. */
  bulkFileBytes: 50 * 1024 * 1024,
} as const;

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time like 08:30");
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-11-08");
const name = z.string().trim().min(1, "A name is required").max(120);
const description = z.string().trim().max(1000);
const uuid = z.string().uuid();
const weekdays = z
  .array(z.number().int().min(1).max(7))
  .min(1, "Pick at least one day")
  .max(7)
  .transform((d) => [...new Set(d)].sort((a, b) => a - b));

export const SIGNAGE_ORIENTATIONS = ["landscape", "portrait"] as const;
export type SignageOrientation = (typeof SIGNAGE_ORIENTATIONS)[number];
export const SIGNAGE_TV_CONTROLS = ["roku_ecp", "cec", "none"] as const;
export type SignageTvControl = (typeof SIGNAGE_TV_CONTROLS)[number];
/** Inputs a Roku TV accepts as an ECP keypress, and the CEC driver's equivalents (HDMI port numbers). */
export const SIGNAGE_TV_INPUTS = ["InputHDMI1", "InputHDMI2", "InputHDMI3", "InputHDMI4", "InputAV1", "InputTuner"] as const;
export type SignageTvInput = (typeof SIGNAGE_TV_INPUTS)[number];
export const SIGNAGE_TARGET_TYPES = ["screen", "group", "all"] as const;
export type SignageTargetType = (typeof SIGNAGE_TARGET_TYPES)[number];

// ---------------------------------------------------------------- media

export const SIGNAGE_MEDIA_KINDS = ["image", "video"] as const;
export type SignageMediaKind = (typeof SIGNAGE_MEDIA_KINDS)[number];
export const SIGNAGE_MEDIA_STATUSES = ["uploaded", "processing", "ready", "failed", "missing"] as const;
export type SignageMediaStatus = (typeof SIGNAGE_MEDIA_STATUSES)[number];

export interface SignageMedia {
  id: string;
  name: string;
  kind: SignageMediaKind | null;
  status: SignageMediaStatus;
  originalName: string;
  sha256: string | null;
  width: number | null;
  height: number | null;
  durationS: number | null;
  sizeBytes: number | null;
  /** A video whose stored copy has a soundtrack (videos stored before sound was kept are silent until uploaded again). */
  hasAudio: boolean;
  error: string | null;
  hasThumb: boolean;
  /** null = the top level of the library. */
  folderId: string | null;
  /** `viaFolder`: the playlist names a folder this file is in, not the file itself. */
  usedBy: Array<{ playlistId: string; playlistName: string; viaFolder: boolean }>;
  createdAt: string;
}

export const updateSignageMediaSchema = z.object({ name }).strict();
export type UpdateSignageMediaInput = z.infer<typeof updateSignageMediaSchema>;

export const createSignageFolderSchema = z.object({ name, parentId: uuid.nullable().default(null) }).strict();
export type CreateSignageFolderInput = z.infer<typeof createSignageFolderSchema>;
export const updateSignageFolderSchema = z.object({ name: name.optional(), parentId: uuid.nullable().optional() }).strict();
export type UpdateSignageFolderInput = z.infer<typeof updateSignageFolderSchema>;
export const moveSignageMediaSchema = z.object({ mediaIds: z.array(uuid).min(1).max(500), folderId: uuid.nullable() }).strict();
export type MoveSignageMediaInput = z.infer<typeof moveSignageMediaSchema>;

// ---------------------------------------------------------------- playlists

export const signagePlaylistItemInputSchema = z
  .object({
    /** One file, or ... */
    mediaId: uuid.nullable().default(null),
    /** ... a folder: everything in it and its subfolders. Exactly one of the two. */
    folderId: uuid.nullable().default(null),
    /** Play the video's sound (off by default: a screen stays silent unless asked). A folder item applies it to its videos. */
    sound: z.boolean().default(false),
    /** null = the video's own length, or the playlist's image time. For a folder it applies to its pictures only. */
    durationS: z.number().min(SIGNAGE_LIMITS.minItemSeconds).max(SIGNAGE_LIMITS.maxItemSeconds).nullable().default(null),
    enabled: z.boolean().default(true),
    validFrom: dateOnly.nullable().default(null),
    validUntil: dateOnly.nullable().default(null),
  })
  .strict()
  .refine((i) => !i.mediaId !== !i.folderId, { message: "Name a file (mediaId) or a folder (folderId), one of the two" })
  .refine((i) => !i.validFrom || !i.validUntil || i.validFrom <= i.validUntil, { message: "The last day is before the first day" });
export type SignagePlaylistItemInput = z.infer<typeof signagePlaylistItemInputSchema>;

export const createSignagePlaylistSchema = z
  .object({
    name,
    description: description.default(""),
    defaultImageDurationS: z.number().min(SIGNAGE_LIMITS.minItemSeconds).max(3600).default(8),
    isAdhoc: z.boolean().default(false),
    /** The playlist folder it is in; null = the top level. */
    folderId: uuid.nullable().default(null),
    items: z.array(signagePlaylistItemInputSchema).max(SIGNAGE_LIMITS.maxItems).default([]),
  })
  .strict();
export type CreateSignagePlaylistInput = z.infer<typeof createSignagePlaylistSchema>;

export const updateSignagePlaylistSchema = z
  .object({
    name: name.optional(),
    description: description.optional(),
    defaultImageDurationS: z.number().min(SIGNAGE_LIMITS.minItemSeconds).max(3600).optional(),
    isAdhoc: z.boolean().optional(),
    folderId: uuid.nullable().optional(),
    /** The whole item list, in order (reordering is sending it in the new order). */
    items: z.array(signagePlaylistItemInputSchema).max(SIGNAGE_LIMITS.maxItems).optional(),
  })
  .strict();
export type UpdateSignagePlaylistInput = z.infer<typeof updateSignagePlaylistSchema>;

export interface SignagePlaylistItem {
  id: string;
  /** null for a folder item. */
  mediaId: string | null;
  folderId: string | null;
  /** How many files the folder holds now (0 for a file item). */
  folderCount: number;
  /** The file whose thumbnail stands for the item, if any has one. */
  thumbMediaId: string | null;
  /** That file's shape, for the larger picture shown on hover. */
  thumb: Pick<SignageMedia, "id" | "kind" | "width" | "height"> | null;
  /** The file's name, or the folder's path. */
  mediaName: string;
  mediaKind: SignageMediaKind | null;
  mediaStatus: SignageMediaStatus;
  mediaDurationS: number | null;
  hasThumb: boolean;
  position: number;
  durationS: number | null;
  enabled: boolean;
  validFrom: string | null;
  validUntil: string | null;
  sound: boolean;
  /** The file has a soundtrack to play (false for a folder, which has several). */
  mediaHasAudio: boolean;
}

export interface SignagePlaylist {
  id: string;
  name: string;
  description: string;
  defaultImageDurationS: number;
  isAdhoc: boolean;
  folderId: string | null;
  items: SignagePlaylistItem[];
  /** Seconds one loop takes with every item that is on today. */
  loopSeconds: number;
  /** Scheduled now or later, only in the past, or nowhere (see `playlist-use.ts`). */
  use: SignagePlaylistUse;
  warnings: string[];
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- screens and screen groups

export const createSignageScreenSchema = z
  .object({
    name,
    locationId: uuid.nullable().default(null),
    orientation: z.enum(SIGNAGE_ORIENTATIONS).default("landscape"),
    tvControl: z.enum(SIGNAGE_TV_CONTROLS).default("none"),
    rokuIp: z.string().ipv4().nullable().default(null),
    hdmiInput: z.enum(SIGNAGE_TV_INPUTS).nullable().default(null),
    /** The TV answers nothing at all while it is off (some only take the on command), so no answer means off. */
    tvSilentWhenOff: z.boolean().default(false),
    /** The TV input carrying the live feed (null = no live feed), and the ProPresenter timer that switches to it. */
    liveInput: z.enum(SIGNAGE_TV_INPUTS).nullable().optional(),
    /** The ProPresenter computer the timer is on. Needed only when several are set up. */
    liveProPresenterId: uuid.nullable().optional(),
    liveTimerUuid: z.string().max(100).nullable().optional(),
    liveTimerName: z.string().max(200).nullable().optional(),
    fallbackPlaylistId: uuid.nullable().default(null),
    resolution: z.enum(SIGNAGE_RESOLUTIONS).default("1080p"),
    volume: z.number().int().min(0).max(100).default(100),
    muted: z.boolean().default(false),
    groupIds: z.array(uuid).max(50).default([]),
    notes: description.default(""),
    enabled: z.boolean().default(true),
  })
  .strict();
export type CreateSignageScreenInput = z.infer<typeof createSignageScreenSchema>;

export const updateSignageScreenSchema = z
  .object({
    name: name.optional(),
    locationId: uuid.nullable().optional(),
    orientation: z.enum(SIGNAGE_ORIENTATIONS).optional(),
    tvControl: z.enum(SIGNAGE_TV_CONTROLS).optional(),
    rokuIp: z.string().ipv4().nullable().optional(),
    hdmiInput: z.enum(SIGNAGE_TV_INPUTS).nullable().optional(),
    tvSilentWhenOff: z.boolean().optional(),
    liveInput: z.enum(SIGNAGE_TV_INPUTS).nullable().optional(),
    /** The ProPresenter computer the timer is on. Needed only when several are set up. */
    liveProPresenterId: uuid.nullable().optional(),
    liveTimerUuid: z.string().max(100).nullable().optional(),
    liveTimerName: z.string().max(200).nullable().optional(),
    fallbackPlaylistId: uuid.nullable().optional(),
    resolution: z.enum(SIGNAGE_RESOLUTIONS).optional(),
    volume: z.number().int().min(0).max(100).optional(),
    muted: z.boolean().optional(),
    groupIds: z.array(uuid).max(50).optional(),
    notes: description.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdateSignageScreenInput = z.infer<typeof updateSignageScreenSchema>;

export const signageScreenGroupSchema = z.object({ name, description: description.default("") }).strict();
export const updateSignageScreenGroupSchema = z.object({ name: name.optional(), description: description.optional() }).strict();
export type SignageScreenGroupInput = z.infer<typeof signageScreenGroupSchema>;

export interface SignageScreenGroup {
  id: string;
  name: string;
  description: string;
  screenCount: number;
}

export interface SignageNowPlaying {
  playlistId: string | null;
  playlistName: string | null;
  source: string;
  until: string | null;
}

/** The schedule entry running on a screen, or else the next one to start. */
export interface SignageScheduledEntry {
  active: boolean;
  name: string;
  playlistName: string | null;
  start: string;
  end: string | null;
}

/** What the screen check says about a screen (docs/signage.md "Screen checks"): shown to every Signage reader, so no addresses or device error text. */
export interface SignageScreenCheck {
  /** A schedule entry is running or the TV should be on. */
  checking: boolean;
  /** While the screen is still settling after a start or a content change, when its grace period ends. */
  settlesAt: string | null;
  issues: SignageDeviceProblem[];
}

export interface SignageScreen {
  id: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  orientation: SignageOrientation;
  tvControl: SignageTvControl;
  rokuIp: string | null;
  rokuSerial: string | null;
  hdmiInput: SignageTvInput | null;
  /** The TV says nothing while it is off, so an unanswered question means off (see `screenTvView`). */
  tvSilentWhenOff: boolean;
  liveInput: SignageTvInput | null;
  liveProPresenterId: string | null;
  liveTimerUuid: string | null;
  liveTimerName: string | null;
  fallbackPlaylistId: string | null;
  /** The mode the TV is set to run at (the Pi forces it at boot). */
  resolution: SignageResolution;
  /** The level the screen plays video sound at (0 to 100), and whether it is muted. */
  volume: number;
  muted: boolean;
  groupIds: string[];
  notes: string;
  enabled: boolean;
  /** Set when a change is waiting to be compiled. */
  manifestDirty: boolean;
  manifestVersion: number | null;
  device: SignageDeviceSummary | null;
  now: SignageNowPlaying | null;
  scheduled: SignageScheduledEntry | null;
  powerNow: "on" | "off" | "unmanaged";
  /** What the Pi last read from the TV itself; null for a screen with no Pi. Filled in by the route, not the compiler. */
  tvReading: { power: "on" | "standby" | "unknown"; at: string | null } | null;
  /** null for a screen with no Pi. Filled in by the route, not the compiler. */
  check: SignageScreenCheck | null;
  /** When the Pi last sent a picture of its TV (see `GET /signage/screens/:id/screenshot`); null = none. Filled in by the route. */
  shotAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- schedules (one-time and repeating), power

const target = {
  targetType: z.enum(SIGNAGE_TARGET_TYPES),
  targetId: uuid.nullable().default(null),
};
const targetRefine = <T extends { targetType?: SignageTargetType; targetId?: string | null }>(v: T) =>
  v.targetType === undefined || (v.targetType === "all") === (v.targetId === null || v.targetId === undefined);
/** A plain string: zod 4 consumes the params object given to refine (it moves `message` out of it), so a shared object loses it. */
const TARGET_MESSAGE = "Pick a screen or a screen group (or 'all screens' with no target)";

/** One-time (two instants), weekly (days of the week) or monthly (e.g. the first and last Saturday). */
export const SIGNAGE_SCHEDULE_KINDS = ["once", "weekly", "monthly"] as const;
export type SignageScheduleKind = (typeof SIGNAGE_SCHEDULE_KINDS)[number];

/** Five levels, stored as 1-5. When two entries would show on the same screen at the same time, the higher one wins. */
export const SIGNAGE_PRIORITIES = [
  { value: 1, label: "Lowest" },
  { value: 2, label: "Low" },
  { value: 3, label: "Normal" },
  { value: 4, label: "High" },
  { value: 5, label: "Highest" },
] as const;
export const SIGNAGE_PRIORITY_DEFAULT = 3;
export function signagePriorityLabel(p: number): string {
  return SIGNAGE_PRIORITIES.find((x) => x.value === p)?.label ?? String(p);
}

/** Which weeks of the month a monthly entry repeats on: 1-4 = first to fourth, -1 = the last. */
export const SIGNAGE_MONTH_WEEKS = [1, 2, 3, 4, -1] as const;
const monthWeeks = z
  .array(z.number().int().refine((w) => (SIGNAGE_MONTH_WEEKS as readonly number[]).includes(w), "Weeks of the month are 1-4, or -1 for the last"))
  .max(5)
  .transform((w) => [...new Set(w)].sort((a, b) => (a === -1 ? 9 : a) - (b === -1 ? 9 : b)));
const instant = z.string().datetime({ offset: true });
const anyWeekdays = z
  .array(z.number().int().min(1).max(7))
  .max(7)
  .transform((d) => [...new Set(d)].sort((a, b) => a - b));

/** One screen (or screen group, or every screen) and the playlist it plays, inside a schedule entry. */
export const signageScheduleItemSchema = z
  .object({
    targetType: z.enum(SIGNAGE_TARGET_TYPES),
    targetId: uuid.nullable().default(null),
    playlistId: uuid,
  })
  .strict()
  .refine(targetRefine, TARGET_MESSAGE);
export type SignageScheduleItemInput = z.infer<typeof signageScheduleItemSchema>;
export interface SignageScheduleItem {
  targetType: SignageTargetType;
  targetId: string | null;
  playlistId: string;
}
/** An entry names at most this many screens and playlists. */
export const SIGNAGE_SCHEDULE_ITEMS_MAX = 60;

/**
 * The fields of a schedule entry (also the MCP tool's input). Which ones matter depends on `kind`: see `signageScheduleProblem`.
 * What plays where is `items` (one or more screen + playlist pairs); `targetType`, `targetId` and `playlistId` together are the
 * one-item short form, kept so a caller written before entries had several items keeps working.
 */
export const signageScheduleShape = {
  name,
  kind: z.enum(SIGNAGE_SCHEDULE_KINDS).default("weekly"),
  items: z.array(signageScheduleItemSchema).min(1).max(SIGNAGE_SCHEDULE_ITEMS_MAX).optional(),
  targetType: z.enum(SIGNAGE_TARGET_TYPES).optional(),
  targetId: uuid.nullable().optional(),
  playlistId: uuid.optional(),
  priority: z.number().int().min(1).max(5).default(SIGNAGE_PRIORITY_DEFAULT),
  /** once: when it starts and ends. */
  startsAt: instant.nullable().default(null),
  endsAt: instant.nullable().default(null),
  /** weekly and monthly: the days (1 = Monday ... 7 = Sunday), the local times, and optionally the first and last day. */
  daysOfWeek: anyWeekdays.default([]),
  monthWeeks: monthWeeks.nullable().default(null),
  startTime: hhmm.nullable().default(null),
  endTime: hhmm.nullable().default(null),
  startDate: dateOnly.nullable().default(null),
  endDate: dateOnly.nullable().default(null),
  forcePowerOn: z.boolean().default(false),
  offAtEnd: z.boolean().default(false),
  enabled: z.boolean().default(true),
};

export const createSignageScheduleSchema = z
  .object(signageScheduleShape)
  .strict()
  .superRefine((v, ctx) => {
    const items = resolveScheduleItems(v);
    const p = typeof items === "string" ? items : signageScheduleProblem({ ...v, items });
    if (p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: p });
  })
  .transform(({ targetType: _t, targetId: _i, playlistId: _p, items: _items, ...rest }, ctx) => {
    const items = resolveScheduleItems({ items: _items, targetType: _t, targetId: _i, playlistId: _p });
    if (typeof items === "string") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: items });
      return z.NEVER;
    }
    return { ...rest, items };
  });
export type CreateSignageScheduleInput = z.infer<typeof createSignageScheduleSchema>;

export const updateSignageScheduleSchema = z
  .object({
    name: name.optional(),
    kind: z.enum(SIGNAGE_SCHEDULE_KINDS).optional(),
    items: z.array(signageScheduleItemSchema).min(1).max(SIGNAGE_SCHEDULE_ITEMS_MAX).optional(),
    targetType: z.enum(SIGNAGE_TARGET_TYPES).optional(),
    targetId: uuid.nullable().optional(),
    playlistId: uuid.optional(),
    priority: z.number().int().min(1).max(5).optional(),
    startsAt: instant.nullable().optional(),
    endsAt: instant.nullable().optional(),
    daysOfWeek: anyWeekdays.optional(),
    monthWeeks: monthWeeks.nullable().optional(),
    startTime: hhmm.nullable().optional(),
    endTime: hhmm.nullable().optional(),
    startDate: dateOnly.nullable().optional(),
    endDate: dateOnly.nullable().optional(),
    forcePowerOn: z.boolean().optional(),
    offAtEnd: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdateSignageScheduleInput = z.infer<typeof updateSignageScheduleSchema>;

/** The fields a schedule entry is judged on (a stored row merged with a PATCH, or a create). */
export interface SignageScheduleRule {
  kind: SignageScheduleKind;
  /** What plays where. A rule with none is judged on its times alone. */
  items?: SignageScheduleItem[];
  startsAt: string | null;
  endsAt: string | null;
  daysOfWeek: number[];
  monthWeeks: number[] | null;
  startTime: string | null;
  endTime: string | null;
  startDate: string | null;
  endDate: string | null;
}

/** A one-time entry may last at most this long (a longer one is a recurring entry or the fallback playlist). */
export const SIGNAGE_ONCE_MAX_DAYS = 366;

/** What is wrong with an entry, in words, or null. */
export function signageScheduleProblem(v: SignageScheduleRule): string | null {
  for (const it of v.items ?? []) if ((it.targetType === "all") !== (it.targetId === null || it.targetId === undefined)) return TARGET_MESSAGE;
  const seen = new Set<string>();
  for (const it of v.items ?? []) {
    const key = `${it.targetType}:${it.targetId ?? ""}`;
    if (seen.has(key)) return "The same screen, screen group or \"all screens\" is listed twice; give each one playlist";
    seen.add(key);
  }
  if (v.kind === "once") {
    if (!v.startsAt || !v.endsAt) return "A one-time entry needs a start and an end date and time";
    const a = Date.parse(v.startsAt);
    const b = Date.parse(v.endsAt);
    if (!(b > a)) return "It ends before it starts";
    if (b - a > SIGNAGE_ONCE_MAX_DAYS * 86_400_000) return `A one-time entry can last at most ${SIGNAGE_ONCE_MAX_DAYS} days; make it repeat instead`;
    return null;
  }
  if (!v.startTime || !v.endTime) return "A repeating entry needs a start and an end time";
  if (v.startTime === v.endTime) return "The start and end times are the same";
  if (!v.daysOfWeek.length) return "Pick at least one day";
  if (v.kind === "monthly" && !v.monthWeeks?.length) return "Pick which weeks of the month (first, second ... last)";
  if (v.startDate && v.endDate && v.startDate > v.endDate) return "The last day is before the first day";
  return null;
}

/** The entry with the fields its kind does not use cleared, as it is stored. */
export function normaliseSignageSchedule<T extends SignageScheduleRule>(v: T): T {
  const items = v.items?.map((it) => ({ ...it, targetId: it.targetType === "all" ? null : it.targetId }));
  const withItems = items ? { items } : {};
  if (v.kind === "once") return { ...v, ...withItems, daysOfWeek: [], monthWeeks: null, startTime: null, endTime: null, startDate: null, endDate: null };
  return { ...v, ...withItems, startsAt: null, endsAt: null, monthWeeks: v.kind === "monthly" ? v.monthWeeks : null };
}

/**
 * The items of an entry as sent: `items`, or the one-item short form (`targetType` + `playlistId`). A sentence says what is
 * missing. An entry always has at least one.
 */
export function resolveScheduleItems(v: { items?: SignageScheduleItemInput[]; targetType?: SignageTargetType; targetId?: string | null; playlistId?: string }): SignageScheduleItem[] | string {
  if (v.items) {
    if (v.targetType !== undefined || v.targetId !== undefined || v.playlistId !== undefined) return "Send either items or targetType, targetId and playlistId, not both";
    return v.items.map((it) => ({ targetType: it.targetType, targetId: it.targetType === "all" ? null : it.targetId, playlistId: it.playlistId }));
  }
  if (v.targetType === undefined || v.playlistId === undefined) return "Pick at least one screen (or screen group, or all screens) and a playlist for it";
  const targetId = v.targetId ?? null;
  if ((v.targetType === "all") !== (targetId === null)) return TARGET_MESSAGE;
  return [{ targetType: v.targetType, targetId, playlistId: v.playlistId }];
}

/** The one-line name of an entry's screens for lists: "Lobby TV #1", "Lobby TV #1 and 2 more", "All screens". */
export function scheduleItemsSummary(items: Array<{ targetName: string }>): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0]!.targetName;
  return `${items[0]!.targetName} and ${items.length - 1} more`;
}

export interface SignageScheduleItemView extends SignageScheduleItem {
  targetName: string;
  playlistName: string;
}

/**
 * `items` is what plays where. `targetType`, `targetId`, `targetName`, `playlistId` and `playlistName` are the first item's,
 * for a reader written when an entry had one.
 */
export interface SignageSchedule extends Omit<SignageScheduleRule, "items"> {
  id: string;
  name: string;
  items: SignageScheduleItemView[];
  targetType: SignageTargetType;
  targetId: string | null;
  targetName: string;
  playlistId: string;
  playlistName: string;
  /** 1 (lowest) to 5 (highest). */
  priority: number;
  forcePowerOn: boolean;
  offAtEnd: boolean;
  enabled: boolean;
  /** One-time entries: by the clock. Repeating ones: "ended" once their last day has passed, otherwise null. */
  state: "upcoming" | "active" | "ended" | null;
  createdAt: string;
}

export const createSignagePowerScheduleSchema = z
  .object({
    name,
    ...target,
    daysOfWeek: weekdays,
    onTime: hhmm,
    offTime: hhmm,
    startDate: dateOnly.nullable().default(null),
    endDate: dateOnly.nullable().default(null),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine(targetRefine, { message: TARGET_MESSAGE })
  .refine((s) => s.onTime !== s.offTime, { message: "The on and off times are the same" });
export type CreateSignagePowerScheduleInput = z.infer<typeof createSignagePowerScheduleSchema>;

export const updateSignagePowerScheduleSchema = z
  .object({
    name: name.optional(),
    targetType: z.enum(SIGNAGE_TARGET_TYPES).optional(),
    targetId: uuid.nullable().optional(),
    daysOfWeek: weekdays.optional(),
    onTime: hhmm.optional(),
    offTime: hhmm.optional(),
    startDate: dateOnly.nullable().optional(),
    endDate: dateOnly.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdateSignagePowerScheduleInput = z.infer<typeof updateSignagePowerScheduleSchema>;

export interface SignagePowerSchedule {
  id: string;
  name: string;
  targetType: SignageTargetType;
  targetId: string | null;
  targetName: string;
  daysOfWeek: number[];
  onTime: string;
  offTime: string;
  startDate: string | null;
  endDate: string | null;
  enabled: boolean;
}

/** Re-check a create/update after merging it with the stored row (a PATCH may move only one end of a range). */
export function signageRangeProblem(v: { startTime?: string; endTime?: string; startDate?: string | null; endDate?: string | null; startsAt?: string; endsAt?: string; onTime?: string; offTime?: string; targetType?: string; targetId?: string | null }): string | null {
  if (v.startTime !== undefined && v.startTime === v.endTime) return "The start and end times are the same";
  if (v.onTime !== undefined && v.onTime === v.offTime) return "The on and off times are the same";
  if (v.startDate && v.endDate && v.startDate > v.endDate) return "The last day is before the first day";
  if (v.startsAt && v.endsAt && Date.parse(v.endsAt) <= Date.parse(v.startsAt)) return "The event ends before it starts";
  if (v.targetType !== undefined && (v.targetType === "all") !== (v.targetId === null || v.targetId === undefined)) return TARGET_MESSAGE;
  return null;
}

// ---------------------------------------------------------------- devices

/** `resetting`: Forget started the reset and the dashboard is waiting to see it finish (the row goes once it has). */
export const SIGNAGE_DEVICE_STATUSES = ["setting_up", "active", "failed", "disabled", "resetting"] as const;
export type SignageDeviceStatus = (typeof SIGNAGE_DEVICE_STATUSES)[number];

/** What `signage-ctl status` reports (all optional: an older agent may leave some out). */
export const signagePiStatusSchema = z
  .object({
    agentVersion: z.string().max(40).optional(),
    osVersion: z.string().max(120).optional(),
    model: z.string().max(120).optional(),
    serial: z.string().max(40).optional(),
    hostname: z.string().max(120).optional(),
    uptimeS: z.number().optional(),
    cpuTempC: z.number().nullable().optional(),
    cpuPct: z.number().min(0).max(100).nullable().optional(),
    throttled: z.string().max(20).nullable().optional(),
    underVoltage: z.boolean().optional(),
    diskFreeMb: z.number().nullable().optional(),
    diskTotalMb: z.number().nullable().optional(),
    memFreeMb: z.number().nullable().optional(),
    wifiSsid: z.string().max(64).nullable().optional(),
    wifiRssiDbm: z.number().nullable().optional(),
    wifiBand: z.string().max(10).nullable().optional(),
    clockSynced: z.boolean().optional(),
    clock: z.string().max(40).optional(),
    /** Seconds the Pi's clock is ahead of the dashboard's (negative: behind). Measured by the dashboard, not sent by the Pi. */
    clockSkewS: z.number().nullable().optional(),
    manifestVersion: z.number().int().nullable().optional(),
    manifestStaged: z.number().int().nullable().optional(),
    missingMedia: z.number().int().optional(),
    nowPlaying: z.object({ playlist: z.string().max(80).nullable(), media: z.string().max(80).nullable(), source: z.string().max(80).nullable() }).partial().nullable().optional(),
    playerRunning: z.boolean().optional(),
    tvPower: z.enum(["on", "standby", "unknown"]).optional(),
    tvInput: z.string().max(40).nullable().optional(),
    tvError: z.string().max(300).nullable().optional(),
    /** A schedule started and the TV did not report "on" after two tries (agent 1.2.8). */
    tvOnFailed: z.boolean().optional(),
    roku: z.object({ ip: z.string().max(45), serial: z.string().max(40).nullable().optional(), model: z.string().max(80).nullable().optional() }).nullable().optional(),
    displayMode: z.string().max(40).nullable().optional(),
    /** The size the player is really drawing at ("1920x1080", from mpv), as opposed to the first mode the TV lists. */
    outputMode: z.string().max(20).nullable().optional(),
    osUpdatesPending: z.number().int().nullable().optional(),
    osUpdateState: z.string().max(200).nullable().optional(),
    settingsHash: z.string().max(80).nullable().optional(),
    /** What the Pi says differs between the settings it was given and what is live (sshd, the read-only root). */
    settingsDrift: z.array(z.string().max(200)).max(20).optional(),
    identifyUntil: z.string().max(40).nullable().optional(),
    lastError: z.string().max(500).nullable().optional(),
  })
  .passthrough();
export type SignagePiStatus = z.infer<typeof signagePiStatusSchema>;

export interface SignageDeviceSummary {
  id: string;
  name: string;
  ip: string;
  status: SignageDeviceStatus;
  online: boolean;
  lastSeenAt: string | null;
}

export interface SignageDeviceProblem {
  code: string;
  severity: "critical" | "warning" | "info";
  message: string;
}

/** What a Pi is showing, in words: the Pi only reports ids and a file hash, the dashboard looks the names up. */
export interface SignageDevicePlaying {
  /** `playlist`: a scheduled entry's playlist, `fallback`: the screen's fallback playlist, `logo`: the church logo slide (nothing to play). */
  kind: "playlist" | "fallback" | "logo";
  /** null with `playlistName`: the logo slide, or a playlist that no longer exists. */
  playlistId: string | null;
  playlistName: string | null;
  mediaName: string | null;
  /** The schedule entry's name when the playlist came from one. */
  entryName: string | null;
}

export interface SignageDevice {
  id: string;
  name: string;
  screenId: string | null;
  screenName: string | null;
  ip: string;
  sshPort: number;
  hostKey: string | null;
  loginUser: string | null;
  keyGeneration: number | null;
  serial: string | null;
  model: string | null;
  osRelease: string | null;
  macWlan: string | null;
  macEth: string | null;
  agentVersion: string | null;
  status: SignageDeviceStatus;
  enabled: boolean;
  online: boolean;
  lastSeenAt: string | null;
  lastError: string | null;
  manifestVersionApplied: number | null;
  manifestVersionWanted: number | null;
  settingsApplied: boolean;
  latest: SignagePiStatus | null;
  /** What the Pi is showing now, named; null while it has reported nothing or its player is not running. */
  playing: SignageDevicePlaying | null;
  /** When the stored picture of the screen was taken; null when there is none. */
  shotAt: string | null;
  problems: SignageDeviceProblem[];
  /** A schedule entry is running or the TV should be on, so the screen check applies (docs/signage.md "Screen checks"). */
  checking: boolean;
  /** While the screen is still settling after a start or a content change, when its grace period ends; else null. */
  settlesAt: string | null;
  identifyCode: string | null;
  identifyUntil: string | null;
  createdAt: string;
}

export const addSignageIpsSchema = z
  .object({ ips: z.array(z.string().ipv4()).min(1).max(64) })
  .strict();

export const signageDiscoverySubnetSchema = z
  .object({
    cidr: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}\/(2[2-9]|3[0-2])$/, "Use a subnet like 10.20.30.0/24 (a /22 at most)"),
    continuous: z.boolean().default(false),
    intervalMin: z.number().int().min(15).max(24 * 60).default(60),
    label: z.string().trim().max(120).default(""),
  })
  .strict();
export type SignageDiscoverySubnetInput = z.infer<typeof signageDiscoverySubnetSchema>;
export const updateSignageDiscoverySubnetSchema = z
  .object({ continuous: z.boolean().optional(), intervalMin: z.number().int().min(15).max(24 * 60).optional(), label: z.string().trim().max(120).optional() })
  .strict();

export interface SignageDiscoverySubnet {
  id: string;
  cidr: string;
  label: string;
  continuous: boolean;
  intervalMin: number;
  lastRunAt: string | null;
  lastFound: number | null;
  running: boolean;
}

export const SIGNAGE_EVIDENCE = ["pi_mac", "name", "setup_banner", "ssh_debian", "ssh_other"] as const;
export type SignageEvidence = (typeof SIGNAGE_EVIDENCE)[number];

export interface SignageFoundPi {
  id: string;
  ip: string;
  hostKey: string | null;
  banner: string | null;
  evidence: SignageEvidence;
  evidenceText: string;
  mac: string | null;
  name: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  isNew: boolean;
  dismissed: boolean;
  /** An adopted device already has this host key (it moved address). */
  knownDeviceId: string | null;
}

export const signageSetupSchema = z
  .object({
    foundId: uuid.optional(),
    deviceId: uuid.optional(),
    name: name.optional(),
    screenId: uuid.nullable().optional(),
    newScreenName: z.string().trim().min(1).max(120).optional(),
    /** Only when the saved setup login is not the one for this Pi. Never stored. */
    username: z.string().trim().min(1).max(64).regex(/^[a-z_][a-z0-9_-]*$/, "Not a Linux user name").optional(),
    password: z.string().min(1).max(200).optional(),
    sudoPassword: z.string().min(1).max(200).optional(),
  })
  .strict()
  .refine((s) => !!s.foundId !== !!s.deviceId, { message: "Adopt either a found Pi or an existing device" });
export type SignageSetupInput = z.infer<typeof signageSetupSchema>;

export const signageShowCodeSchema = z
  .object({ username: z.string().trim().min(1).max(64).optional(), password: z.string().min(1).max(200).optional() })
  .strict();

/** "Show a code" is taken off the screen again when its window closes. `vt` is the text console the Pi was on before the code
 * switched a desktop Pi to console 1 (answered by show-code), so the screen can be switched back. */
export const signageClearCodeSchema = z
  .object({ username: z.string().trim().min(1).max(64).optional(), password: z.string().min(1).max(200).optional(), vt: z.number().int().min(1).max(63).optional() })
  .strict();

export const signageIdentifySchema = z
  .object({
    deviceIds: z.array(uuid).max(200).optional(),
    all: z.boolean().optional(),
    seconds: z.number().int().min(SIGNAGE_LIMITS.identifyMinSec).max(SIGNAGE_LIMITS.identifyMaxSec).default(SIGNAGE_LIMITS.identifyDefaultSec),
  })
  .strict()
  .refine((s) => s.all === true || (s.deviceIds?.length ?? 0) > 0, { message: "Pick at least one device" });
export type SignageIdentifyInput = z.infer<typeof signageIdentifySchema>;

export interface SignageIdentifyResult {
  until: string;
  devices: Array<{ deviceId: string; name: string; ip: string; code: string | null; error: string | null }>;
}

export const updateSignageDeviceSchema = z
  .object({ name: name.optional(), screenId: uuid.nullable().optional(), enabled: z.boolean().optional() })
  .strict();

export const SIGNAGE_COMMANDS = ["sync_now", "restart_player", "restart_agent", "reboot", "tv_power", "tv_input", "tv_state", "diag", "os_update", "agent_update"] as const;
export type SignageCommand = (typeof SIGNAGE_COMMANDS)[number];
export const signageCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sync_now") }).strict(),
  z.object({ type: z.literal("restart_player") }).strict(),
  z.object({ type: z.literal("restart_agent") }).strict(),
  z.object({ type: z.literal("reboot") }).strict(),
  z.object({ type: z.literal("tv_power"), state: z.enum(["on", "off"]) }).strict(),
  z.object({ type: z.literal("tv_input"), input: z.enum(SIGNAGE_TV_INPUTS) }).strict(),
  z.object({ type: z.literal("tv_state") }).strict(),
  z.object({ type: z.literal("diag") }).strict(),
  z.object({ type: z.literal("os_update") }).strict(),
  z.object({ type: z.literal("agent_update") }).strict(),
]);
export type SignageCommandInput = z.infer<typeof signageCommandSchema>;

export interface SignageCommandResult {
  ok: boolean;
  message: string;
  via: "pi" | "roku" | null;
  output?: unknown;
}

export const signageScreenTvSchema = z
  .object({ action: z.enum(["on", "off", "input", "state"]), input: z.enum(SIGNAGE_TV_INPUTS).optional() })
  .strict()
  .refine((t) => t.action !== "input" || !!t.input, { message: "Pick an input" });

export const signagePowerAllSchema = z.object({ state: z.enum(["on", "off"]), groupId: uuid.nullable().default(null) }).strict();

export const SIGNAGE_RUN_KINDS = ["setup", "apply", "os_update", "agent_update", "show_code", "forget"] as const;
export type SignageRunKind = (typeof SIGNAGE_RUN_KINDS)[number];
export const SIGNAGE_RUN_STATUSES = ["queued", "running", "succeeded", "failed", "needs_sudo"] as const;
export type SignageRunStatus = (typeof SIGNAGE_RUN_STATUSES)[number];

export interface SignageSetupRun {
  id: string;
  deviceId: string | null;
  deviceName: string | null;
  ip: string;
  kind: SignageRunKind;
  status: SignageRunStatus;
  step: string | null;
  output: string;
  error: string | null;
  startedBy: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SignageAgentRelease {
  id: string;
  version: string;
  sha256: string;
  sizeBytes: number;
  notes: string;
  isCurrent: boolean;
  builtIn: boolean;
  createdAt: string;
  devices: number;
}

export const signageReleaseSchema = z.object({ notes: z.string().trim().max(2000).default("") }).strict();

export interface SignageKeyInfo {
  generation: number;
  publicKey: string;
  fingerprint: string;
  devicesOnOldKey: number;
}

/** A timeline entry as the UI draws it (the manifest's own entries plus names). */
export interface SignageTimelineEntry {
  start: string;
  end: string;
  playlistId: string | null;
  playlistName: string | null;
  source: string;
  sourceName: string;
}

export interface SignagePreview {
  at: string;
  playlistId: string | null;
  playlistName: string | null;
  source: string;
  why: string;
  candidates: Array<{ source: string; name: string; playlistName: string; won: boolean; note: string | null }>;
  items: Array<{ mediaId: string; name: string; kind: SignageMediaKind; seconds: number }>;
  power: "on" | "off" | "unmanaged";
}
