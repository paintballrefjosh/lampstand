import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES, SMART_COMMAND, evaluateService, parseOutput, serviceTemplateProblems, templateCommands, type CollectorOutcome, type Row } from "@lampstand/shared";

/**
 * The SMART built-in. Its whole shell command is run for real, with stand-ins for smartctl and udevadm that answer from
 * MADE-UP files (made-up-smartctl-*.txt): no disk is read, and none of the formats was captured from a machine.
 */
const FIX = join(__dirname, "fixtures", "service-monitoring");
const t = BUILTIN_TEMPLATES.smart!;
const inputs = { max_reallocated: 10, max_temp: 131, max_wear: 90 };

/** `disks`: device -> [type the scan prints, fixture, udev serial]. Each smartctl call's arguments are noted in `calls`. */
function run(disks: Record<string, [string, string, string]>): { rows: Row[]; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "smart-stub-"));
  const log = join(dir, "calls");
  writeFileSync(log, "");
  const stub = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const cases = (f: (d: string, v: [string, string, string]) => string) => Object.entries(disks).map(([d, v]) => f(d, v)).join("\n");
  stub("smartctl", `if [ "$1" = --scan ]; then\n${cases((d, [type]) => `echo '${d} -d ${type} # ${d}, a device'`)}\nexit 0; fi\necho "$*" >> ${log}\nfor last; do :; done\ncase "$last" in\n${cases((d, [, file]) => `${d}) cat ${join(FIX, file)}; exit 4 ;;`)}\nesac`);
  stub("udevadm", `case "$*" in\n${cases((d, [, , serial]) => `*${d}) echo DEVNAME=${d}; ${serial ? `echo ID_SERIAL_SHORT=${serial}` : ":"} ;;`)}\nesac`);
  const text = execFileSync("sh", ["-c", SMART_COMMAND], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  const c = t.collect.disks!;
  if (c.transport !== "ssh" || !c.parse) throw new Error("no parser");
  return { rows: parseOutput(text, c.parse), calls: readFileSync(log, "utf8").trim().split("\n") };
}
const ok = (rows: Row[]): CollectorOutcome => ({ rows, error: null });
const judge = (rows: Row[], previous: string[] = []) => evaluateService(t, { disks: ok(rows) }, inputs, {}, 0, previous.map((key) => ({ key, name: key, ok: true, columns: {} })));
const breaching = (r: ReturnType<typeof judge>) => r.checks.filter((c) => c.breaching).map((c) => c.id);

const SATA = "made-up-smartctl-sata-worn.txt";
const SAS = "made-up-smartctl-sas-failing.txt";
const NVME = "made-up-smartctl-nvme.txt";
const ASLEEP = "made-up-smartctl-asleep.txt";

describe("smart built-in", () => {
  it("is valid and runs one sudo command, which only reads", () => {
    expect(serviceTemplateProblems(t)).toEqual([]);
    const cmds = templateCommands(t);
    expect(cmds).toHaveLength(1);
    expect(cmds[0]).toMatch(/^disks: sudo -n /);
    expect(SMART_COMMAND).toContain("-n standby");
    expect(SMART_COMMAND).not.toMatch(/ (-t|--test|-s|--smart|-X|--set|-o|-S) /);
  });

  it("passes a needed type on, but not the scan's plain scsi (it would hide a SATA disk's attributes)", () => {
    const { calls } = run({ "/dev/sda": ["scsi", SATA, "A"], "/dev/bus/0": ["megaraid,3", SAS, ""], "/dev/nvme0": ["nvme", NVME, ""] });
    expect(calls).toEqual(["-n standby -i -H -A /dev/sda", "-n standby -i -H -A -d megaraid,3 /dev/bus/0", "-n standby -i -H -A -d nvme /dev/nvme0"]);
  });

  it("a worn SATA disk: sectors, temperature in F, hours, and the attribute at its limit", () => {
    const { rows } = run({ "/dev/sda": ["scsi", SATA, "EX-WCC7K0000001"] });
    expect(rows).toHaveLength(1);
    const r = judge(rows);
    expect(r.values).toMatchObject({ disks: 1, failing: 0, below: 1, unreadable: 1, reallocated: 24, hottest: 100 });
    expect(r.members[0]).toMatchObject({ ok: false, columns: { disk: "sda", health: "passed", model: "EXAMPLE 40EFRX-68N32N0, 4.00 TB", serial: "EX-WCC7K0000001", pending: "8", unreadable: "0", temperature: "100 F", hours: "43811", "at its limit": "Airflow_Temperature_Cel" } });
    expect(breaching(r).sort()).toEqual(["below", "reallocated", "unreadable"].sort());
  });

  it("a SAS disk that predicts its failure is critical", () => {
    const r = judge(run({ "/dev/sdb": ["scsi", SAS, "35000c500"] }).rows);
    expect(r.members[0]).toMatchObject({ ok: false, tones: { health: "critical" }, columns: { health: "failed", serial: "Z1Z00001", hours: "30211", reallocated: "312" } });
    expect(breaching(r)).toContain("failing");
  });

  it("an NVMe disk: wear and errors; its heat is its own critical warning's business", () => {
    const { rows } = run({ "/dev/nvme0": ["nvme", NVME, ""] });
    const r = judge(rows);
    expect(r.members[0]).toMatchObject({ ok: true, columns: { disk: "nvme0 (nvme)", wear: "93%", temperature: "144 F", hours: "12345" } });
    expect(r.values.hottest ?? null).toBeNull();
    expect(breaching(r)).toEqual(["wear"]);
    const warned = judge(rows.map((x) => ({ ...x, c14: "1" })));
    expect(breaching(warned)).toContain("failing");
  });

  it("a sleeping disk keeps its identity, so it is neither gone nor failing", () => {
    const awake = judge(run({ "/dev/sda": ["scsi", SATA, "EX-WCC7K0000001"] }).rows);
    const asleep = judge(run({ "/dev/sda": ["scsi", ASLEEP, "EX-WCC7K0000001"] }).rows, awake.members.map((m) => m.key));
    expect(asleep.members).toHaveLength(1);
    expect(asleep.members[0]).toMatchObject({ ok: true, columns: { health: "asleep", serial: "EX-WCC7K0000001" } });
    expect(asleep.values).toMatchObject({ asleep: 1 });
    expect(breaching(asleep)).toEqual([]);
  });

  it("a disk that is no longer listed is gone, even when another takes its letter", () => {
    const r = judge(run({ "/dev/sda": ["scsi", ASLEEP, "OTHER"] }).rows, ["EX-WCC7K0000001", "OTHER"]);
    expect(r.members.filter((m) => m.missing).map((m) => m.name)).toEqual(["EX-WCC7K0000001"]);
    expect(breaching(r)).toEqual(["gone"]);
  });

  it("no disks is said, and a missing smartctl fails with what to install", () => {
    expect(breaching(judge(run({}).rows))).toEqual(["none"]);
    const empty = mkdtempSync(join(tmpdir(), "smart-none-"));
    expect(() => execFileSync("/bin/sh", ["-c", SMART_COMMAND], { encoding: "utf8", stdio: "pipe", env: { PATH: empty } })).toThrow(/install the smartmontools package/);
  });
});
