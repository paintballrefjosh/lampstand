import { pgTable, text, timestamp, integer, jsonb, uuid, index, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

/** Upgrades from the web interface (docs/upgrade-gui.md). The updater service reads and writes these with plain SQL. */

/** One row per node with a supervisor: its heartbeat and what it sees in the checkout. */
export const upgradeAgents = pgTable("upgrade_agents", {
  nodeId: text("node_id").primaryKey(),
  /** An `UpgradeAgentReport`; null until the first look has finished. */
  report: jsonb("report"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const upgradeRollouts = pgTable(
  "upgrade_rollouts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** `upgrade` | `rollback` */
    kind: text("kind").notNull(),
    targetCommit: text("target_commit"),
    previousCommit: text("previous_commit"),
    state: text("state").notNull().default("queued"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    /** `open` until finished, then null: the unique index allows one open rollout. */
    openMarker: text("open_marker").default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => ({
    openIdx: uniqueIndex("upgrade_rollouts_open_idx").on(t.openMarker),
    createdIdx: index("upgrade_rollouts_created_idx").on(t.createdAt),
  }),
);

export const upgradeSteps = pgTable(
  "upgrade_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    rolloutId: uuid("rollout_id").notNull().references(() => upgradeRollouts.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    /** The order of the nodes in the rollout: a step starts when every one before it has succeeded. */
    position: integer("position").notNull().default(0),
    state: text("state").notNull().default("queued"),
    phase: text("phase"),
    exitCode: integer("exit_code"),
    /** The end of the runner's output. */
    log: text("log").notNull().default(""),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => ({ rolloutIdx: index("upgrade_steps_rollout_idx").on(t.rolloutId), nodeIdx: index("upgrade_steps_node_idx").on(t.nodeId, t.state) }),
);
