/* eslint-disable no-console */
import { createPool } from "@lampstand/shared/db";
import { inspectCheckout, run } from "./inspect";
import { PgStore } from "./store";
import { Supervisor, type Runner } from "./supervisor";

const DIR = process.env.LAMPSTAND_DIR ?? "";
const IMAGE = process.env.UPDATER_IMAGE ?? "";
const NODE_ID = process.env.NODE_ID || "main";
const STACK = process.env.UPDATER_STACK === "dev" ? "--dev" : "--prod";
const TICK_MS = 5_000;
const RUNNER_NAME = "lampstand-upgrade-runner";

async function main(): Promise<void> {
  if (!DIR || !IMAGE) throw new Error("LAMPSTAND_DIR and UPDATER_IMAGE must be set (the compose file does)");
  const runner: Runner = {
    async start(stepId, target, backup) {
      await run("/updater/launch.sh", [IMAGE, stepId, target, STACK, backup ? "--backup" : "--no-backup"], DIR);
    },
    async exists() {
      return run("docker", ["container", "inspect", "--format", "{{.Name}}", RUNNER_NAME], DIR).then(
        () => true,
        () => false,
      );
    },
  };
  const supervisor = new Supervisor(new PgStore(createPool({ name: "updater", max: 2 })), runner, (running) => inspectCheckout(DIR, running), DIR, NODE_ID);
  console.log(`[updater] node ${NODE_ID}, checkout ${DIR}`);
  for (;;) {
    try {
      await supervisor.tick();
    } catch (err) {
      console.warn(`[updater] ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

void main().catch((err: unknown) => {
  console.error(`[updater] ${(err as Error).message}`);
  process.exit(1);
});
