import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_TEMPLATES,
  evaluateService,
  parseOutput,
  serviceTemplateProblems,
  templateCommands,
  type CollectorOutcome,
  type ExprValue,
  type Row,
  type ServiceMember,
  type ServiceTemplateBody,
} from "@lampstand/shared";

/**
 * The mdadm built-in (Linux software RAID) against real /proc/mdstat output (mdstat-raid5-healthy.txt, mdstat.txt) and
 * against MADE-UP /proc/mdstat files (fixtures named made-up-mdstat-*.txt): none of those were produced by mdadm on
 * any machine. The real parser runs on them: parseOutput with the template's own regex, then evaluateService.
 */

const FIX = join(__dirname, "fixtures", "service-monitoring");
const fixture = (name: string) => readFileSync(join(FIX, name), "utf8");
const t = BUILTIN_TEMPLATES.mdadm!;
const ok = (rows: Row[]): CollectorOutcome => ({ rows, error: null });
const inputs: Record<string, ExprValue> = {};

function arrays(text: string): Row[] {
  const c = t.collect.arrays!;
  if (c.transport !== "ssh" || !("parse" in c) || !c.parse) throw new Error("arrays has no parser");
  return parseOutput(text, c.parse);
}

const run = (rows: Row[], previous: ServiceMember[] = []) => evaluateService(t, { arrays: ok(rows) }, inputs, {}, 0, previous);
const breaching = (r: ReturnType<typeof evaluateService>) => r.checks.filter((c) => c.breaching).map((c) => c.id);
const member = (r: ReturnType<typeof evaluateService>, key: string) => r.members.find((m) => m.key === key);

