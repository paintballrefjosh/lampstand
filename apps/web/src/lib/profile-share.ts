import {
  SWITCH_MODEL_SIDES,
  SWITCH_MODEL_IMAGE_TYPES,
  PROFILE_BUNDLE_FORMAT,
  PROFILE_BUNDLE_VERSION,
  profileBundleSchema,
  type BundledProfile,
  type ProfileBundle,
  type SwitchModel,
  type SwitchModelSide,
} from "@lampstand/shared";

/**
 * Sharing device profiles between installs: a profile (and the add-on modules it places) is written to one JSON file
 * with its pictures embedded, and read back by creating new profiles through the ordinary routes. Ids are never
 * shared: a module placement points at a module by its key inside the file, and import makes fresh ids.
 */
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;

/** The profiles to write: the chosen ones plus every module they place, each once. */
export function withModules(chosen: SwitchModel[], all: SwitchModel[]): SwitchModel[] {
  const byId = new Map(all.map((m) => [m.id, m]));
  const out = new Map<string, SwitchModel>();
  for (const m of chosen) {
    out.set(m.id, m);
    for (const p of m.modules) {
      const mod = byId.get(p.moduleId);
      if (mod) out.set(mod.id, mod);
    }
  }
  return [...out.values()];
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function fetchImage(m: SwitchModel, side: SwitchModelSide): Promise<BundledProfile["front"]> {
  const id = side === "front" ? m.frontImageId : m.backImageId;
  if (!id) return null;
  const r = await fetch(`/api/switch-models/${m.id}/images/${side}?v=${id}`, { credentials: "same-origin" });
  if (!r.ok) throw new Error(`The ${side} picture of ${m.name} could not be read (${r.status}).`);
  const type = (r.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (!(SWITCH_MODEL_IMAGE_TYPES as readonly string[]).includes(type)) throw new Error(`The ${side} picture of ${m.name} is not a PNG, JPEG or WebP file.`);
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  return { filename: `${side}.${ext}`, type: type as (typeof SWITCH_MODEL_IMAGE_TYPES)[number], data: toBase64(new Uint8Array(await r.arrayBuffer())) };
}

export async function buildBundle(chosen: SwitchModel[], all: SwitchModel[], onStep?: (text: string) => void): Promise<ProfileBundle> {
  const list = withModules(chosen, all);
  const keyOf = new Map(list.map((m, i) => [m.id, `p${i + 1}`]));
  const profiles: BundledProfile[] = [];
  for (const m of list) {
    onStep?.(`Reading ${m.name}`);
    profiles.push({
      key: keyOf.get(m.id)!,
      name: m.name,
      kind: m.kind,
      match: m.match,
      portSide: m.portSide,
      ports: m.ports,
      modules: m.modules.flatMap((p) => {
        const k = keyOf.get(p.moduleId);
        return k ? [{ id: p.id, moduleKey: k, x: p.x, y: p.y, w: p.w, h: p.h }] : [];
      }),
      front: await fetchImage(m, "front"),
      back: await fetchImage(m, "back"),
    });
  }
  return { format: PROFILE_BUNDLE_FORMAT, version: PROFILE_BUNDLE_VERSION, exportedAt: new Date().toISOString(), profiles };
}

/** Reads a file's text; throws a sentence the admin can act on. */
export function parseBundle(text: string): ProfileBundle {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("This is not a device profile file (it is not JSON).");
  }
  const r = profileBundleSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new Error(`This is not a device profile file this version can read: ${first ? `${first.path.join(".") || "file"}: ${first.message}` : "unknown problem"}.`);
  }
  const keys = new Set(r.data.profiles.map((p) => p.key));
  if (keys.size !== r.data.profiles.length) throw new Error("The file lists two profiles with the same key.");
  const kinds = new Map(r.data.profiles.map((p) => [p.key, p.kind]));
  for (const p of r.data.profiles) {
    if (p.kind === "module" && p.modules.length) throw new Error(`${p.name} is a module and cannot hold modules.`);
    for (const m of p.modules) if (kinds.get(m.moduleKey) !== "module") throw new Error(`${p.name} places a module that is not in the file.`);
  }
  return r.data;
}

/** A name not in `taken` (any case): the name itself, else "Name (2)", "Name (3)" ... */
export function freeName(name: string, taken: Set<string>): string {
  const lower = (s: string) => s.toLowerCase();
  if (!taken.has(lower(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = name.slice(0, 80 - suffix.length) + suffix;
    if (!taken.has(lower(candidate))) return candidate;
  }
}

function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const s = atob(data);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function failure(r: Response): Promise<string> {
  const body = (await r.json().catch(() => ({}))) as { message?: unknown };
  return typeof body.message === "string" ? body.message : `Failed (${r.status})`;
}

async function send(url: string, method: string, body: unknown): Promise<SwitchModel> {
  const r = await fetch(url, { method, credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await failure(r));
  return (await r.json()) as SwitchModel;
}

export interface ImportResult {
  created: { id: string; name: string; renamedFrom?: string }[];
}

/**
 * Creates every profile in the file as a new one (a name already in use gets " (2)"; nothing existing is changed).
 * Modules go first so a profile can place them. A failure stops the import and says what was made before it.
 */
export async function importBundle(bundle: ProfileBundle, existingNames: string[], onStep?: (text: string) => void): Promise<ImportResult> {
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const order = [...bundle.profiles].sort((a, b) => Number(b.kind === "module") - Number(a.kind === "module"));
  const idOf = new Map<string, string>();
  const created: ImportResult["created"] = [];
  try {
    for (const p of order) {
      onStep?.(`Creating ${p.name}`);
      const name = freeName(p.name, taken);
      taken.add(name.toLowerCase());
      const made = await send("/api/switch-models", "POST", { name, kind: p.kind, match: p.kind === "module" ? [] : p.match, portSide: p.portSide });
      idOf.set(p.key, made.id);
      created.push({ id: made.id, name, ...(name !== p.name ? { renamedFrom: p.name } : {}) });
      for (const side of SWITCH_MODEL_SIDES) {
        const img = side === "front" ? p.front : p.back;
        if (!img) continue;
        onStep?.(`Saving the ${side} picture of ${name}`);
        const fd = new FormData();
        fd.append("file", new Blob([fromBase64(img.data)], { type: img.type }), img.filename);
        const r = await fetch(`/api/switch-models/${made.id}/images/${side}`, { method: "POST", credentials: "same-origin", body: fd });
        if (!r.ok) throw new Error(`The ${side} picture of ${name}: ${await failure(r)}`);
      }
      const modules = p.modules.map((m) => ({ id: m.id, moduleId: idOf.get(m.moduleKey)!, x: m.x, y: m.y, w: m.w, h: m.h }));
      await send(`/api/switch-models/${made.id}`, "PATCH", { ports: p.ports, ...(modules.length ? { modules } : {}) });
    }
  } catch (e) {
    const done = created.length ? ` Already created: ${created.map((c) => c.name).join(", ")}.` : "";
    throw new Error(`${(e as Error).message}${done}`);
  }
  return { created };
}

export function bundleFileName(chosen: SwitchModel[]): string {
  const base = chosen.length === 1 ? chosen[0]!.name : "device-profiles";
  return `${base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "device-profiles"}.lampstand-profiles.json`;
}
