import { z } from "zod";
import { contactHostProblem } from "./contact-host";

/** Several ProPresenter computers can be set up (docs/propresenter.md). */
export const PROPRESENTER_MAX_MACHINES = 20;
export const PROPRESENTER_DEFAULT_PORT = 1025;
/** Stands in for a stored password: sent back unchanged, it keeps the stored one. */
export const PROPRESENTER_SAVED = "[saved]";

/** Why this is not a plain host name or address the dashboard may connect to; null = fine. */
export function proPresenterHostProblem(host: string): string | null {
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host.trim())) return "Enter just the host name or address, without a scheme, port or path.";
  return contactHostProblem(host, { allowShortNames: true });
}

const machineName = z.string().trim().min(1, "Enter a name.").max(80);
const machineHost = z
  .string()
  .trim()
  .superRefine((v, ctx) => {
    const problem = proPresenterHostProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
const machinePort = z.number().int().min(1, "Enter a port from 1 to 65535.").max(65535, "Enter a port from 1 to 65535.");
/** "" = no password, "[saved]" = keep the stored one. */
const machinePassword = z.string().max(256);

export const createProPresenterSchema = z
  .object({ name: machineName, host: machineHost, port: machinePort.default(PROPRESENTER_DEFAULT_PORT), password: machinePassword.default(""), locationId: z.string().uuid().nullable().default(null) })
  .strict();
export type CreateProPresenterInput = z.infer<typeof createProPresenterSchema>;

export const updateProPresenterSchema = z
  .object({ name: machineName.optional(), host: machineHost.optional(), port: machinePort.optional(), password: machinePassword.optional(), locationId: z.string().uuid().nullable().optional() })
  .strict();
export type UpdateProPresenterInput = z.infer<typeof updateProPresenterSchema>;

/** The form's "Test connection": `id` = the entry being edited, whose stored password "[saved]" stands for. */
export const testProPresenterSchema = z.object({ id: z.string().uuid().optional(), host: z.string().max(255), port: machinePort.default(PROPRESENTER_DEFAULT_PORT), password: machinePassword.default("") }).strict();
export type TestProPresenterInput = z.infer<typeof testProPresenterSchema>;

/** One ProPresenter computer. The address is only in the answer to a ProPresenter admin (null for anyone else). */
export interface ProPresenterMachineInfo {
  id: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  host: string | null;
  port: number | null;
  /** "[saved]" when one is stored; never the password. */
  password: string | null;
}

export interface ProPresenterHealth {
  configured: boolean;
  /** Every one of them answers. */
  reachable: boolean;
  /** The first problem, with the computer's name when there are several. */
  error: string | null;
  machines: Array<{ id: string; name: string; reachable: boolean; error: string | null }>;
}

/** One slide as it can be shown: `index` is the cue number ProPresenter takes in its thumbnail and trigger addresses. */
export interface ProPresenterCue {
  index: number;
  /** The number of its picture, which can differ from `index`; null = no picture. */
  thumbnail: number | null;
  group: string;
  /** "#rrggbb", or null when the group has no color. */
  color: string | null;
  /** True for the first slide of each run of a group. */
  groupStart: boolean;
  text: string;
  label: string;
  enabled: boolean;
}

export interface ProPresenterDeck {
  uuid: string;
  name: string;
  /** The arrangement the cues follow; null = the presentation's own order. */
  arrangement: string | null;
  cues: ProPresenterCue[];
  /** The playlist it is playing from, or null (opened from a library). Slides are not clickable while it is set. */
  playlist: string | null;
  /** Changes when the slides or their order do: part of each picture's address, and sent back with a click. */
  version: string;
}

/** Where the presentation stands (/v1/presentation/slide_index). */
export interface ProPresenterPosition {
  configured: boolean;
  reachable: boolean;
  error: string | null;
  presentationUuid: string | null;
  index: number | null;
  /** How many cues ProPresenter counts. The deck must agree before a click can be trusted. */
  totalCues: number | null;
}

export const PROPRESENTER_MAX_CUES = 1000;
export const PROPRESENTER_UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

function hex(c: unknown): string | null {
  const v = c as { red?: unknown; green?: unknown; blue?: unknown } | null | undefined;
  if (!v || typeof v.red !== "number" || typeof v.green !== "number" || typeof v.blue !== "number") return null;
  return `#${[v.red, v.green, v.blue].map((n) => Math.round(Math.min(1, Math.max(0, n as number)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The slides of the active presentation in the order ProPresenter is playing them, or null when nothing is active. `active`,
 * `slideIndex` and `playlist` are the answers of /v1/presentation/active, /v1/presentation/slide_index and /v1/playlist/active.
 *
 * ProPresenter lists each group once and the cue numbers follow an ARRANGEMENT, which repeats and reorders groups. Which one
 * (checked against 21.4.2): a playlist item may play another arrangement than the presentation's `current_arrangement`, and
 * that one may be listed with no groups (= the presentation's own order). So the candidates are the playlist item's, the
 * presentation's and its own order; the first with as many cues as ProPresenter counts wins. `total_cues` of
 * /v1/presentation/active is not that count. Thumbnails are numbered by the presentation's arrangement, not the playlist's.
 */
export function propresenterDeck(active: unknown, slideIndex?: unknown, playlist?: unknown): ProPresenterDeck | null {
  type Slide = { text?: unknown; label?: unknown; enabled?: unknown };
  type Group = { uuid?: unknown; name?: unknown; color?: unknown; slides?: Slide[] };
  type Arrangement = { id?: { uuid?: unknown; name?: unknown }; groups?: unknown[] };
  const p = (active as { presentation?: { id?: { uuid?: unknown; name?: unknown }; groups?: Group[]; arrangements?: Arrangement[]; current_arrangement?: unknown } | null } | null)?.presentation;
  const uuid = p?.id?.uuid;
  if (!p || typeof uuid !== "string" || !Array.isArray(p.groups)) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const byId = new Map(p.groups.map((g) => [g.uuid, g]));
  const ordered = (id: unknown) => {
    const a = id ? p.arrangements?.find((x) => x.id?.uuid === id) : undefined;
    const groups = (a?.groups ?? []).map((x) => byId.get(typeof x === "string" ? x : (x as { uuid?: unknown })?.uuid)).filter((g): g is Group => !!g);
    return groups.length ? { name: str(a?.id?.name) || null, groups } : null;
  };
  const slidesOf = (groups: Group[]) => groups.flatMap((g) => (g.slides ?? []).map((slide, i) => ({ g, slide, i })));
  const own = { name: null, groups: p.groups };
  const current = ordered(p.current_arrangement);
  const playing = (playlist as { presentation?: { playlist?: { name?: unknown } | null; playlist_item?: { presentation_info?: { presentation_uuid?: unknown; arrangement_uuid?: unknown } | null } | null } | null } | null)?.presentation;
  const item = playing?.playlist_item?.presentation_info;
  const candidates = [item?.presentation_uuid === uuid ? ordered(item?.arrangement_uuid) : null, current, own].filter((c): c is NonNullable<typeof c> => !!c);
  const position = propresenterSlideIndex(slideIndex);
  const counted = position.presentationUuid === uuid ? position.totalCues : null;
  const chosen = candidates.find((c) => slidesOf(c.groups).length === counted) ?? candidates[0]!;

  const pictures = new Map<Slide, number>();
  slidesOf((current ?? own).groups).forEach(({ slide }, n) => {
    if (!pictures.has(slide)) pictures.set(slide, n);
  });
  const cues: ProPresenterCue[] = slidesOf(chosen.groups)
    .slice(0, PROPRESENTER_MAX_CUES)
    .map(({ g, slide, i }, index) => ({
      index,
      thumbnail: pictures.get(slide) ?? null,
      group: str(g.name),
      color: hex(g.color),
      groupStart: i === 0,
      text: str(slide.text),
      label: str(slide.label),
      enabled: slide.enabled !== false,
    }));
  const sig = cues.map((c) => `${c.thumbnail}\u0001${c.group}\u0001${c.label}\u0001${c.text}`).join("\u0002");
  let h = 5381;
  for (let i = 0; i < sig.length; i++) h = ((h << 5) + h + sig.charCodeAt(i)) | 0;
  return { uuid, name: str(p.id?.name), arrangement: chosen.name, playlist: playing?.playlist ? str(playing.playlist.name) || "(unnamed)" : null, cues, version: (h >>> 0).toString(36) };
}

/** Reads /v1/presentation/slide_index. All null when nothing is active. */
export function propresenterSlideIndex(body: unknown): { presentationUuid: string | null; index: number | null; totalCues: number | null } {
  const p = (body as { presentation_index?: { index?: unknown; total_cues?: unknown; presentation_id?: { uuid?: unknown } } | null } | null)?.presentation_index;
  const num = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
  const uuid = p?.presentation_id?.uuid;
  return { presentationUuid: typeof uuid === "string" && uuid ? uuid : null, index: num(p?.index), totalCues: num(p?.total_cues) };
}

export const propresenterTriggerSchema = z
  .object({ uuid: z.string().regex(PROPRESENTER_UUID), index: z.number().int().min(0).max(PROPRESENTER_MAX_CUES - 1), version: z.string().min(1).max(16) })
  .strict();

// ---------------------------------------------------------------------------------------------------------------------
// Playlists (read only). Shapes follow ProPresenter's published API (openapi.propresenter.com: /v1/playlists, /v1/playlist/{id},
// /v1/playlist/active); they were NOT captured from a running ProPresenter, so every reader is tolerant: a field it does not
// find is left out, never guessed.
// ---------------------------------------------------------------------------------------------------------------------

/** A playlist (or a folder of them) as the picker lists it. */
export interface ProPresenterPlaylistNode {
  uuid: string;
  name: string;
  /** A folder holds more playlists and has no items of its own. */
  folder: boolean;
  children: ProPresenterPlaylistNode[];
}

export type ProPresenterItemKind = "presentation" | "header" | "media" | "audio" | "placeholder" | "other";

export interface ProPresenterPlaylistItem {
  index: number;
  uuid: string;
  name: string;
  kind: ProPresenterItemKind;
  hidden: boolean;
  /** A header's color "#rrggbb". */
  color: string | null;
  /** Set for a presentation: which one, and the arrangement THIS item plays (null = the presentation's own). */
  presentationUuid: string | null;
  arrangementUuid: string | null;
  arrangementName: string | null;
  /** The item's own length, for media and audio (seconds), when ProPresenter says. */
  duration: number | null;
}

export interface ProPresenterPlaylist {
  uuid: string;
  name: string;
  items: ProPresenterPlaylistItem[];
}

/** What is playing now: which playlist, which item. Null parts mean ProPresenter is not playing from a playlist. */
export interface ProPresenterActivePlaylist {
  configured: boolean;
  reachable: boolean;
  playlistUuid: string | null;
  itemUuid: string | null;
  itemIndex: number | null;
}

const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const idOf = (v: unknown): { uuid: string; name: string; index: number | null } | null => {
  const id = asObj(asObj(v)?.id) ?? asObj(v);
  if (!id || typeof id.uuid !== "string" || !id.uuid) return null;
  return { uuid: id.uuid, name: typeof id.name === "string" ? id.name : "", index: typeof id.index === "number" && Number.isInteger(id.index) && id.index >= 0 ? id.index : null };
};

/** /v1/playlists: folders may nest. Depth and count are capped (a hostile or broken answer cannot make a huge tree). */
export function propresenterPlaylists(body: unknown, depth = 0): ProPresenterPlaylistNode[] {
  if (!Array.isArray(body) || depth > 6) return [];
  const out: ProPresenterPlaylistNode[] = [];
  for (const raw of body.slice(0, 500)) {
    const id = idOf(raw);
    if (!id) continue;
    const o = asObj(raw)!;
    const children = propresenterPlaylists(o.children, depth + 1);
    const kind = String(o.field_type ?? o.type ?? "").toLowerCase();
    out.push({ uuid: id.uuid, name: id.name || "(unnamed)", folder: kind === "group" || kind === "folder" || (Array.isArray(o.children) && kind !== "playlist"), children });
  }
  return out;
}

/** Every real playlist in the tree, depth first, with the folder path in front of its name. */
export function flattenPlaylists(nodes: ProPresenterPlaylistNode[], path = ""): Array<{ uuid: string; name: string }> {
  return nodes.flatMap((n) => (n.folder ? flattenPlaylists(n.children, `${path}${n.name} / `) : [{ uuid: n.uuid, name: `${path}${n.name}` }]));
}

const KINDS: Record<string, ProPresenterItemKind> = { presentation: "presentation", header: "header", media: "media", video: "media", image: "media", audio: "audio", placeholder: "placeholder" };

/** /v1/playlist/{id}: the items in order. */
export function propresenterPlaylist(body: unknown): ProPresenterPlaylist | null {
  const o = asObj(body);
  const id = idOf(o);
  if (!o || !id || !Array.isArray(o.items)) return null;
  const items: ProPresenterPlaylistItem[] = [];
  for (const raw of o.items.slice(0, 1000)) {
    const it = idOf(raw);
    if (!it) continue;
    const r = asObj(raw)!;
    const info = asObj(r.presentation_info);
    const kind = KINDS[String(r.type ?? "").toLowerCase()] ?? "other";
    items.push({
      index: it.index ?? items.length,
      uuid: it.uuid,
      name: it.name || "(unnamed)",
      kind,
      hidden: r.is_hidden === true,
      color: kind === "header" ? hex(r.header_color) : null,
      presentationUuid: kind === "presentation" && typeof info?.presentation_uuid === "string" && PROPRESENTER_UUID.test(info.presentation_uuid) ? info.presentation_uuid : null,
      arrangementUuid: typeof info?.arrangement_uuid === "string" && info.arrangement_uuid ? info.arrangement_uuid : null,
      arrangementName: typeof info?.arrangement_name === "string" && info.arrangement_name ? info.arrangement_name : null,
      duration: typeof r.duration === "number" && r.duration >= 0 ? r.duration : null,
    });
  }
  return { uuid: id.uuid, name: id.name || "(unnamed)", items };
}

/** /v1/playlist/active: where the playing presentation sits in its playlist. */
export function propresenterActivePlaylist(body: unknown): Pick<ProPresenterActivePlaylist, "playlistUuid" | "itemUuid" | "itemIndex"> {
  const p = asObj(asObj(body)?.presentation);
  const pl = idOf(p?.playlist);
  const item = idOf(p?.playlist_item);
  return { playlistUuid: pl?.uuid ?? null, itemUuid: item?.uuid ?? null, itemIndex: item?.index ?? null };
}

/**
 * The slides of a playlist item's presentation (answer of /v1/presentation/{uuid}) in the arrangement the ITEM plays. `item` is
 * the playlist item. Reuses `propresenterDeck`, so the cue order and picture numbers follow the same rules; it cannot check the
 * count against ProPresenter (only the active presentation has one), so it is for looking, never for clicking.
 */
export function propresenterItemDeck(presentation: unknown, item: Pick<ProPresenterPlaylistItem, "presentationUuid" | "arrangementUuid">, playlistName: string): ProPresenterDeck | null {
  return propresenterDeck(presentation, undefined, {
    presentation: { playlist: { name: playlistName }, playlist_item: { presentation_info: { presentation_uuid: item.presentationUuid, arrangement_uuid: item.arrangementUuid } } },
  });
}
