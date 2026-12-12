import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES, MDADM_DETAIL_AWK, evaluateService, parseOutput, serviceTemplateProblems, templateCommands, type CollectorOutcome, type Row } from "@lampstand/shared";

/**
 * The mdadm-detail built-in. The awk that turns `mdadm --detail` into one line per array is run for real against a real
 * capture (mdadm-detail-raid5-healthy.txt) and against a MADE-UP degraded output (made-up-mdadm-detail-*.txt, not from a machine).
 */
const FIX = join(__dirname, "fixtures", "service-monitoring");
const t = BUILTIN_TEMPLATES["mdadm-detail"]!;
const plain = BUILTIN_TEMPLATES.mdadm!;
const awkFile = join(mkdtempSync(join(tmpdir(), "mdadm-awk-")), "detail.awk");
writeFileSync(awkFile, MDADM_DETAIL_AWK);
// The script asks udevadm for each member's serial. A stub that knows no disk keeps the result the same on any machine: a CI
// runner has a real /dev/sda, and its serial would end up in the output.
const stubDir = mkdtempSync(join(tmpdir(), "mdadm-udevadm-"));
writeFileSync(join(stubDir, "udevadm"), "#!/bin/sh\nexit 0\n");
chmodSync(join(stubDir, "udevadm"), 0o755);

