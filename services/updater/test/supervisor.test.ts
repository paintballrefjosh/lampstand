import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { UpgradeAgentReport } from "@lampstand/shared";
import { inspectCheckout, newSettingNames, type Run } from "../src/inspect";
import { Supervisor, type Step, type Store } from "../src/supervisor";

const report = { error: null } as unknown as UpgradeAgentReport;
const SHA = "a".repeat(40);

async function setup(o: { current?: Partial<Step>; next?: Partial<Step>; runnerExists?: boolean; files?: Record<string, string> }) {
  const dir = await mkdtemp(join(tmpdir(), "updater-"));
  const step = (p: Partial<Step>): Step => ({ id: "s1", rolloutId: "r1", kind: "upgrade", targetCommit: SHA, position: 0, age: 100, ...p });
  const out = join(dir, "data/upgrade/rollouts/s1");
  await mkdir(out, { recursive: true });
  for (const [name, text] of Object.entries(o.files ?? {})) await writeFile(join(out, name), text);
  const calls: unknown[][] = [];
  const store: Store = {
    heartbeat: async () => {},
    restoring: async () => false,
    runningBuild: async () => null,
    running: async () => (o.current ? step(o.current) : null),
    claim: async () => (o.next ? step(o.next) : null),
    progress: async (_s, phase) => void calls.push(["progress", phase]),
    finish: async (_s, state, code) => void calls.push(["finish", state, code]),
  };
  const runner = { start: async (id: string, target: string, backup: boolean) => void calls.push(["start", id, target, ...(backup ? [] : ["no backup"])]), exists: async () => !!o.runnerExists };
  await new Supervisor(store, runner, async () => report, dir, "main").tick();
  return calls;
}

describe("supervisor", () => {
  it("starts the runner with the commit, or with the word rollback", async () => {
    expect(await setup({ next: {} })).toEqual([["start", "s1", SHA]]);
    expect(await setup({ next: { kind: "rollback", targetCommit: null } })).toEqual([["start", "s1", "rollback"]]);
  });
  it("takes the backup on the first node of a rollout only", async () => {
    expect(await setup({ next: { position: 1 } })).toEqual([["start", "s1", SHA, "no backup"]]);
  });
  it("never puts anything else on the runner's command line", async () => {
    expect(await setup({ next: { targetCommit: "master; rm -rf /" } })).toEqual([["finish", "failed", null]]);
  });
  it("copies progress while the runner works", async () => {
    expect(await setup({ current: {}, runnerExists: true, files: { phase: "phase=images\nphase=migrate\n" } })).toEqual([["progress", "migrate"]]);
  });
  it.each([
    ["0", "succeeded"],
    ["1", "failed"],
    ["3", "rolled_back"],
    ["4", "failed"],
  ])("finishes on exit %s as %s", async (result, state) => {
    expect(await setup({ current: {}, files: { result: `${result}\n` } })).toEqual([["finish", state, Number(result)]]);
  });
  it("marks a runner that vanished as interrupted, but not one that was only just started", async () => {
    expect(await setup({ current: {} })).toEqual([["finish", "interrupted", null]]);
    expect(await setup({ current: { age: 5 } })).toEqual([["progress", null]]);
  });
});

describe("inspectCheckout", () => {
  const fake = (answers: Record<string, string>): Run => async (cmd, args) => {
    const line = `${cmd} ${args.join(" ")}`;
    const hit = Object.keys(answers).find((k) => line.includes(k));
    return hit ? answers[hit]! : "";
  };
  const base = { "remote.origin.url": "https://github.com/o/r", "rev-parse HEAD": "b".repeat(40), "rev-parse origin/master": SHA, "df -Pm": "h\n/ 1 1 9000 1% /" };

  it("offers the commit that passed CI", async () => {
    const r = await inspectCheckout("/x", null, fake({ ...base, [`HEAD..${SHA}`]: "2", [`${"b".repeat(40)}..${SHA}`]: "2", [`${SHA}..HEAD`]: "0" }), async () => SHA);
    expect(r.target).toMatchObject({ commit: SHA, ciChecked: true, commits: 2 });
    expect(r.freeMb).toBe(9000);
  });
  it("says when CI could not be read", async () => {
    const r = await inspectCheckout("/x", null, fake({ ...base, [`HEAD..${SHA}`]: "1", [`${"b".repeat(40)}..${SHA}`]: "1", [`${SHA}..HEAD`]: "0" }), async () => null);
    expect(r.target?.ciChecked).toBe(false);
  });
  it("never offers an older version", async () => {
    const r = await inspectCheckout("/x", null, fake({ ...base, [`HEAD..${SHA}`]: "0", [`${SHA}..HEAD`]: "3" }), async () => SHA);
    expect(r.target).toBeNull();
  });
  it("does not call a newer recorded commit something to go back to", async () => {
    const dir = await mkdtemp(join(tmpdir(), "updater-"));
    await mkdir(join(dir, "data/upgrade"), { recursive: true });
    await writeFile(join(dir, "data/upgrade/state"), `PREV_COMMIT=${SHA}\n`);
    const exec = (ancestor: boolean): Run => async (cmd, args) => {
      if (args[0] === "merge-base" && !ancestor) throw new Error("not an ancestor");
      return fake({ ...base, "rev-list": "0" })(cmd, args, dir);
    };
    expect((await inspectCheckout(dir, null, exec(false), async () => null)).rollbackTo).toBeNull();
    expect((await inspectCheckout(dir, null, exec(true), async () => null)).rollbackTo?.commit).toBe(SHA);
  });
  it("offers what is checked out when the app still runs an earlier commit", async () => {
    const ran = "c".repeat(12);
    const answers = { ...base, [`${ran}^{commit}`]: "c".repeat(40), [`..${"b".repeat(40)}`]: "4", "rev-list": "0" };
    const r = await inspectCheckout("/x", ran, fake(answers), async () => "b".repeat(40));
    expect(r.unfinished).toBe(true);
    expect(r.target).toMatchObject({ commit: "b".repeat(40), commits: 4, ciChecked: true });
    // The app running what is checked out, or a build with local changes, is not half way.
    for (const id of ["b".repeat(12), `${ran}-dirty`, null]) {
      expect((await inspectCheckout("/x", id, fake(answers), async () => null)).unfinished).toBe(false);
    }
  });
  it("counts a node left drained as unfinished", async () => {
    const dir = await mkdtemp(join(tmpdir(), "updater-"));
    await mkdir(join(dir, "data/upgrade"), { recursive: true });
    await writeFile(join(dir, "data/upgrade/drained"), "");
    expect((await inspectCheckout(dir, null, fake({ ...base, "rev-list": "0" }), async () => null)).unfinished).toBe(true);
  });
  it("reads new settings from the example file's diff", () => {
    expect(newSettingNames("+#NEW_ONE=1\n+TWO=\n-OLD=1\n+# prose")).toEqual(["NEW_ONE", "TWO"]);
  });
});