describe("mdadm built-in", () => {
  it("is a valid template that runs one unchanged, unprivileged command", () => {
    expect(serviceTemplateProblems(t)).toEqual([]);
    expect(templateCommands(t)).toEqual(["arrays: cat /proc/mdstat"]);
  });

  it("a healthy RAID 5 from a real server reads as clean", () => {
    const rows = arrays(fixture("mdstat-raid5-healthy.txt"));
    expect(rows).toEqual([
      expect.objectContaining({ array: "md0", state: "active", level: "raid5", total: "5", working: "5", map: "UUUUU", sync: null }),
    ]);
    const r = run(rows);
    expect(r.values).toMatchObject({ arrays: 1, inactive: 0, degraded: 0, failed_disks: 0, syncing: 0 });
    expect(breaching(r)).toEqual([]);
    expect(member(r, "md0")).toMatchObject({ ok: true, columns: { state: "active", level: "raid5", "member disks": "sda[0] sdb[1] sdf[5] sdd[2] sde[3]" } });
  });

  it("the real mirror and RAID 5 rebuilding: rebuild speed and time left are read", () => {
    const rows = arrays(fixture("mdstat.txt"));
    expect(rows.map((x) => [x.array, x.working, x.total, x.sync ?? null])).toEqual([
      ["md1", "2", "3", "recovery"],
      ["md0", "2", "2", null],
    ]);
    const r = run(rows);
    expect(r.values).toMatchObject({ arrays: 2, syncing: 1, degraded: 1, rebuild_speed: 155760, rebuild_left: 95.6 });
    expect(breaching(r)).toEqual(["degraded"]);
    expect(member(r, "md1")).toMatchObject({ ok: false, columns: { rebuilding: "recovery 8.5%, 95.6 min left, 155760 KiB/s" } });
  });

  it("made-up degraded array (one disk missing, no rebuild yet)", () => {
    const rows = arrays(fixture("made-up-mdstat-degraded.txt"));
    const r = run(rows);
    expect(r.values).toMatchObject({ arrays: 2, degraded: 1, syncing: 0, failed_disks: 0 });
    expect(breaching(r)).toEqual(["degraded"]);
    expect(member(r, "md1")).toMatchObject({ ok: false, columns: { "disks working": "2", disks: "3", "member disks": "sdd1[3] sdc1[1] sdb1[0]" } });
  });

  it("made-up rebuild: the recovery line gives the speed and time left", () => {
    const r = run(arrays(fixture("made-up-mdstat-rebuilding.txt")));
    expect(r.values).toMatchObject({ syncing: 1, degraded: 1, rebuild_speed: 155760, rebuild_left: 95.6 });
  });

  it("made-up failed disk (F) with a spare that took over: an alert, the array itself is complete", () => {
    const rows = arrays(fixture("made-up-mdstat-spare.txt"));
    expect(rows[0]).toMatchObject({ working: "3", total: "3", map: "UUU" });
    const r = run(rows);
    expect(r.values).toMatchObject({ degraded: 0, failed_disks: 1 });
    expect(breaching(r)).toEqual(["failed"]);
    expect(member(r, "md1")).toMatchObject({ ok: false });
  });

  it("made-up failed array: two (F) disks", () => {
    const r = run(arrays(fixture("made-up-mdstat-failed.txt")));
    expect(r.values).toMatchObject({ degraded: 1, failed_disks: 1 });
    expect(breaching(r)).toEqual(["degraded", "failed"]);
  });

  it("made-up inactive array is read (no blocks [n/m] figures) and alerts", () => {
    const rows = arrays(fixture("made-up-mdstat-inactive.txt"));
    expect(rows.map((x) => [x.array, x.state, x.level ?? null])).toEqual([
      ["md127", "inactive", null],
      ["md0", "active", "raid1"],
    ]);
    const r = run(rows);
    expect(r.values).toMatchObject({ arrays: 2, inactive: 1 });
    expect(breaching(r)).toEqual(["inactive"]);
    expect(member(r, "md127")).toMatchObject({ ok: false, columns: { state: "inactive", "member disks": "sdb[1](S) sdc[0](S)" } });
  });

  it("made-up RAID 0 and linear arrays are read and are not called degraded", () => {
    const rows = arrays(fixture("made-up-mdstat-raid0.txt"));
    expect(rows.map((x) => [x.array, x.level, x.total ?? null])).toEqual([
      ["md2", "raid0", null],
      ["md3", "linear", null],
    ]);
    const r = run(rows);
    expect(r.values).toMatchObject({ arrays: 2, inactive: 0, degraded: 0 });
    expect(breaching(r)).toEqual([]);
    expect(member(r, "md2")).toMatchObject({ ok: true, columns: { level: "raid0", disks: "-" } });
  });

  it("an array that vanishes from /proc/mdstat stays on the list as missing until it is listed again", () => {
    const before = run(arrays(fixture("mdstat-raid5-healthy.txt")));
    expect(before.members).toHaveLength(1);

    // md0 gone: an empty mdstat with no arrays.
    const gone = run([], before.members);
    expect(gone.members.filter((m) => m.missing).map((m) => m.key)).toEqual(["md0"]);
    expect(breaching(gone)).toEqual(["gone"]);
    expect(member(gone, "md0")).toMatchObject({ ok: false, missing: true });

    // Still gone on the next poll: the carried row keeps the alert open.
    const still = run([], gone.members);
    expect(still.members.filter((m) => m.missing)).toHaveLength(1);
    expect(breaching(still)).toEqual(["gone"]);

    // Back: no longer gone.
    const back = run(arrays(fixture("mdstat-raid5-healthy.txt")), still.members);
    expect(breaching(back)).toEqual([]);
    expect(back.members.find((m) => m.missing)).toBeUndefined();
  });

  it("a poll that fails to read anything does not count every array as gone", () => {
    const prev: ServiceMember[] = [{ key: "md0", name: "md0", ok: true, columns: {} }];
    const r = evaluateService(t, { arrays: { rows: null, error: "connection refused" } }, inputs, {}, 0, prev);
    expect(r.down).toBe(true);
    expect(r.members.some((m) => m.missing)).toBe(false);
  });
});
