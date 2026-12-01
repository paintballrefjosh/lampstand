import { z } from "zod";

/** One slide as it can be shown: `index` is the cue number ProPresenter takes in its thumbnail and trigger addresses. */
export interface ProPresenterCue {
  index: number;
  /** The number of its picture, which can differ from `index`; null = no picture. */
  thumbnail: number | null;
  group: string;
  /** "#rrggbb", or null when the group has no colour. */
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
