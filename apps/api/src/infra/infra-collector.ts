import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
  type OnModuleInit,
} from "@nestjs/common";
import { and, eq, gte, isNull, lt, notInArray, sql } from "drizzle-orm";
import { DB, type Db } from "../db/db.module";
import { infraTargets, infraMetricSamples, infraEntities, monitorIncidents } from "../db/schema";
import { NotificationsService } from "../notifications/notifications.service";
import { ActivityService } from "../activity/activity.service";
import { SettingsService } from "../settings/settings.service";
import { maintenanceActive } from "../monitors/maintenance";
import { RollupProgress } from "../retention/rollup-window";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { RealtimeGateway } from "../realtime/realtime.gateway";
import { InfraService } from "./infra.service";
import { collect, discoverServices as discoverHostServices } from "./collectors/dispatch";
import { type CollectContext, type CollectResult } from "./collectors/types";
import { UnreadableSecretError } from "../settings/crypto";
import { HOST_DOWN_RULE_ID, type InfraThresholdRule, type InfraDiscoveredService } from "@lampstand/shared";
import { stepHostReachability, withHostEntry, type AlertEntry, type AlertStateMap } from "./host-reachability";

const DEFAULT_TICK_SEC = parseInt(process.env.INFRA_TICK_SEC ?? "15", 10);
const DEFAULT_CONCURRENCY = parseInt(process.env.INFRA_CONCURRENCY ?? "6", 10);
const ROLLUP_MS = parseInt(process.env.INFRA_ROLLUP_MS ?? `${5 * 60_000}`, 10);
// Retention, enforced here rather than by the database so it works the same
// on CockroachDB and YugabyteDB (Cockroach row-level TTL has no YSQL
// equivalent). Raw samples back the <=24h charts; rollups the longer ranges.
const PRUNE_MS = 60 * 60_000;
const ORPHAN_PURGE_MS = 60_000;
/** History tables that outlive a deleted parent until purged: the column naming the parent, and the rest of the key. */
const ORPHANABLE = [
  { table: "infra_metric_samples", column: "target_id", key: "target_id, entity_kind, entity_id, ts", parent: "infra_targets" },
  { table: "infra_metric_rollups", column: "target_id", key: "target_id, entity_kind, entity_id, bucket, ts", parent: "infra_targets" },
  { table: "service_metric_samples", column: "instance_id", key: "instance_id, ts", parent: "service_instances" },
  { table: "service_metric_rollups", column: "instance_id", key: "instance_id, bucket, ts, metric", parent: "service_instances" },
] as const;
const RETAIN_RAW_DAYS = 7;
const RETAIN_5M_DAYS = 90;
const RETAIN_1H_DAYS = 365;
/** A container, guest, node or storage pool not seen for this long is forgotten. */
const RETAIN_GONE_ENTITY_DAYS = 7;
// Delete in batches so one pass never holds a huge transaction, and cap the
// batches per pass so a large backlog (first run after migrating) drains over
// a few hours instead of hammering the database.
const PRUNE_BATCH = 5_000;
const PRUNE_MAX_BATCHES = 200;
/** Containers, guests and the like saved per statement. */
const ENTITY_BATCH = 100;
/** Series of one host rolled up per statement. */
const ROLLUP_BATCH = 50;

