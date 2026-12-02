import { describe, expect, it } from "vitest";
import type { SwitchModel } from "@lampstand/shared";
import { PROFILE_BUNDLE_FORMAT } from "@lampstand/shared";
import { freeName, parseBundle, withModules } from "./profile-share";

const base = { match: [], portSide: "front" as const, frontImageId: null, backImageId: null, frontWidth: null, frontHeight: null, backWidth: null, backHeight: null, ports: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const mod: SwitchModel = { ...base, id: "00000000-0000-4000-8000-000000000001", name: "NM", kind: "module", modules: [] };
const sw: SwitchModel = { ...base, id: "00000000-0000-4000-8000-000000000002", name: "SW", kind: "switch", modules: [{ id: "a", moduleId: mod.id, x: 0, y: 0, w: 0.2, h: 0.2 }] };
const other: SwitchModel = { ...base, id: "00000000-0000-4000-8000-000000000003", name: "X", kind: "switch", modules: [] };

const file = (profiles: unknown[]) => JSON.stringify({ format: PROFILE_BUNDLE_FORMAT, version: 1, exportedAt: "x", profiles });
const p = (o: Record<string, unknown>) => ({ key: "p1", name: "A", kind: "switch", match: [], portSide: "front", ports: [], modules: [], front: null, back: null, ...o });

describe("profile sharing", () => {
  it("takes the modules a profile places along, once", () => {
    expect(withModules([sw], [sw, mod, other]).map((m) => m.name).sort()).toEqual(["NM", "SW"]);
    expect(withModules([sw, mod], [sw, mod]).length).toBe(2);
  });

  it("finds a free name", () => {
    expect(freeName("A", new Set())).toBe("A");
    expect(freeName("A", new Set(["a"]))).toBe("A (2)");
    expect(freeName("A", new Set(["a", "a (2)"]))).toBe("A (3)");
    expect(freeName("x".repeat(80), new Set(["x".repeat(80)])).length).toBeLessThanOrEqual(80);
  });

  it("reads a good file and refuses bad ones with a reason", () => {
    expect(parseBundle(file([p({})])).profiles).toHaveLength(1);
    expect(() => parseBundle("nope")).toThrow(/not JSON/);
    expect(() => parseBundle(JSON.stringify({ format: "other" }))).toThrow(/not a device profile file/);
    expect(() => parseBundle(file([p({}), p({})]))).toThrow(/same key/);
    expect(() => parseBundle(file([p({ modules: [{ id: "a", moduleKey: "zz", x: 0, y: 0, w: 0.1, h: 0.1 }] })]))).toThrow(/not in the file/);
    expect(() => parseBundle(file([p({ ports: [{ name: "1", x: 0.9, y: 0, w: 0.5, h: 0.1 }] })]))).toThrow();
    expect(() => parseBundle(file([p({ front: { filename: "f.svg", type: "image/svg+xml", data: "AA==" } })]))).toThrow();
  });
});
