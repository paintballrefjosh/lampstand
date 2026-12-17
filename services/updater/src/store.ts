import { restoreInProgress } from "@lampstand/shared/db";
import type { Pool } from "pg";
import type { UpgradeAgentReport, UpgradeStepState } from "@lampstand/shared";
import type { Step, Store } from "./supervisor";

interface Row {
  id: string;
  rollout_id: string;
  kind: string;
  target_commit: string | null;
  position: string | number;
  age: string | number | null;
}

const toStep = (r: Row): Step => ({ id: r.id, rolloutId: r.rollout_id, kind: r.kind, targetCommit: r.target_commit, position: Number(r.position), age: Number(r.age ?? 0) });
const SELECT = `SELECT s.id, s.rollout_id, r.kind, r.target_commit, s.position, extract(epoch FROM now() - s.started_at) AS age
  FROM upgrade_steps s JOIN upgrade_rollouts r ON r.id = s.rollout_id WHERE s.node_id = $1`;

/** A node starts this long after the one before it has finished, so the load balancer has it back first. */
const SETTLE = "10 seconds";
/** This node's turn: nothing before it in the rollout is unfinished. */
const MY_TURN = `NOT EXISTS (SELECT 1 FROM upgrade_steps p WHERE p.rollout_id = s.rollout_id AND p.position < s.position
  AND (p.state <> 'succeeded' OR p.finished_at > now() - interval '${SETTLE}'))`;

export class PgStore implements Store {
  constructor(private readonly pool: Pool) {}

  restoring(): Promise<boolean> {
    return restoreInProgress(this.pool);
  }

  async runningBuild(nodeId: string): Promise<string | null> {
    const res = await this.pool.query<{ version: string | null }>("SELECT version FROM cluster_nodes WHERE id = $1", [nodeId]);
    return res.rows[0]?.version ?? null;
  }

  async heartbeat(nodeId: string, report: UpgradeAgentReport | null): Promise<void> {
    await this.pool.query(
      `INSERT INTO upgrade_agents (node_id, report, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (node_id) DO UPDATE SET report = coalesce(excluded.report, upgrade_agents.report), updated_at = now()`,
      [nodeId, report ? JSON.stringify(report) : null],
    );
  }

  async running(nodeId: string): Promise<Step | null> {
    const res = await this.pool.query<Row>(`${SELECT} AND s.state = 'running' LIMIT 1`, [nodeId]);
    return res.rows[0] ? toStep(res.rows[0]) : null;
  }

  async claim(nodeId: string): Promise<Step | null> {
    const queued = await this.pool.query<Row>(`${SELECT} AND s.state = 'queued' AND r.open_marker IS NOT NULL AND ${MY_TURN} ORDER BY r.created_at LIMIT 1`, [nodeId]);
    const row = queued.rows[0];
    if (!row) return null;
    // Conditional, so a canceled step (or a second supervisor) is never started.
    const won = await this.pool.query("UPDATE upgrade_steps SET state = 'running', started_at = now() WHERE id = $1 AND state = 'queued'", [row.id]);
    if (won.rowCount !== 1) return null;
    await this.pool.query("UPDATE upgrade_rollouts SET state = 'running' WHERE id = $1", [row.rollout_id]);
    return { ...toStep(row), age: 0 };
  }

  async progress(step: Step, phase: string | null, log: string): Promise<void> {
    await this.pool.query("UPDATE upgrade_steps SET phase = $2, log = $3 WHERE id = $1", [step.id, phase, log]);
  }

  async finish(step: Step, state: UpgradeStepState, exitCode: number | null, phase: string | null, log: string): Promise<void> {
    await this.pool.query("UPDATE upgrade_steps SET state = $2, exit_code = $3, phase = $4, log = $5, finished_at = now() WHERE id = $1", [step.id, state, exitCode, phase, log]);
    // The first node that does not succeed stops the rollout.
    if (state !== "succeeded") await this.pool.query("UPDATE upgrade_steps SET state = 'canceled', finished_at = now() WHERE rollout_id = $1 AND state = 'queued'", [step.rolloutId]);
    // It is over when no step is left; succeeded only if every node did.
    await this.pool.query(
      `UPDATE upgrade_rollouts SET open_marker = NULL, finished_at = now(),
         state = CASE WHEN $2 <> 'succeeded' THEN $2
                      WHEN EXISTS (SELECT 1 FROM upgrade_steps s WHERE s.rollout_id = $1 AND s.state = 'canceled') THEN 'canceled'
                      ELSE 'succeeded' END
       WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM upgrade_steps s WHERE s.rollout_id = $1 AND s.state IN ('queued', 'running'))`,
      [step.rolloutId, state],
    );
  }
}
