import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDITED_STATE, NO_STATE, describeChange } from "../src/audit/audit-state";
import { scrubSnapshot } from "../src/audit/audit-scrub";

const SRC = join(__dirname, "../src");
const controllers = readdirSync(SRC, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith("controller.ts"));

/** Every action an `@Audited` PUT, PATCH or DELETE writes. */
function editActions(): string[] {
  const out = new Set<string>();
  for (const f of controllers) {
    const routes = readFileSync(join(SRC, f), "utf8").split(/^\s+(?=@(?:Get|Post|Put|Patch|Delete)\()/m);
    for (const r of routes) {
      if (!/^@(Put|Patch|Delete)\(/.test(r)) continue;
      const action = /@Audited\(\{[^}]*?action: "([^"]+)"/s.exec(r)?.[1];
      if (action) out.add(action);
    }
  }
  return [...out];
}

describe("which changes say what they replaced", () => {
  const actions = editActions();
  it("finds the routes", () => expect(actions.length).toBeGreaterThan(100));

  it("every audited edit and removal reads the thing first, or says why not", () => {
    expect(actions.filter((a) => !AUDITED_STATE.has(a) && !(a in NO_STATE))).toEqual([]);
  });

  it("lists no action twice, and none that no route has", () => {
    const source = controllers.map((f) => readFileSync(join(SRC, f), "utf8")).join("\n");
    const listed = [...AUDITED_STATE.keys(), ...Object.keys(NO_STATE)];
    expect(listed.filter((a) => !source.includes(`"${a}"`))).toEqual([]);
    expect(Object.keys(NO_STATE).filter((a) => AUDITED_STATE.has(a))).toEqual([]);
  });
});

describe("describeChange", () => {
  it("keeps the old value of only what changed, and the whole new thing", () => {
    const before = { id: "1", name: "Hall", host: "10.0.0.1", updatedAt: new Date(1), lastSeenAt: new Date(1) };
    const after = { ...before, host: "10.0.0.2", updatedAt: new Date(2), lastSeenAt: new Date(2) };
    expect(describeChange(before, after)).toEqual({ before: { host: "10.0.0.1" }, after: { id: "1", name: "Hall", host: "10.0.0.2" } });
  });
  it("keeps the whole of something removed", () => {
    expect(describeChange({ id: "1", name: "Hall" }, null)).toEqual({ before: { id: "1", name: "Hall" }, after: null });
  });
  it("has nothing to say when nothing it knows of changed", () => {
    expect(describeChange({ id: "1", updatedAt: 1 }, { id: "1", updatedAt: 2 })).toBeNull();
    expect(describeChange(null, null)).toBeNull();
  });
  it("notices a changed setting whose shown value is the same", () => {
    const hide = (r: Record<string, unknown>) => ({ ...r, value: "********" });
    const change = describeChange({ key: "smtp.password", value: "old" }, { key: "smtp.password", value: "new" }, hide);
    expect(change).toEqual({ before: { value: "********" }, after: { key: "smtp.password", value: "********" } });
    expect(JSON.stringify(change)).not.toMatch(/old|new/);
  });
  it("cuts very long text and leaves out very large lists", () => {
    const c = describeChange({ body: "a".repeat(50_000) }, { body: "b", list: Array(9000).fill("abc") })!;
    expect(String(c.before!.body)).toMatch(/\[40000 more characters\]$/);
    expect(String(c.after!.list)).toMatch(/^\[too large to keep/);
  });
});

it("hides a stored secret by its encrypted form, whatever its column is called", () => {
  expect(scrubSnapshot({ sourceUrlEnc: "enc:v1:abc", list: [{ x: "enc:v1:zzz" }], name: "Hall" })).toEqual({
    sourceUrlEnc: "[hidden]",
    list: [{ x: "[hidden]" }],
    name: "Hall",
  });
});
