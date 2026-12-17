/**
 * The supervisor's loop (docs/upgrade-gui.md, 3.1): say it is there, claim this node's step, start the runner and copy
 * what the runner writes into the database. It passes nothing from the database to the runner but a step id and a commit.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { UPGRADE_LOG_MAX, upgradeStateForExit, type UpgradeAgentReport, type UpgradeStepState } from "@lampstand/shared";

export interface Step {
  id: string;
  rolloutId: string;
  kind: string;
  targetCommit: string | null;
  /** 0 for the first node of the rollout. */
  position: number;
  /** Seconds since it was claimed. */
  age: number;
}

export interface Store {
  heartbeat(nodeId: string, report: UpgradeAgentReport | null): Promise<void>;
  running(nodeId: string): Promise<Step | null>;
  claim(nodeId: string): Promise<Step | null>;
  progress(step: Step, phase: string | null, log: string): Promise<void>;
  finish(step: Step, state: UpgradeStepState, exitCode: number | null, phase: string | null, log: string): Promise<void>;
  restoring(): Promise<boolean>;
  /** The build id the app on this node reports, if it has said. */
  runningBuild(nodeId: string): Promise<string | null>;
}

export interface Runner {
  start(stepId: string, target: string, backup: boolean): Promise<void>;
  exists(): Promise<boolean>;
}

export const REPORT_EVERY_MS = 5 * 60_000;

export class Supervisor {
  private report: UpgradeAgentReport | null = null;
  private reportAt = 0;

  constructor(
    private readonly store: Store,
    private readonly runner: Runner,
    private readonly inspect: (running: string | null) => Promise<UpgradeAgentReport>,
    private readonly dir: string,
    private readonly nodeId: string,
    private readonly now: () => number = Date.now,
  ) {}

  private async refresh(): Promise<void> {
    this.report = await this.inspect(await this.store.runningBuild(this.nodeId));
    this.reportAt = this.now();
  }

  private async files(stepId: string): Promise<{ phase: string | null; log: string; result: number | null }> {
    const read = (name: string) => readFile(join(this.dir, "data/upgrade/rollouts", stepId, name), "utf8").catch(() => "");
    const [result, phases, log] = [await read("result"), await read("phase"), await read("log")];
    const phase = phases.split("\n").filter((l) => l.startsWith("phase=")).pop()?.slice(6) ?? null;
    return { phase, log: log.slice(-UPGRADE_LOG_MAX), result: /^\d+$/.test(result.trim()) ? Number(result.trim()) : null };
  }

  private async follow(step: Step): Promise<void> {
    let f = await this.files(step.id);
    if (f.result === null && step.age > 30 && !(await this.runner.exists())) {
      f = await this.files(step.id); // it may have finished between the two looks
      if (f.result === null) {
        await this.store.finish(step, "interrupted", null, f.phase, f.log);
        await this.refresh();
        return;
      }
    }
    if (f.result === null) return this.store.progress(step, f.phase, f.log);
    await this.store.finish(step, upgradeStateForExit(f.result), f.result, f.phase, f.log);
    await this.refresh();
  }

  private async start(step: Step): Promise<void> {
    const target = step.kind === "rollback" ? "rollback" : (step.targetCommit ?? "");
    try {
      // runner.sh checks the commit against the repository itself; this only keeps anything else off its command line.
      if (target !== "rollback" && !/^[0-9a-f]{40}$/.test(target)) throw new Error("The request does not name a commit.");
      // One backup is enough: the database is the same for every node, and the first one is about to migrate it.
      await this.runner.start(step.id, target, step.position === 0);
    } catch (err) {
      await this.store.finish(step, "failed", null, null, `The upgrade could not be started: ${(err as Error).message}\n`);
    }
  }

  async tick(): Promise<void> {
    if (await this.store.restoring()) return;
    if (!this.report || this.now() - this.reportAt >= REPORT_EVERY_MS) {
      // Say it is there before the first look, which waits on the network.
      if (!this.report) await this.store.heartbeat(this.nodeId, null);
      await this.refresh();
    }
    await this.store.heartbeat(this.nodeId, this.report);
    const current = await this.store.running(this.nodeId);
    if (current) return this.follow(current);
    const next = await this.store.claim(this.nodeId);
    if (next) await this.start(next);
  }
}
