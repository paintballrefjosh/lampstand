import { z } from "zod";

/**
 * Live feed switching (docs/signage.md "Live feed"). A screen with a live input can be switched to it by hand, or follow a
 * ProPresenter timer: running = the TV on the live input, stopped = back on the Pi's input. The rules here are pure; the
 * watcher (`signage-live`) and the buttons store what they decide and one worker per screen carries it out.
 */

export const SIGNAGE_LIVE_TARGETS = ["live", "slides"] as const;
export type SignageLiveTarget = (typeof SIGNAGE_LIVE_TARGETS)[number];

export const SIGNAGE_LIVE_DEFAULT_MAX_MINUTES = 90;

export const signageLiveSwitchSchema = z.object({ target: z.enum(SIGNAGE_LIVE_TARGETS) }).strict();
export const signageLiveAllSchema = z.object({ target: z.enum(SIGNAGE_LIVE_TARGETS), groupId: z.string().uuid().nullable().default(null) }).strict();

/** One timer as ProPresenter reports it on /v1/timers/current. */
export interface ProPresenterTimer {
  uuid: string;
  name: string;
  state: string;
}

/**
 * Whether a timer state means "running". null = a state we do not know, which changes nothing.
 * An elapsed-time timer reports `running` and `stopped`; the others come from timers with an end.
 */
export function proPresenterTimerRunning(state: string): boolean | null {
  const s = state.trim().toLowerCase();
  if (s === "running" || s === "overrunning" || s === "overran") return true;
  if (s === "stopped" || s === "complete") return false;
  return null;
}

/** Reads the /v1/timers/current answer; entries without an id are left out. null = not a timer list. */
export function parseProPresenterTimers(body: unknown): ProPresenterTimer[] | null {
  if (!Array.isArray(body)) return null;
  const out: ProPresenterTimer[] = [];
  for (const t of body as Array<{ id?: { uuid?: unknown; name?: unknown }; state?: unknown }>) {
    const uuid = t?.id?.uuid;
    if (typeof uuid !== "string" || !uuid) continue;
    out.push({ uuid, name: typeof t.id?.name === "string" ? t.id.name : uuid, state: typeof t.state === "string" ? t.state : "" });
  }
  return out;
}

export interface LiveMemory {
  /** What the screen was last told to show. */
  target: SignageLiveTarget;
  /** The timer as last seen; null = not seen yet. */
  timerRunning: boolean | null;
  liveSince: Date | null;
}

export type LiveReason = "timer_started" | "timer_stopped" | "max_time";

export interface LiveStep {
  memory: LiveMemory;
  /** Set when the TV has to be switched now. */
  switchTo: { target: SignageLiveTarget; reason: LiveReason } | null;
}

/**
 * One look at the timer. Only a CHANGE of the timer switches, so someone using the remote is left alone. `running` is null when
 * there is nothing to go on (no timer followed, ProPresenter unreachable, timer gone): then only the time limit applies.
 * The first sight of a timer that is not running is a baseline and switches nothing.
 */
export function liveStep(prev: LiveMemory | null, running: boolean | null, now: Date, maxMinutes: number): LiveStep {
  const m: LiveMemory = prev ? { ...prev } : { target: "slides", timerRunning: null, liveSince: null };
  let switchTo: LiveStep["switchTo"] = null;
  if (running !== null && running !== m.timerRunning) {
    if (running) switchTo = { target: "live", reason: "timer_started" };
    else if (m.timerRunning === true && m.target === "live") switchTo = { target: "slides", reason: "timer_stopped" };
    m.timerRunning = running;
  }
  if (!switchTo && m.target === "live" && maxMinutes > 0 && m.liveSince && now.getTime() - m.liveSince.getTime() >= maxMinutes * 60_000) {
    switchTo = { target: "slides", reason: "max_time" };
  }
  if (switchTo) {
    m.target = switchTo.target;
    m.liveSince = switchTo.target === "live" ? now : null;
  }
  return { memory: m, switchTo };
}

/** Why a screen cannot have a live input, in words; null = it can. */
export function signageLiveProblem(s: { tvControl: string; hdmiInput: string | null; liveInput: string | null; liveTimerUuid: string | null }): string | null {
  if (!s.liveInput) return s.liveTimerUuid ? "Choose the live feed input as well as the timer." : null;
  if (s.tvControl === "none") return "A live feed needs TV control (Roku or HDMI-CEC).";
  if (!s.hdmiInput) return "A live feed needs the TV input the Pi is plugged into, to switch back to.";
  if (s.hdmiInput === s.liveInput) return "The live feed input and the Pi's input must be different.";
  return null;
}

export interface SignageLiveTimers {
  configured: boolean;
  reachable: boolean;
  error: string | null;
  timers: ProPresenterTimer[];
}

/** The screen form's list: each ProPresenter computer and its timers. */
export interface SignageLiveTimerSource extends SignageLiveTimers {
  id: string;
  name: string;
}

export interface SignageLiveStatus {
  /** The screen has a live input. */
  enabled: boolean;
  /** Things that stop switching from working, in words. */
  problems: string[];
  /** null = the screen follows no timer. */
  timer: { name: string; /** The ProPresenter computer it is on. */ machine: string | null; proPresenter: "ok" | "unreachable" | "not_configured"; found: boolean; running: boolean | null; error: string | null } | null;
  target: SignageLiveTarget;
  liveSince: string | null;
  /** When the time limit switches back (null = not live, or no limit). */
  returnsAt: string | null;
  /** A switch is being carried out or waiting to be retried. */
  pending: boolean;
  last: { at: string; target: SignageLiveTarget; reason: string; ok: boolean; message: string } | null;
}

export interface SignageLiveAllResult {
  results: Array<{ screenId: string; name: string; ok: boolean; message: string }>;
}