const runAwk = (fixture: string, mismatch = "0") => execFileSync("awk", ["-v", "a=md0", "-v", `mm=${mismatch}`, "-f", awkFile, join(FIX, fixture)], { encoding: "utf8", env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` } });
const parse = (name: string, text: string): Row[] => {
  const c = t.collect[name]!;
  if (c.transport !== "ssh" || !c.parse) throw new Error("no parser");
  return parseOutput(text, c.parse);
};
const ok = (rows: Row[]): CollectorOutcome => ({ rows, error: null });
const arrays = parse("arrays", readFileSync(join(FIX, "mdstat-raid5-healthy.txt"), "utf8"));

describe("mdadm-detail built-in", () => {
  it("is valid, runs the one sudo command beside the plain one, and leaves the plain template alone", () => {
    expect(serviceTemplateProblems(t)).toEqual([]);
    const cmds = templateCommands(t);
    expect(cmds[0]).toBe("arrays: cat /proc/mdstat");
    expect(cmds[1]).toMatch(/^detail: sudo -n for d in /);
    expect(templateCommands(plain)).toEqual(["arrays: cat /proc/mdstat"]);
  });

  it("reads a real healthy RAID 5: size, counts, update time and every member", () => {
    const line = runAwk("mdadm-detail-raid5-healthy.txt");
    const rows = parse("detail", line);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ c1: "md0", c2: "active", c3: "14.55 TiB 16.00 TB", c5: "5", c6: "5", c7: "0", c8: "0" });
    expect(String(rows[0]!.c11)).toContain("[0] sda: active sync; [1] sdb: active sync; [2] sdd: active sync; [3] sde: active sync; [5] sdf: active sync");
    const r = evaluateService(t, { arrays: ok(arrays), detail: ok(rows) }, {}, {}, 0, []);
    expect(r.checks.filter((c) => c.breaching)).toEqual([]);
    expect(r.members[0]).toMatchObject({ ok: true, columns: { state: "active", size: "14.55 TiB 16.00 TB", disks: "5 of 5 working", mismatches: "0" } });
    expect(r.values).toMatchObject({ spares: 0, detail_failed: 0 });
  });

  it("reads a degraded rebuilding array, an empty slot and a faulty disk (made up)", () => {
    const rows = parse("detail", runAwk("made-up-mdadm-detail-degraded-rebuilding.txt", "3"));
    expect(rows[0]).toMatchObject({ c2: "clean, degraded, recovering", c7: "1", c8: "1", c9: "Rebuild Status : 42% complete", c10: "3" });
    expect(String(rows[0]!.c11)).toBe("[0] sda: active sync; [slot 1] (empty): removed; [2] sdd: active sync; [4] sdg: spare rebuilding; [5] sdf: faulty");
    const r = evaluateService(t, { arrays: ok(arrays), detail: ok(rows) }, {}, {}, 0, []);
    expect(r.values).toMatchObject({ mismatches: 3, spares: 1, detail_failed: 1 });
    expect(r.checks.find((c) => c.id === "mismatch")?.breaching).toBe(true);
  });

  it("without sudo it still shows the /proc/mdstat figures and says the detail failed", () => {
    const r = evaluateService(t, { arrays: ok(arrays), detail: { rows: null, error: "sudo refused (a password is required): the host's login needs passwordless sudo for this command" } }, {}, {}, 0, []);
    expect(r.down).toBe(false);
    expect(r.errors.detail).toContain("passwordless sudo");
    expect(r.members[0]).toMatchObject({ ok: true, columns: { state: "active", size: "-", mismatches: "-" } });
    expect(r.checks.filter((c) => c.breaching)).toEqual([]);
  });

  it("a serial number shows when udev has one", () => {
    const line = "md0\tactive\t1 TiB\tnow\t2\t2\t0\t0\t\t0\t[0] sda (WD-123): active sync; [1] sdb (WD-456): active sync\n";
    expect(String(parse("detail", line)[0]!.c11)).toContain("(WD-123)");
  });
});

describe("expression +", () => {
  it("joins a number and text in either order, so '4 of 5' can be built", () => {
    const rows = parse("arrays", readFileSync(join(FIX, "mdstat-raid5-healthy.txt"), "utf8"));
    const r = evaluateService(t, { arrays: ok(rows), detail: { rows: null, error: "x" } }, {}, {}, 0, []);
    expect(r.members[0]!.columns.disks).toBe("5 of 5 working");
  });
});

describe("array colors and severities", () => {
  const detailRows = (file: string, mm = "0") => parse("detail", runAwk(file, mm));
  const stat = (text: string) => parse("arrays", text);
  const degradedStat = "Personalities : [raid5]\nmd0 : active raid5 sda[0] sdd[2] sdf[5]\n      15627544576 blocks super 1.2 level 5, 512k chunk, algorithm 2 [5/4] [U_UUU]\n\nunused devices: <none>\n";

  it("a degraded array is yellow, not red, and raises a warning", () => {
    const r = evaluateService(t, { arrays: ok(stat(degradedStat)), detail: ok(detailRows("made-up-mdadm-detail-degraded-rebuilding.txt")) }, {}, {}, 0, []);
    expect(r.members[0]!.tones).toMatchObject({ state: "warning", disks: "warning" });
    expect(r.checks.find((c) => c.id === "degraded")).toMatchObject({ severity: "warning", breaching: true });
  });
  it("mismatches are yellow", () => {
    const rows = detailRows("mdadm-detail-raid5-healthy.txt", "8");
    const r = evaluateService(t, { arrays: ok(arrays), detail: ok(rows) }, {}, {}, 0, []);
    expect(r.members[0]!.tones).toEqual({ mismatches: "warning" });
  });
  it("an array that is not running is red", () => {
    const r = evaluateService(t, { arrays: ok(stat("md0 : inactive sda[0](S) sdb[1](S)\n      7813772288 blocks super 1.2\n\nunused devices: <none>\n")), detail: ok([]) }, {}, {}, 0, []);
    expect(r.members[0]!.tones?.state).toBe("critical");
    expect(r.checks.find((c) => c.id === "inactive")).toMatchObject({ severity: "critical", breaching: true });
  });
  it("a healthy array has no color", () => {
    const r = evaluateService(t, { arrays: ok(arrays), detail: ok(detailRows("mdadm-detail-raid5-healthy.txt")) }, {}, {}, 0, []);
    expect(r.members[0]!.tones).toBeUndefined();
  });
});