@Injectable()
export class InfraCollector implements OnModuleInit {
  private readonly logger = new Logger(InfraCollector.name);
  private readonly inFlight = new Set<string>();
  /** Previous poll's raw counters per target, for net/disk-IO rate math. */
  private readonly prev = new Map<string, Record<string, unknown>>();
  private concurrency = DEFAULT_CONCURRENCY;
  private readonly rolledUp = new RollupProgress();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly infra: InfraService,
    private readonly notifications: NotificationsService,
    private readonly activity: ActivityService,
    private readonly settings: SettingsService,
    private readonly realtime: RealtimeGateway,
    private readonly jobs: ClusterJobs,
  ) {}

  async onModuleInit(): Promise<void> {
    // Runtime-tunable knobs (fall back to env / defaults). Read once at boot,
    // mirroring PrintersService — a settings change takes effect on restart.
    const tickSec = await this.getNumberSetting("monitoring.tick_seconds", DEFAULT_TICK_SEC);
    this.concurrency = await this.getNumberSetting("monitoring.poll_concurrency", DEFAULT_CONCURRENCY);
    // Three cluster jobs, so each runs on one node at a time. `tick` is fixed-rate
    // on purpose: it can overlap itself and relies on the per-target inFlight set,
    // so one slow host never holds up the rest. Stagger the first tick so we
    // don't compete with boot / readiness.
    this.jobs.register({ name: "infra-tick", everyMs: Math.max(5_000, tickSec * 1000), initialDelayMs: 8_000, run: () => this.tick() });
    this.jobs.register({ name: "infra-rollup", everyMs: ROLLUP_MS, run: () => this.rollup() });
    this.jobs.register({ name: "infra-orphan-purge", everyMs: ORPHAN_PURGE_MS, initialDelayMs: 30_000, schedule: "fixed-delay", run: () => this.purgeOrphans() });
    this.jobs.register({ name: "infra-prune", everyMs: PRUNE_MS, initialDelayMs: 5 * 60_000, run: () => this.prune() });
  }

  private async getNumberSetting(key: string, fallback: number): Promise<number> {
    const raw = await this.settings.get(key);
    return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
  }

  private async tick(): Promise<void> {
    const rows = await this.db.select().from(infraTargets).where(eq(infraTargets.enabled, true));
    const now = Date.now();
    const due = rows.filter((r) => {
      if (this.inFlight.has(r.id)) return false;
      if (!r.lastPolledAt) return true;
      return (now - r.lastPolledAt.getTime()) / 1000 >= r.intervalSec;
    });
    if (due.length === 0) return;

    let idx = 0;
    const workers = Array.from({ length: Math.min(this.concurrency, due.length) }, async () => {
      while (idx < due.length) {
        const target = due[idx++]!;
        this.inFlight.add(target.id);
        try {
          await this.pollTarget(target);
        } catch (err) {
          this.logger.warn(`poll ${target.name} (${target.id}) failed: ${(err as Error).message}`);
        } finally {
          this.inFlight.delete(target.id);
        }
      }
    });
    await Promise.all(workers);
  }

  /**
   * Force an immediate poll of one target, bypassing the interval-due check —
   * used by InfraUpdaterService right after an update run finishes, so the
   * "updates available" badge clears promptly instead of waiting out the
   * target's normal interval. Best-effort: silently skipped if a scheduled
   * poll for this target is already in flight, same as a tick() skip.
   */
  async pollNow(targetId: string): Promise<void> {
    if (this.inFlight.has(targetId)) return;
    const [row] = await this.db.select().from(infraTargets).where(eq(infraTargets.id, targetId)).limit(1);
    if (!row || !row.enabled) return;
    this.inFlight.add(targetId);
    try {
      await this.pollTarget(row);
    } catch (err) {
      this.logger.warn(`pollNow ${row.name} (${row.id}) failed: ${(err as Error).message}`);
    } finally {
      this.inFlight.delete(targetId);
    }
  }

  private async loadContext(target: typeof infraTargets.$inferSelect): Promise<CollectContext> {
    const credential = await this.infra.getCredential(target.id);
    return {
      targetId: target.id,
      host: target.host,
      options: (target.options as CollectContext["options"]) ?? {},
      credential,
      knownHostKey: target.knownHostKey ?? null,
      prev: this.prev.get(target.id) ?? null,
    };
  }

  private async pollTarget(target: typeof infraTargets.$inferSelect): Promise<void> {
    let ctx: CollectContext;
    try {
      ctx = await this.loadContext(target);
    } catch (err) {
      if (!(err instanceof UnreadableSecretError)) throw err;
      // Say so on the host itself, instead of leaving it looking alive on whatever it last reported.
      await this.db.update(infraTargets).set({ lastError: err.message, lastPolledAt: new Date() }).where(eq(infraTargets.id, target.id));
      return;
    }
    const result: CollectResult = await collect(ctx, target.os, target.capabilities as string[]);

    if (result.prev) this.prev.set(target.id, result.prev);
    await this.writeResults(target, result);
  }

  /**
   * On-demand service inventory for the "discover" picker on the target's
   * Services card — a one-off SSH probe, not part of the regular poll cycle.
   */
  async discoverServices(targetId: string): Promise<InfraDiscoveredService[]> {
    const [row] = await this.db.select().from(infraTargets).where(eq(infraTargets.id, targetId)).limit(1);
    if (!row) throw new NotFoundException("Infrastructure target not found");
    const ctx = await this.loadContext(row);
    try {
      return await discoverHostServices(ctx, row.os);
    } catch (err) {
      // Surface the real SSH/connect failure (e.g. auth, timeout) rather than
      // a bare 500 — the picker's error line shows this verbatim.
      throw new BadRequestException((err as Error).message || "Service discovery failed");
    }
  }

  private async writeResults(
    target: typeof infraTargets.$inferSelect,
    result: CollectResult,
  ): Promise<void> {
    const now = new Date();

    // The target may have been deleted while it was being polled: record and announce nothing.
    const [still] = await this.db.select({ id: infraTargets.id }).from(infraTargets).where(eq(infraTargets.id, target.id)).limit(1);
    if (!still) return;

    if (result.ok) {
      // Target-level time-series row.
      await this.db.insert(infraMetricSamples).values({
        targetId: target.id,
        entityKind: "target",
        entityId: "",
        ts: now,
        cpuPct: result.target.cpuPct,
        memPct: result.target.memPct,
        diskPctMax: result.target.diskPctMax,
        // The totals are added up here: summing the device arrays inside the rollup query is far too slow.
        metrics: { ...result.target.metrics, ...flowTotals(result.target.metrics) },
      });

      // One of each: a statement may not write the same row twice. The last one listed wins.
      const entities = [...new Map(result.entities.map((e) => [`${e.entityKind}\0${e.externalId}`, e])).values()];

      // Entity time-series rows (batched).
      const entitySamples = entities
        .filter((e) => e.sample)
        .map((e) => ({
          targetId: target.id,
          entityKind: e.entityKind,
          entityId: e.externalId,
          ts: now,
          cpuPct: e.sample!.cpuPct,
          memPct: e.sample!.memPct,
          diskPctMax: e.sample!.diskPctMax,
          metrics: e.sample!.metrics,
        }));
      if (entitySamples.length) await this.db.insert(infraMetricSamples).values(entitySamples);

      // Upsert discovered entities, then mark anything not seen this poll absent. In that order, so a reader never
      // catches everything absent halfway through.
      const rows = entities.map((e) => ({
        targetId: target.id,
        entityKind: e.entityKind,
        externalId: e.externalId,
        name: e.name,
        groupKey: e.groupKey ?? null,
        status: e.status,
        health: e.health ?? null,
        state: e.state,
        present: true,
        lastSeenAt: now,
      }));
      for (let i = 0; i < rows.length; i += ENTITY_BATCH) {
        await this.db
          .insert(infraEntities)
          .values(rows.slice(i, i + ENTITY_BATCH))
          .onConflictDoUpdate({
            target: [infraEntities.targetId, infraEntities.entityKind, infraEntities.externalId],
            set: {
              name: sql`excluded.name`,
              groupKey: sql`excluded.group_key`,
              status: sql`excluded.status`,
              health: sql`excluded.health`,
              state: sql`excluded.state`,
              present: sql`excluded.present`,
              lastSeenAt: sql`excluded.last_seen_at`,
            },
          });
      }
      // A kind this poll failed to list says nothing about what is gone.
      const skipped = result.skippedKinds ?? [];
      await this.db
        .update(infraEntities)
        .set({ present: false })
        .where(
          and(
            eq(infraEntities.targetId, target.id),
            eq(infraEntities.present, true),
            lt(infraEntities.lastSeenAt, now),
            skipped.length ? notInArray(infraEntities.entityKind, skipped) : undefined,
          ),
        );
    }

    const alertState = await this.dropRemovedRules(target, await this.trackReachability(target, result, now));

    // Denormalized current state on the target row.
    await this.db
      .update(infraTargets)
      .set({
        status: !result.ok ? "down" : result.warning ? "degraded" : "up",
        alertState,
        lastPolledAt: now,
        lastError: result.ok ? result.warning ?? null : result.error ?? "poll failed",
        lastSample: result.ok
          ? {
              cpuPct: result.target.cpuPct,
              memPct: result.target.memPct,
              diskPctMax: result.target.diskPctMax,
              metrics: result.target.metrics,
              ts: now.toISOString(),
            }
          : target.lastSample,
        // TOFU: persist the SSH host key the first time we see it.
        knownHostKey: !target.knownHostKey && result.hostKey ? result.hostKey : target.knownHostKey,
        updatedAt: now,
      })
      .where(eq(infraTargets.id, target.id));

    if (result.ok) await this.evaluateThresholds({ ...target, alertState }, result, now);

    // Nudge anyone watching the Infrastructure tab to pull fresh state. A
    // signal (not a delta) because the overview's up/degraded/down summary is
    // cheaper to recompute from a refetch than to reconcile field-by-field.
    this.realtime.toRoom("infra", "infra:update", { targetId: target.id });
    this.realtime.toRoom(`infra:${target.id}`, "infra:update", { targetId: target.id });
  }

  // ---- a host that does not answer ----

  /** Opens an incident once every poll has failed for `HOST_DOWN_AFTER_MS`, resolves it on the first good one. */
  private async trackReachability(target: typeof infraTargets.$inferSelect, result: CollectResult, now: Date): Promise<AlertStateMap> {
    const state = (target.alertState as AlertStateMap | null) ?? {};
    const { entry, action } = stepHostReachability(state[HOST_DOWN_RULE_ID], { ok: result.ok, restart: !target.lastPolledAt }, now);
    const link = `/monitoring/infra/${target.id}`;
    const openRow = and(eq(monitorIncidents.targetId, target.id), eq(monitorIncidents.ruleId, HOST_DOWN_RULE_ID), isNull(monitorIncidents.resolvedAt));

    if (action === "open") {
      // An incident may be open already although this row does not say so (a crash in between, a restored backup): keep it.
      let [inc] = await this.db.select({ id: monitorIncidents.id }).from(monitorIncidents).where(openRow).limit(1);
      if (!inc) {
        const why = (result.error ?? "no answer").slice(0, 300);
        [inc] = await this.db
          .insert(monitorIncidents)
          .values({
            targetId: target.id,
            ruleId: HOST_DOWN_RULE_ID,
            startedAt: new Date(entry!.breachingSince!),
            reason: `not answering: ${why}`,
            detail: { severity: "critical" },
          })
          .returning({ id: monitorIncidents.id });
        await this.fanOut("infra.alert.opened", `${target.name} is not answering`, why, link, target.id);
      }
      return withHostEntry(state, { ...entry!, open: true, incidentId: inc?.id ?? null });
    }
    if (action === "resolve") {
      const closed = await this.db.update(monitorIncidents).set({ resolvedAt: now }).where(openRow).returning({ startedAt: monitorIncidents.startedAt });
      if (closed[0]) {
        const minutes = Math.max(1, Math.round((now.getTime() - closed[0].startedAt.getTime()) / 60_000));
        await this.fanOut("infra.alert.resolved", `${target.name} is answering again`, `It was away for ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, link, target.id);
      }
    }
    return withHostEntry(state, entry);
  }

  /**
   * The alert state without rules the host no longer has, their open incidents ended. Saving a host does this too
   * (`InfraService.update`); here it catches a rule removed while a poll was running, and incidents left open by releases
   * that did not do it. Runs for a host that does not answer as well: its rules are not evaluated then.
   */
  private async dropRemovedRules(target: typeof infraTargets.$inferSelect, state: AlertStateMap): Promise<AlertStateMap> {
    const ruleIds = ((target.thresholds as InfraThresholdRule[] | null) ?? []).map((r) => r.id);
    const removed = Object.keys(state).filter((id) => !id.startsWith("host:") && !ruleIds.includes(id));
    if (removed.length === 0) return state;
    if (removed.some((id) => state[id]?.open)) await this.infra.closeIncidentsWithoutRule(target.id, ruleIds);
    return Object.fromEntries(Object.entries(state).filter(([id]) => !removed.includes(id)));
  }

  // ---- threshold alerting (reuses monitor_incidents + notifications + activity) ----

  private async evaluateThresholds(
    target: typeof infraTargets.$inferSelect,
    result: CollectResult,
    now: Date,
  ): Promise<void> {
    const rules = (target.thresholds as InfraThresholdRule[]) ?? [];
    if (rules.length === 0) return;
    const state = { ...((target.alertState as Record<string, AlertEntry>) ?? {}) };
    let changed = false;
    let degraded = false;

    for (const rule of rules) {
      // v1 evaluates target-level scalars + dotted metric paths.
      const value = resolveMetric(result.target, rule.metricPath);
      if (value === null) continue;
      const breaching = compare(value, rule.op, rule.value);
      const entry: AlertEntry = state[rule.id] ?? { breachingSince: null, open: false, incidentId: null };

      if (breaching) {
        degraded = true;
        if (!entry.breachingSince) entry.breachingSince = now.toISOString();
        const heldMs = now.getTime() - new Date(entry.breachingSince).getTime();
        if (!entry.open && heldMs >= rule.forSec * 1000) {
          const incidentId = await this.openIncident(target, rule, value);
          entry.open = true;
          entry.incidentId = incidentId;
        }
        state[rule.id] = entry;
        changed = true;
      } else if (entry.breachingSince || entry.open) {
        if (entry.open) await this.resolveIncident(target, rule, entry.incidentId, value);
        state[rule.id] = { breachingSince: null, open: false, incidentId: null };
        changed = true;
      }
    }

    const patch: Partial<typeof infraTargets.$inferInsert> = {};
    if (changed) patch.alertState = state;
    // Reflect an active breach as "degraded" without masking a hard "down".
    if (degraded && target.status !== "down") patch.status = "degraded";
    if (Object.keys(patch).length) {
      await this.db.update(infraTargets).set(patch).where(eq(infraTargets.id, target.id));
    }
  }

  private async openIncident(
    target: typeof infraTargets.$inferSelect,
    rule: InfraThresholdRule,
    observed: number,
  ): Promise<string | null> {
    const reason = `${rule.metricPath} ${rule.op} ${rule.value} (observed ${round(observed)})`;
    const [inc] = await this.db
      .insert(monitorIncidents)
      .values({
        targetId: target.id,
        ruleId: rule.id,
        reason,
        detail: { metric: rule.metricPath, op: rule.op, threshold: rule.value, observed, severity: rule.severity },
      })
      .returning();
    const title = `${target.name}: ${rule.metricPath} ${rule.op} ${rule.value}`;
    const body = `Observed ${round(observed)} (${rule.severity}).`;
    await this.fanOut("infra.alert.opened", title, body, `/monitoring/infra/${target.id}`, target.id);
    return inc?.id ?? null;
  }

  private async resolveIncident(
    target: typeof infraTargets.$inferSelect,
    rule: InfraThresholdRule,
    incidentId: string | null,
    observed: number,
  ): Promise<void> {
    if (incidentId) {
      await this.db
        .update(monitorIncidents)
        .set({ resolvedAt: new Date() })
        .where(eq(monitorIncidents.id, incidentId));
    }
    const title = `${target.name}: ${rule.metricPath} recovered`;
    const body = `Back within threshold (observed ${round(observed)}).`;
    await this.fanOut("infra.alert.resolved", title, body, `/monitoring/infra/${target.id}`, target.id);
  }

  private async fanOut(kind: string, title: string, body: string, link: string, targetId: string): Promise<void> {
    try {
      // Maintenance mode silences the notification fan-out only; the incident
      // and the activity-feed entry below still record so history is intact.
      const silenced = await maintenanceActive(this.settings);
      const recipientIds = silenced ? [] : await this.infra.monitoringRecipientIds();
      if (recipientIds.length) {
        await this.notifications.createMany(
          recipientIds.map((id) => ({ recipientUserId: id, kind, title, body, link })),
        );
      }
      await this.activity.record({
        actorUserId: null,
        action: kind,
        resourceType: "infra_target",
        resourceId: targetId,
        title,
        summary: body,
        link,
      });
    } catch (err) {
      this.logger.warn(`infra alert fan-out failed: ${(err as Error).message}`);
    }
  }

  // ---- retention ----

  /** Drop raw samples, rollups and long-gone entities past their retention window. */
  async prune(): Promise<void> {
    const day = 86_400_000;
    const now = Date.now();
    const raw = await this.pruneBatches(
      (cutoff) => sql`
        DELETE FROM infra_metric_samples
        WHERE (target_id, entity_kind, entity_id, ts) IN (
          SELECT target_id, entity_kind, entity_id, ts FROM infra_metric_samples
          WHERE ts < ${cutoff} LIMIT ${PRUNE_BATCH}
        )`,
      new Date(now - RETAIN_RAW_DAYS * day),
    );
    let rollups = 0;
    for (const [bucket, days] of [["5m", RETAIN_5M_DAYS], ["1h", RETAIN_1H_DAYS]] as const) {
      rollups += await this.pruneBatches(
        (cutoff) => sql`
          DELETE FROM infra_metric_rollups
          WHERE (target_id, entity_kind, entity_id, bucket, ts) IN (
            SELECT target_id, entity_kind, entity_id, bucket, ts FROM infra_metric_rollups
            WHERE bucket = ${bucket} AND ts < ${cutoff} LIMIT ${PRUNE_BATCH}
          )`,
        new Date(now - days * day),
      );
    }
    const gone = await this.pruneBatches(
      (cutoff) => sql`
        DELETE FROM infra_entities
        WHERE id IN (
          SELECT id FROM infra_entities
          WHERE present = false AND last_seen_at < ${cutoff} LIMIT ${PRUNE_BATCH}
        )`,
      new Date(now - RETAIN_GONE_ENTITY_DAYS * day),
    );
    if (raw + rollups + gone > 0) this.logger.log(`pruned ${raw} raw samples, ${rollups} rollups, ${gone} gone entities`);
  }

  /**
   * Remove the history of deleted hosts and services, in short batches so it may take as long as it needs. The parents
   * present in a table are walked one index seek at a time, which stays cheap however many rows there are.
   */
  async purgeOrphans(): Promise<void> {
    for (const t of ORPHANABLE) {
      const table = sql.raw(t.table);
      const column = sql.raw(t.column);
      const key = sql.raw(t.key);
      let after: string | null = null;
      for (;;) {
        const next: unknown = await this.db.execute(
          after === null
            ? sql`SELECT ${column} AS id FROM ${table} ORDER BY ${column} LIMIT 1`
            : sql`SELECT ${column} AS id FROM ${table} WHERE ${column} > ${after} ORDER BY ${column} LIMIT 1`,
        );
        const id: string | undefined = (next as { rows: Array<{ id: string }> }).rows[0]?.id;
        if (!id) break;
        after = id;
        const parent = await this.db.execute(sql`SELECT 1 FROM ${sql.raw(t.parent)} WHERE id = ${id}`);
        if ((parent as unknown as { rows: unknown[] }).rows.length) continue;
        const removed = await this.pruneBatches(
          () => sql`
            DELETE FROM ${table}
            WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE ${column} = ${id} LIMIT ${PRUNE_BATCH})`,
          new Date(),
        );
        this.logger.log(`removed ${removed} rows of ${t.table} left by a deleted ${t.parent === "infra_targets" ? "host" : "service"}`);
      }
    }
  }

  /**
   * Run a batched DELETE until it removes less than a full batch (or the
   * per-pass cap is hit). `DELETE ... LIMIT` is CockroachDB-only, so each
   * batch deletes by primary key through a LIMITed subquery instead.
   */
  private async pruneBatches(stmt: (cutoff: Date) => ReturnType<typeof sql>, cutoff: Date): Promise<number> {
    let total = 0;
    for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
      const res = await this.db.execute(stmt(cutoff));
      const n = (res as { rowCount?: number | null }).rowCount ?? 0;
      total += n;
      if (n < PRUNE_BATCH) break;
    }
    return total;
  }

  // ---- rollups ----

  /**
   * Aggregate raw samples into 5m and 1h min/avg/max buckets. Server-side
   * INSERT..SELECT..GROUP BY so no rows travel to Node; ON CONFLICT keeps the
   * most-recent aggregate for buckets still filling.
   *
   * A statement names the series it covers (one host, one kind, up to `ROLLUP_BATCH` ids), so the database reads one
   * contiguous range of the primary key for each. A single statement over all series reads through the `ts` index and then
   * looks every row up on its own: about a millisecond a row on network storage, which passed the query timeout.
   *
   * `RollupProgress` starts each run at the oldest bucket that can still have changed; a series with nothing stored since
   * then is not touched.
   */
  private async rollup(): Promise<void> {
    await this.rolledUp.run(300, 15 * 60_000, (since) => this.rollupBucket("5m", 300, since));
    await this.rolledUp.run(3600, 2 * 3_600_000, (since) => this.rollupBucket("1h", 3600, since));
  }

  private async rollupBucket(bucket: string, seconds: number, since: Date): Promise<void> {
    const series = await this.db
      .selectDistinct({ targetId: infraMetricSamples.targetId, entityKind: infraMetricSamples.entityKind, entityId: infraMetricSamples.entityId })
      .from(infraMetricSamples)
      .where(gte(infraMetricSamples.ts, since));
    const groups = new Map<string, { targetId: string; entityKind: string; entityIds: string[] }>();
    for (const { targetId, entityKind, entityId } of series) {
      const key = `${targetId} ${entityKind}`;
      const group = groups.get(key) ?? { targetId, entityKind, entityIds: [] };
      group.entityIds.push(entityId);
      groups.set(key, group);
    }
    for (const { entityIds, ...group } of groups.values()) {
      for (let i = 0; i < entityIds.length; i += ROLLUP_BATCH) {
        await this.rollupSeries({ ...group, entityIds: entityIds.slice(i, i + ROLLUP_BATCH) }, bucket, seconds, since);
      }
    }
  }

  private async rollupSeries(
    of: { targetId: string; entityKind: string; entityIds: string[] },
    bucket: string,
    seconds: number,
    since: Date,
  ): Promise<void> {
    // Compute the bucket start in an inner subquery under a distinct name
    // (bucket_ts), then GROUP BY that plain column. Doing the flooring inline in
    // both the SELECT (aliased AS ts) and the GROUP BY made CockroachDB fail to
    // match the grouped expression to the projection — because the alias `ts`
    // collided with the raw source column `ts` the expression references — so it
    // reported `column "ts" must appear in the GROUP BY clause`. Grouping by a
    // pre-computed, differently-named column removes the ambiguity and is
    // portable to both Cockroach and Postgres.
    await this.db.execute(sql`
      INSERT INTO infra_metric_rollups (target_id, entity_kind, entity_id, bucket, ts, metrics, samples)
      SELECT
        target_id, entity_kind, entity_id, ${bucket} AS bucket,
        bucket_ts AS ts,
        jsonb_build_object(
          'cpuPct', jsonb_build_object('min', min(cpu_pct), 'avg', avg(cpu_pct), 'max', max(cpu_pct)),
          'memPct', jsonb_build_object('min', min(mem_pct), 'avg', avg(mem_pct), 'max', max(mem_pct)),
          'diskPctMax', jsonb_build_object('min', min(disk_pct_max), 'avg', avg(disk_pct_max), 'max', max(disk_pct_max)),
          'loadOne', jsonb_build_object('min', min(load_one), 'avg', avg(load_one), 'max', max(load_one)),
          'loadFive', jsonb_build_object('min', min(load_five), 'avg', avg(load_five), 'max', max(load_five)),
          'loadFifteen', jsonb_build_object('min', min(load_fifteen), 'avg', avg(load_fifteen), 'max', max(load_fifteen)),
          'temperatureC', jsonb_build_object('min', min(temp_c), 'avg', avg(temp_c), 'max', max(temp_c)),
          'memUsedBytes', jsonb_build_object('min', min(mem_used), 'avg', avg(mem_used), 'max', max(mem_used)),
          'memTotalBytes', jsonb_build_object('min', min(mem_total), 'avg', avg(mem_total), 'max', max(mem_total)),
          'diskUsedBytes', jsonb_build_object('min', min(disk_used), 'avg', avg(disk_used), 'max', max(disk_used)),
          'diskTotalBytes', jsonb_build_object('min', min(disk_total), 'avg', avg(disk_total), 'max', max(disk_total)),
          'netRxBytesPerSec', jsonb_build_object('min', min(net_rx), 'avg', avg(net_rx), 'max', max(net_rx)),
          'netTxBytesPerSec', jsonb_build_object('min', min(net_tx), 'avg', avg(net_tx), 'max', max(net_tx)),
          'diskReadBytesPerSec', jsonb_build_object('min', min(disk_read), 'avg', avg(disk_read), 'max', max(disk_read)),
          'diskWriteBytesPerSec', jsonb_build_object('min', min(disk_write), 'avg', avg(disk_write), 'max', max(disk_write)),
          'diskMount', (array_agg(disk_mount ORDER BY sample_ts DESC))[1]
        ) AS metrics,
        count(*)::int AS samples
      FROM (
        SELECT
          target_id, entity_kind, entity_id, cpu_pct, mem_pct, disk_pct_max,
          (metrics->'load'->>'one')::float8 AS load_one,
          (metrics->'load'->>'five')::float8 AS load_five,
          (metrics->'load'->>'fifteen')::float8 AS load_fifteen,
          (metrics->>'temperatureC')::float8 AS temp_c,
          (metrics->'memory'->>'usedBytes')::float8 AS mem_used,
          (metrics->'memory'->>'totalBytes')::float8 AS mem_total,
          (metrics->'busiestFs'->>'usedBytes')::float8 AS disk_used,
          (metrics->'busiestFs'->>'totalBytes')::float8 AS disk_total,
          metrics->'busiestFs'->>'mount' AS disk_mount,
          (metrics->>'netRxBytesPerSec')::float8 AS net_rx,
          (metrics->>'netTxBytesPerSec')::float8 AS net_tx,
          (metrics->>'diskReadBytesPerSec')::float8 AS disk_read,
          (metrics->>'diskWriteBytesPerSec')::float8 AS disk_write,
          ts AS sample_ts,
          to_timestamp(floor(extract('epoch' from ts)::float8 / ${seconds}) * ${seconds})::timestamp AS bucket_ts
        FROM infra_metric_samples
        WHERE target_id = ${of.targetId} AND entity_kind = ${of.entityKind}
          AND entity_id IN (${sql.join(of.entityIds.map((id) => sql`${id}`), sql`, `)}) AND ts >= ${since}
      ) s
      GROUP BY target_id, entity_kind, entity_id, bucket_ts
      ON CONFLICT (target_id, entity_kind, entity_id, bucket, ts)
      DO UPDATE SET metrics = excluded.metrics, samples = excluded.samples
    `);
  }
}

/** Network and disk I/O rates summed over a sample's devices, for the rollups. A rate with no reading is left out. */
export function flowTotals(metrics: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, list, field] of [
    ["netRxBytesPerSec", "interfaces", "rxBytesPerSec"],
    ["netTxBytesPerSec", "interfaces", "txBytesPerSec"],
    ["diskReadBytesPerSec", "disks", "readBytesPerSec"],
    ["diskWriteBytesPerSec", "disks", "writeBytesPerSec"],
  ] as const) {
    const devices = metrics[list];
    if (!Array.isArray(devices)) continue;
    const rates = (devices as Array<Record<string, unknown>>).map((d) => d[field]).filter((v): v is number => typeof v === "number");
    if (rates.length) out[key] = rates.reduce((a, b) => a + b, 0);
  }
  return out;
}

function resolveMetric(
  target: CollectResult["target"],
  path: string,
): number | null {
  if (path === "cpuPct") return target.cpuPct;
  if (path === "memPct") return target.memPct;
  if (path === "diskPctMax") return target.diskPctMax;
  // Dotted path into the metrics blob, e.g. "load.one".
  let cur: unknown = target.metrics;
  for (const part of path.split(".")) {
    if (cur && typeof cur === "object" && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return null;
    }
  }
  return typeof cur === "number" ? cur : null;
}

function compare(a: number, op: InfraThresholdRule["op"], b: number): boolean {
  switch (op) {
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case "==":
      return a === b;
    default:
      return false;
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
