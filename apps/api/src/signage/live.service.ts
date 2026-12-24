import { ConflictException, Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { and, eq, isNotNull, isNull, lt, lte, ne, or } from "drizzle-orm";
import {
  SIGNAGE_KEYS,
  SIGNAGE_LIVE_DEFAULT_MAX_MINUTES,
  liveStep,
  proPresenterTimerRunning,
  signageLiveProblem,
  type SignageLiveAllResult,
  type SignageLiveStatus,
  type SignageLiveTarget,
  type SignageLiveTimerSource,
  type SignageLiveTimers,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageLiveStates, signageScreens } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { SettingsService } from "../settings/settings.service";
import { NotificationsService } from "../notifications/notifications.service";
import { maintenanceActive } from "../monitors/maintenance";
import { PropresenterService } from "../propresenter/propresenter.service";
import { SignageService, type ScreenRow } from "./signage.service";
import { SignageDevices, mapLimit } from "./devices.service";

type StateRow = typeof signageLiveStates.$inferSelect;

const WATCH_MS = 1_000;
const IDLE_MS = 10_000;
/** Longer than the slowest switch (two SSH commands of 30 s each, and the Roku fallback). */
const CLAIM_MS = 90_000;
const RETRY_MS = 5_000;
/** How long one look waits for a ProPresenter that answered last time, and for one that did not. */
const TIMERS_WAIT_MS = 1_500;
const TIMERS_AWAY_WAIT_MS = 250;
/** A late answer older than this is thrown away: another node may have been watching meanwhile, and the timer has moved on. */
const TIMERS_STALE_MS = 10_000;
const NO_TIMERS: SignageLiveTimers = { configured: true, reachable: false, error: null, timers: [] };

/** One ProPresenter as the watcher knows it: a question under way, an answer that came too late for its look, and how the last went. */
interface TimerWatch {
  asking: boolean;
  answer: SignageLiveTimers | null;
  answeredAt: number;
  ok: boolean;
}
export const LIVE_MAX_ATTEMPTS = 3;
/** A switch nobody carried out for this long (the dashboard was down) is dropped: the moment has passed. */
const STALE_MS = 5 * 60_000;

const REASONS: Record<string, string> = {
  timer_started: "the timer started",
  timer_stopped: "the timer stopped",
  max_time: "the time limit was reached",
  manual: "someone pressed the button",
};

/**
 * Live feed switching (docs/signage.md "Live feed"). The `signage-live` job reads ProPresenter's timers about once a second and
 * decides with `liveStep`; the buttons decide by hand. A decision raises `seq` on the screen's state row, and `apply` carries
 * it out under a claim, so one TV is never switched by two workers at once and the latest decision is always the last sent.
 */
@Injectable()
export class SignageLive implements OnModuleInit {
  private readonly logger = new Logger(SignageLive.name);
  private following = false;
  private readonly watched = new Map<string, TimerWatch>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly content: SignageService,
    private readonly devices: SignageDevices,
    private readonly propresenter: PropresenterService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({
      name: "signage-live",
      everyMs: () => Promise.resolve(this.following ? WATCH_MS : IDLE_MS),
      initialDelayMs: 15_000,
      schedule: "fixed-delay",
      run: async () => {
        // The switches run on their own: a slow TV must not stop the timer being watched.
        for (const id of await this.watch()) void this.apply(id).catch((err: unknown) => this.logger.warn(`live switch: ${(err as Error).message}`));
      },
    });
  }

  timers(): Promise<SignageLiveTimerSource[]> {
    return this.propresenter.allTimers();
  }

  /**
   * The timers of one ProPresenter for this look. One that is off or slow takes its full time-out to say so, and must not delay
   * the screens that follow another: the look goes on without it (which switches nothing) and a late answer counts next time.
   */
  private async look(id: string | null): Promise<SignageLiveTimers> {
    const key = id ?? "";
    const w = this.watched.get(key) ?? { asking: false, answer: null, answeredAt: 0, ok: true };
    this.watched.set(key, w);
    if (w.answer && Date.now() - w.answeredAt > TIMERS_STALE_MS) w.answer = null;
    if (!w.answer) {
      let done: () => void = () => undefined;
      const answered = new Promise<void>((resolve) => (done = resolve));
      if (!w.asking) {
        w.asking = true;
        void this.propresenter
          .timersOf(id)
          .catch((err: unknown): SignageLiveTimers => ({ ...NO_TIMERS, error: (err as Error).message }))
          .then((t) => {
            w.asking = false;
            w.answer = t;
            w.answeredAt = Date.now();
            w.ok = t.reachable;
            done();
          });
      }
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([answered, new Promise<void>((resolve) => (timeout = setTimeout(resolve, w.ok ? TIMERS_WAIT_MS : TIMERS_AWAY_WAIT_MS)))]);
      clearTimeout(timeout);
    }
    const t = w.answer;
    w.answer = null;
    if (!t) w.ok = false;
    return t ?? NO_TIMERS;
  }

  async maxMinutes(): Promise<number> {
    const raw = await this.settings.get(SIGNAGE_KEYS.liveMaxMinutes);
    const n = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : SIGNAGE_LIVE_DEFAULT_MAX_MINUTES;
  }

  private async liveScreens(): Promise<ScreenRow[]> {
    return this.db.select().from(signageScreens).where(and(eq(signageScreens.enabled, true), isNotNull(signageScreens.liveInput)));
  }

  /** One look at every screen with a live feed. Returns the screens that have a switch waiting to be carried out. */
  async watch(now: Date = new Date()): Promise<string[]> {
    const screens = (await this.liveScreens()).filter((s) => !signageLiveProblem(s));
    this.following = screens.length > 0;
    if (!screens.length) return [];
    const machines = [...new Set(screens.filter((s) => s.liveTimerUuid).map((s) => s.liveProPresenterId))];
    const timers = new Map(await Promise.all(machines.map(async (id) => [id, await this.look(id)] as const)));
    const max = await this.maxMinutes();
    const states = new Map((await this.db.select().from(signageLiveStates)).map((r) => [r.screenId, r]));
    const due: string[] = [];
    for (const s of screens) {
      const prev = states.get(s.id) ?? null;
      const timer = s.liveTimerUuid ? timers.get(s.liveProPresenterId)?.timers.find((t) => t.uuid === s.liveTimerUuid) : undefined;
      const running = timer ? proPresenterTimerRunning(timer.state) : null;
      const step = liveStep(
        prev ? { target: prev.target as SignageLiveTarget, timerRunning: prev.timerRunning, liveSince: prev.liveSince } : null,
        running,
        now,
        max,
      );
      let pending = !!prev && prev.seq !== prev.appliedSeq && (!prev.retryAt || prev.retryAt <= now) && (!prev.claimedUntil || prev.claimedUntil < now);
      if (step.switchTo) {
        if (await this.decide(s.id, prev, step.switchTo.target, step.switchTo.reason, step.memory.timerRunning, step.memory.liveSince, now)) pending = true;
      } else if (!prev) {
        if (step.memory.timerRunning !== null) await this.db.insert(signageLiveStates).values({ screenId: s.id, timerRunning: step.memory.timerRunning }).onConflictDoNothing();
      } else if (step.memory.timerRunning !== prev.timerRunning) {
        await this.db.update(signageLiveStates).set({ timerRunning: step.memory.timerRunning }).where(and(eq(signageLiveStates.screenId, s.id), eq(signageLiveStates.seq, prev.seq)));
      }
      if (pending) due.push(s.id);
    }
    return due;
  }

  /** Store a decision to switch. False when someone else decided meanwhile (the next look sees theirs). */
  private async decide(screenId: string, prev: StateRow | null, target: SignageLiveTarget, reason: string, timerRunning: boolean | null, liveSince: Date | null, now: Date): Promise<boolean> {
    const set = { target, reason, timerRunning, liveSince, decidedAt: now, attempts: 0, retryAt: null };
    const rows = prev
      ? await this.db
          .update(signageLiveStates)
          .set({ ...set, seq: prev.seq + 1 })
          .where(and(eq(signageLiveStates.screenId, screenId), eq(signageLiveStates.seq, prev.seq)))
          .returning({ id: signageLiveStates.screenId })
      : await this.db.insert(signageLiveStates).values({ screenId, ...set, seq: 1 }).onConflictDoNothing().returning({ id: signageLiveStates.screenId });
    return rows.length > 0;
  }

  /** Carry out the screen's waiting switch, and any decided while doing so. null = nothing to do, or another worker has it. */
  async apply(screenId: string, now: () => Date = () => new Date()): Promise<{ ok: boolean; message: string } | null> {
    const start = now();
    const [claimed] = await this.db
      .update(signageLiveStates)
      .set({ claimedUntil: new Date(start.getTime() + CLAIM_MS) })
      .where(
        and(
          eq(signageLiveStates.screenId, screenId),
          ne(signageLiveStates.seq, signageLiveStates.appliedSeq),
          or(isNull(signageLiveStates.claimedUntil), lt(signageLiveStates.claimedUntil, start)),
          or(isNull(signageLiveStates.retryAt), lte(signageLiveStates.retryAt, start)),
        ),
      )
      .returning();
    if (!claimed) return null;
    let row: StateRow = claimed;
    let result: { ok: boolean; message: string } | null = null;
    try {
      // Bounded, so a timer flapping faster than the TV answers cannot keep one worker here for ever.
      for (let i = 0; i < 5; i++) {
        const seq = row.seq;
        const target = row.target as SignageLiveTarget;
        const stale = now().getTime() - row.decidedAt.getTime() > STALE_MS;
        result = stale ? { ok: false, message: "Not sent: the dashboard could not carry it out in time." } : await this.send(screenId, target);
        const attempts = row.attempts + 1;
        const giveUp = result.ok || stale || attempts >= LIVE_MAX_ATTEMPTS;
        const [after] = await this.db
          .update(signageLiveStates)
          .set({ claimedUntil: new Date(now().getTime() + CLAIM_MS), lastAt: now(), lastTarget: target, lastReason: row.reason, lastOk: result.ok, lastMessage: result.message.slice(0, 500) })
          .where(eq(signageLiveStates.screenId, screenId))
          .returning();
        if (!after) break;
        const [done] = await this.db
          .update(signageLiveStates)
          .set(giveUp ? { appliedSeq: seq, attempts: 0, retryAt: null } : { attempts, retryAt: new Date(now().getTime() + RETRY_MS) })
          .where(and(eq(signageLiveStates.screenId, screenId), eq(signageLiveStates.seq, seq)))
          .returning();
        if (done) {
          if (giveUp && !result.ok) await this.tellFailed(screenId, target, row.reason, result.message);
          break;
        }
        // Decided again while this one was being sent: send the new one.
        row = after;
      }
    } finally {
      await this.db.update(signageLiveStates).set({ claimedUntil: null }).where(eq(signageLiveStates.screenId, screenId));
    }
    return result;
  }

  /** Tell the TV. A TV in standby is left alone: switching inputs must never turn one on. */
  private async send(screenId: string, target: SignageLiveTarget): Promise<{ ok: boolean; message: string }> {
    try {
      const s = await this.content.screenRow(screenId);
      const problem = signageLiveProblem(s);
      const input = target === "live" ? s.liveInput : s.hdmiInput;
      if (problem || !input || !s.liveInput) return { ok: false, message: problem ?? "This screen has no live feed input." };
      // Only a Pi can say whether the TV is on. A TV that cannot say is switched anyway.
      const state = await this.devices.screenTv(screenId, "state").catch(() => null);
      if (state?.ok && (state.output as { power?: string } | undefined)?.power === "standby") return { ok: true, message: "The TV is off, so its input was left alone." };
      const r = await this.devices.screenTv(screenId, "input", input);
      return { ok: r.ok, message: r.message };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  private async tellFailed(screenId: string, target: SignageLiveTarget, reason: string, message: string): Promise<void> {
    try {
      if (await maintenanceActive(this.settings)) return;
      const s = await this.content.screenRow(screenId);
      const title = `${s.name} did not switch to ${target === "live" ? "the live feed" : "the slides"}`;
      const body = `Use the TV remote. Wanted because ${REASONS[reason] ?? reason}. ${message}`;
      const to = await this.content.recipientIds();
      await this.notifications.createMany(to.map((u) => ({ recipientUserId: u, kind: "signage.live_failed", title, body, link: `/signage/screens/${screenId}` })));
    } catch (err) {
      this.logger.warn(`could not report a failed live switch: ${(err as Error).message}`);
    }
  }

  /** A button: switch this screen now and say how it went. */
  async switchScreen(screenId: string, target: SignageLiveTarget): Promise<{ ok: boolean; message: string }> {
    const s = await this.content.screenRow(screenId);
    if (!s.liveInput) throw new ConflictException("This screen has no live feed input. A Signage admin can add one under Edit.");
    const problem = signageLiveProblem(s);
    if (problem) throw new ConflictException(problem);
    if (!s.enabled) throw new ConflictException("This screen is switched off in the dashboard.");
    let stored = false;
    for (let i = 0; i < 3 && !stored; i++) {
      const [prev] = await this.db.select().from(signageLiveStates).where(eq(signageLiveStates.screenId, screenId));
      const now = new Date();
      stored = await this.decide(screenId, prev ?? null, target, "manual", prev?.timerRunning ?? null, target === "live" ? now : null, now);
    }
    if (!stored) throw new ConflictException("The screen is being switched right now; try again.");
    return (await this.apply(screenId)) ?? { ok: true, message: "Another switch of this TV is under way; this one follows it." };
  }

  /** Every screen with a live feed (or one screen group's). */
  async switchAll(target: SignageLiveTarget, groupId: string | null): Promise<SignageLiveAllResult> {
    const groups = await this.content.groupIdsByScreen();
    const screens = (await this.liveScreens()).filter((s) => !groupId || (groups.get(s.id) ?? []).includes(groupId));
    const results = await mapLimit(screens, 8, async (s) => {
      try {
        return { screenId: s.id, name: s.name, ...(await this.switchScreen(s.id, target)) };
      } catch (err) {
        return { screenId: s.id, name: s.name, ok: false, message: (err as Error).message };
      }
    });
    return { results };
  }

  /** What the screen's page shows: whether switching can work, the timer as it is now, and the last switch. */
  async status(screenId: string, now: Date = new Date()): Promise<SignageLiveStatus> {
    const s = await this.content.screenRow(screenId);
    const [state] = await this.db.select().from(signageLiveStates).where(eq(signageLiveStates.screenId, screenId));
    const problems: string[] = [];
    const config = signageLiveProblem(s);
    if (config) problems.push(config);
    let timer: SignageLiveStatus["timer"] = null;
    if (s.liveInput) {
      const device = (await this.content.deviceByScreen()).get(screenId);
      const pi = device && device.status === "active" && device.enabled;
      if (!pi && !(s.tvControl === "roku_ecp" && s.rokuIp)) problems.push("No working Pi drives this screen, and it is not a Roku TV with an address, so the TV cannot be switched.");
      if (!s.enabled) problems.push("The screen is switched off in the dashboard, so it is not switched.");
      if (s.liveTimerUuid) {
        const [pp, machine] = await Promise.all([this.propresenter.timersOf(s.liveProPresenterId), this.propresenter.nameOf(s.liveProPresenterId)]);
        const which = machine ? `ProPresenter "${machine}"` : "ProPresenter";
        const found = pp.timers.find((t) => t.uuid === s.liveTimerUuid);
        timer = {
          name: found?.name ?? s.liveTimerName ?? "the chosen timer",
          machine,
          proPresenter: !pp.configured ? "not_configured" : pp.reachable ? "ok" : "unreachable",
          found: !!found,
          running: found ? proPresenterTimerRunning(found.state) : null,
          error: pp.error,
        };
        if (!pp.configured) problems.push("The ProPresenter with the chosen timer is not set up (ProPresenter settings). Choose the timer again under Edit.");
        else if (!pp.reachable) problems.push(`${which} cannot be reached: ${pp.error ?? "no answer"}.`);
        else if (!found) problems.push(`${which} has no timer like the chosen one (${s.liveTimerName ?? "unnamed"}). Choose it again under Edit.`);
      }
    }
    const max = await this.maxMinutes();
    const liveSince = state?.target === "live" ? state.liveSince : null;
    return {
      enabled: !!s.liveInput,
      problems,
      timer,
      target: (state?.target as SignageLiveTarget | undefined) ?? "slides",
      liveSince: liveSince?.toISOString() ?? null,
      returnsAt: liveSince && max > 0 ? new Date(Math.max(now.getTime(), liveSince.getTime() + max * 60_000)).toISOString() : null,
      pending: !!state && state.seq !== state.appliedSeq,
      last: state?.lastAt
        ? { at: state.lastAt.toISOString(), target: state.lastTarget as SignageLiveTarget, reason: REASONS[state.lastReason ?? ""] ?? state.lastReason ?? "", ok: state.lastOk === true, message: state.lastMessage ?? "" }
        : null,
    };
  }
}
