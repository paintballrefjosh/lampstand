import { SIGNAGE_CLOCK_ERROR_DEFAULT_S, SIGNAGE_CLOCK_WARN_DEFAULT_S } from "./settings";
import { SIGNAGE_LIMITS, type SignageDeviceProblem, type SignageDeviceStatus, type SignageEvidence, type SignagePiStatus } from "./schemas";
import { manifestEntryAt, manifestPowerAt, type SignageManifest } from "./compile";
import { formatTemperature, type TemperatureUnit } from "../temperature";

/**
 * Pure rules about Pis (docs/signage.md sections 2, 5, 6): recognizing one during discovery, what "needs attention" means,
 * identify codes, and the security settings as the Pi receives them.
 */

// ---------------------------------------------------------------- discovery

/** Raspberry Pi Ltd / Raspberry Pi Trading MAC prefixes (IEEE registry). */
export const RASPBERRY_PI_OUIS = ["B8:27:EB", "DC:A6:32", "E4:5F:01", "28:CD:C1", "D8:3A:DD", "2C:CF:67", "88:A2:9E"] as const;

export function normaliseMac(mac: string | null | undefined): string | null {
  if (!mac) return null;
  const hex = mac.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/../g)!.join(":");
}

export function isRaspberryPiMac(mac: string | null | undefined): boolean {
  const m = normaliseMac(mac);
  return !!m && RASPBERRY_PI_OUIS.some((o) => m.startsWith(o));
}

/** A shell-style pattern (`*`, `?`), case-insensitive, matched against the whole name. Blank matches nothing. */
export function nameMatchesPattern(name: string | null | undefined, pattern: string): boolean {
  const pats = pattern.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
  if (!name || pats.length === 0) return false;
  return pats.some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i").test(name));
}

/** The banner comment a stock Pi shows while it waits for setup is plain Debian; ours adds this after setup has started. */
export const SIGNAGE_SETUP_BANNER = "lampstand-signage";

/** How sure we are an SSH host is a Pi for signage, best first, with the reason in words. */
export function judgeEvidence(input: { mac: string | null; name: string | null; banner: string | null; namePattern: string }): { evidence: SignageEvidence; text: string } {
  if (isRaspberryPiMac(input.mac)) return { evidence: "pi_mac", text: `Raspberry Pi (by MAC ${normaliseMac(input.mac)})` };
  if (input.name && nameMatchesPattern(input.name, input.namePattern || "raspberrypi*")) return { evidence: "name", text: `Name matches (${input.name})` };
  if (input.banner && input.banner.includes(SIGNAGE_SETUP_BANNER)) return { evidence: "setup_banner", text: "Adopted by this dashboard before" };
  // A network card that is known and is not a Raspberry Pi's: a VM, a NAS, a PC. (A Pi on a USB network adapter lands here too,
  // in the collapsed "Other SSH hosts", where it can still be set up by hand.)
  if (normaliseMac(input.mac)) return { evidence: "ssh_other", text: `Not a Raspberry Pi network card (MAC ${normaliseMac(input.mac)})` };
  if (input.banner && /debian|raspbian/i.test(input.banner)) return { evidence: "ssh_debian", text: "SSH, Debian (could be a Pi)" };
  return { evidence: "ssh_other", text: input.banner ? `SSH (${input.banner.slice(0, 60)})` : "SSH" };
}

/** Evidence strong enough to list a host as a Pi, to mark it New and to tell the admins. The rest is "other SSH hosts". */
export function isLikelyPi(e: SignageEvidence): boolean {
  return evidenceRank(e) <= evidenceRank("setup_banner");
}

export function evidenceRank(e: SignageEvidence): number {
  return ["pi_mac", "name", "setup_banner", "ssh_debian", "ssh_other"].indexOf(e);
}

function ipToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/** Private unicast IPv4 (RFC 1918, or CGNAT 100.64/10), never loopback, link-local, multicast or broadcast. */
export function isPrivateUnicast(ip: string): boolean {
  const n = ipToInt(ip);
  if (n === null) return false;
  const a = n >>> 24;
  const b = (n >>> 16) & 255;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * The host addresses in a CIDR (network and broadcast left out for /30 and wider), or an error in words. At most
 * `SIGNAGE_LIMITS.maxScanAddresses`, and only private address space.
 */
export function expandCidr(cidr: string): { ips: string[] } | { error: string } {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!m) return { error: "Use a subnet like 10.20.30.0/24" };
  const base = ipToInt(m[1]!);
  const bits = Number(m[2]);
  if (base === null || bits < 0 || bits > 32) return { error: "That is not a subnet" };
  const size = 2 ** (32 - bits);
  if (size > SIGNAGE_LIMITS.maxScanAddresses) return { error: `Scan at most ${SIGNAGE_LIMITS.maxScanAddresses} addresses at once (a /22)` };
  const net = bits === 0 ? 0 : (base & (~0 << (32 - bits))) >>> 0;
  const ips: string[] = [];
  for (let i = 0; i < size; i++) {
    if (size >= 4 && (i === 0 || i === size - 1)) continue;
    ips.push(intToIp((net + i) >>> 0));
  }
  if (!ips.every(isPrivateUnicast)) return { error: "Only private addresses (10.x, 172.16-31.x, 192.168.x) can be scanned" };
  return { ips };
}

// ---------------------------------------------------------------- identify

/** `count` distinct three-digit codes ("100" to "999"). `random` returns [0, 1). */
export function identifyCodes(count: number, random: () => number = Math.random): string[] {
  if (count > 900) throw new Error("At most 900 devices can be identified at once");
  const pool = Array.from({ length: 900 }, (_, i) => String(100 + i));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, count);
}

// ---------------------------------------------------------------- security settings

export type SignageLoginAccount = "dedicated" | "setup";

/** What `signage-ctl apply` receives (and what the dashboard compares with what the Pi reports). */
export interface SignageApplyConfig {
  v: 1;
  loginAccount: SignageLoginAccount;
  /** The Imager account; its password is locked when `lockSetupPassword`. */
  setupUser: string;
  lockSetupPassword: boolean;
  /** `PasswordAuthentication`/`KbdInteractiveAuthentication`; null = not written, the Pi keeps its own rule (the default). */
  passwordLogin: boolean | null;
  /** `PermitRootLogin`; null = not written (Raspberry Pi OS: root has no password or key, so it cannot log in anyway). */
  rootLogin: boolean | null;
  allowOnlyLogin: boolean;
  /** CIDRs allowed to connect; empty = any address. */
  onlyFrom: string[];
  restrictKey: boolean;
  firewall: boolean;
  readOnlyRoot: boolean;
  /** Only present (false) when automatic OS updates are switched off, so the hash of an unchanged config stays the same. */
  osUpdates?: false;
  /** Monitor-schedule syntax, e.g. "Tue 02:00-04:00", on the site's clock. */
  osUpdateWindow: string;
  ntpServer: string;
  timezone: string;
  hostname: string | null;
  /** Only present when not the default 1920x1080@60: the HDMI mode the Pi forces at boot ("1280x720@60", "3840x2160@30"). */
  displayMode?: string;
  /** The dashboard's public keys (current generation first). */
  authorizedKeys: string[];
}

export interface SignageSecuritySettings {
  loginAccount: SignageLoginAccount;
  lockSetupPassword: boolean;
  /** Off (the default): the Pi's own SSH login rules are left exactly as they are; setup only adds the dashboard's key. */
  refusePasswordLogin: boolean;
  refuseRootLogin: boolean;
  allowOnlyLogin: boolean;
  onlyDashboard: boolean;
  extraSources: string[];
  restrictKey: boolean;
  firewall: boolean;
  readOnlyRoot: boolean;
  /** Install OS updates by itself in the window. */
  osUpdates: boolean;
  osUpdateWindow: string;
  ntpServer: string;
  setHostname: boolean;
}

/** Turn a device name into a hostname label: lower case, a-z 0-9 and hyphens, at most 63. */
export function hostnameFor(name: string): string | null {
  const h = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 63)
    .replace(/-$/, "");
  return h || null;
}

export function parseCidrList(text: string): { cidrs: string[]; bad: string[] } {
  const cidrs: string[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)) {
    const withMask = raw.includes("/") ? raw : `${raw}/32`;
    const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(withMask);
    if (!m || ipToInt(m[1]!) === null || Number(m[2]) > 32) bad.push(raw);
    else cidrs.push(withMask);
  }
  return { cidrs: [...new Set(cidrs)], bad };
}

export const DEFAULT_DISPLAY_MODE = "1920x1080@60";

export function buildApplyConfig(s: SignageSecuritySettings, ctx: { setupUser: string; dashboardSources: string[]; timezone: string; deviceName: string; authorizedKeys: string[]; displayMode?: string | null }): SignageApplyConfig {
  return {
    v: 1,
    loginAccount: s.loginAccount,
    setupUser: ctx.setupUser,
    lockSetupPassword: s.lockSetupPassword,
    passwordLogin: s.refusePasswordLogin ? false : null,
    rootLogin: s.refuseRootLogin ? false : null,
    allowOnlyLogin: s.allowOnlyLogin,
    onlyFrom: s.onlyDashboard ? [...new Set([...ctx.dashboardSources, ...s.extraSources])].sort() : [],
    restrictKey: s.restrictKey,
    firewall: s.firewall,
    readOnlyRoot: s.readOnlyRoot,
    ...(s.osUpdates ? {} : { osUpdates: false as const }),
    osUpdateWindow: s.osUpdateWindow,
    ntpServer: s.ntpServer,
    timezone: ctx.timezone,
    hostname: s.setHostname ? hostnameFor(ctx.deviceName) : null,
    ...(ctx.displayMode && ctx.displayMode !== DEFAULT_DISPLAY_MODE ? { displayMode: ctx.displayMode } : {}),
    authorizedKeys: ctx.authorizedKeys,
  };
}

/** Stable text of a config (sorted keys), so a hash of it is the same on the dashboard and the Pi. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** Which login the dashboard uses on a set-up Pi. */
export function loginUserFor(config: Pick<SignageApplyConfig, "loginAccount" | "setupUser">): string {
  return config.loginAccount === "dedicated" ? "signage" : config.setupUser;
}

// ---------------------------------------------------------------- needs attention

export interface DeviceProblemInput {
  /** From the settings (`readClockLimits`); the defaults when left out. */
  clockLimits?: { warnS: number; errorS: number };
  status: SignageDeviceStatus;
  enabled: boolean;
  lastSeenAt: Date | null;
  lastError: string | null;
  hostKeyMismatch: boolean;
  settingsApplied: boolean;
  keyOutOfDate: boolean;
  manifestApplied: number | null;
  manifestWanted: number | null;
  manifestWantedSince: Date | null;
  /** Whether the screen's TV should be on now (null = power not managed or no screen). */
  shouldBeOn: boolean | null;
  hasScreen: boolean;
  latest: SignagePiStatus | null;
  agentOutOfDate: boolean;
  currentAgent: string | null;
  /** Automatic OS updates are switched off in the Signage settings. */
  osUpdatesOff?: boolean;
  /** When the next OS update window opens ("Tue 02:00"), for the sentence about a Pi that installs its updates itself. */
  osUpdateNext?: string | null;
  /**
   * The screen check (docs/signage.md "Screen checks"): present while a schedule entry is running or the TV should be on. A mismatch
   * is only raised once `graceMin` minutes have passed since `since` (the latest of the window's start and the last content change).
   */
  check?: ScreenCheckInput | null;
  /** The screen's mode ("1280x720@60"): when the TV runs another, say so. null = the default or no screen. */
  wantedMode?: string | null;
}

export interface ScreenCheckInput {
  graceMin: number;
  /** The latest of: when the entry or power window began, and when the content last changed. null = long ago. */
  since: Date | null;
  /** The TV should be on now (power on, or an entry is running where power is not managed). */
  tvShouldBeOn: boolean;
  /** What the manifest says plays now: its source (`schedule:<id>`, `fallback`) and the entry's name for the message. */
  expected: { source: string; name: string | null } | null;
}

/**
 * What a screen should be doing right now, for the check: null when nothing is running and the TV is not wanted on (the check is
 * off: a fallback playlist on a screen whose power is not managed is not worth a mismatch). `contentChangedAt` is when the
 * Pi was last behind the schedule (`manifest_wanted_since`).
 */
export function buildScreenCheck(m: SignageManifest | null | undefined, now: Date, graceMin: number, contentChangedAt: Date | null, names: ReadonlyMap<string, string> = new Map()): ScreenCheckInput | null {
  if (!m) return null;
  const entry = manifestEntryAt(m, now);
  const power = manifestPowerAt(m, now);
  const scheduled = !!entry && entry.source !== "fallback" && entry.source !== "logo";
  if (power !== "on" && !scheduled) return null;
  const tvShouldBeOn = power === "on" || (power === null && scheduled);
  const starts: number[] = [];
  if (scheduled && entry) starts.push(Date.parse(entry.start));
  if (power === "on") {
    // When the current "on" began: the last event that switched it on.
    for (const e of m.power) {
      if (Date.parse(e.at) > now.getTime()) break;
      if (e.state === "on") starts.push(Date.parse(e.at));
    }
  }
  starts.push(Date.parse(m.generatedAt));
  if (contentChangedAt) starts.push(contentChangedAt.getTime());
  const latest = Math.max(...starts.filter(Number.isFinite));
  return {
    graceMin,
    since: Number.isFinite(latest) ? new Date(latest) : null,
    tvShouldBeOn,
    expected: entry ? { source: entry.source, name: names.get(entry.source) ?? null } : null,
  };
}

/**
 * The problems that count against a screen while it is being checked (the Screens page's red, the menu, the notice): the Pi not
 * reporting, the TV, the player, the content and the Pi's own health. Setup, key and settings drift are not about what the screen shows.
 * Information-only problems never count. `[]` while the screen is not being checked.
 */
export const SCREEN_CHECK_CODES: ReadonlySet<string> = new Set([
  "offline",
  "check_tv_off",
  "tv_on_failed",
  "check_wrong_content",
  "check_content",
  "check_copying",
  "player",
  "tv",
  "power",
  "disk",
  "clock",
  "clock_skew",
  "display_mode",
  "temperature",
  "os_update_failed",
]);

export function screenCheckIssues(problems: SignageDeviceProblem[], checking: boolean): SignageDeviceProblem[] {
  return checking ? problems.filter((p) => p.severity !== "info" && SCREEN_CHECK_CODES.has(p.code)) : [];
}

/** True once a screen has had its grace period since `check.since`. */
export function pastGrace(check: ScreenCheckInput, now: Date): boolean {
  return !check.since || now.getTime() - check.since.getTime() >= check.graceMin * 60_000;
}

/** "12 seconds ahead of" / "3 minutes behind". */
export function clockDifference(skewS: number): string {
  const s = Math.abs(skewS);
  const amount = s < 120 ? `${Math.round(s)} seconds` : s < 7200 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`;
  return `${amount} ${skewS > 0 ? "ahead of" : "behind"}`;
}

/** Everything about one device that needs a person, most serious first (`[]` = all fine). */
export function deviceProblems(d: DeviceProblemInput, now: Date, temperatureUnit: TemperatureUnit = "F"): SignageDeviceProblem[] {
  if (!d.enabled || d.status === "disabled") return [];
  const out: SignageDeviceProblem[] = [];
  if (d.status === "failed") {
    const forgot = d.lastError?.startsWith(FORGET_FAILED_PREFIX);
    out.push({ code: "setup_failed", severity: "critical", message: forgot ? d.lastError! : d.lastError ? `Adoption failed: ${d.lastError}` : "Adoption did not finish" });
  }
  if (d.status === "setting_up") out.push({ code: "setting_up", severity: "info", message: "Being adopted" });
  if (d.status === "resetting") out.push({ code: "setting_up", severity: "info", message: "Being reset to a normal Raspberry Pi (Forget): it goes from the list once the dashboard sees that finish" });
  if (d.hostKeyMismatch) out.push({ code: "host_key", severity: "critical", message: "Its SSH host key changed: logins are refused until you trust the new key (or re-flash and set it up again)" });
  if (d.status !== "active") return out;
  const silentMin = d.lastSeenAt ? (now.getTime() - d.lastSeenAt.getTime()) / 60_000 : Infinity;
  if (silentMin >= SIGNAGE_LIMITS.offlineAfterMin) {
    const since = d.lastSeenAt ? `last answered ${Math.round(silentMin)} min ago` : "has never answered";
    out.push({ code: "offline", severity: d.shouldBeOn === false ? "warning" : "critical", message: `Offline: ${since}${d.lastError ? ` (${d.lastError})` : ""}` });
    return out;
  }
  if (!d.settingsApplied) out.push({ code: "settings", severity: "warning", message: `Its security or system settings differ from the Signage settings${d.latest?.settingsDrift?.length ? ` (${d.latest.settingsDrift.join("; ")})` : ""}: apply them again` });
  if (d.keyOutOfDate) out.push({ code: "key", severity: "warning", message: "It still has the old dashboard key" });
  if (!d.hasScreen) out.push({ code: "no_screen", severity: "info", message: "Not assigned to a screen" });
  const behindNow = d.manifestWanted !== null && d.manifestApplied !== d.manifestWanted;
  const chk = d.check ?? null;
  if (behindNow && chk) {
    // A screen being checked: after the grace period, content still copying is a warning that says so, anything else is an error.
    if (pastGrace(chk, now)) {
      const missingFiles = d.latest?.missingMedia ?? 0;
      if (missingFiles > 0) out.push({ code: "check_copying", severity: "warning", message: `Content is still copying to it (${missingFiles} file${missingFiles === 1 ? "" : "s"} to go), so it may not show what is scheduled yet` });
      else out.push({ code: "check_content", severity: "critical", message: "Its content is not up to date: the schedule changed and the Pi has not taken the new version" });
    }
  } else if (behindNow && d.manifestWantedSince && now.getTime() - d.manifestWantedSince.getTime() > SIGNAGE_LIMITS.syncBehindMin * 60_000) {
    const missing = d.latest?.missingMedia ? ` (${d.latest.missingMedia} file${d.latest.missingMedia === 1 ? "" : "s"} still to copy)` : "";
    out.push({ code: "behind", severity: "warning", message: `Content is more than an hour behind${missing}` });
  }
  const s = d.latest;
  if (s) {
    if (s.playerRunning === false) out.push({ code: "player", severity: "critical", message: "The player is not running" });
    if (chk && pastGrace(chk, now)) {
      if (chk.tvShouldBeOn && s.tvPower === "standby") out.push({ code: "check_tv_off", severity: "critical", message: "The TV is off but should be on" });
      // Showing something else than the schedule says. Skipped while the Pi is on an older version of the schedule (the content check says that) or reports nothing.
      const shown = s.nowPlaying?.source ?? null;
      if (!behindNow && s.playerRunning !== false && chk.expected && shown && shown !== chk.expected.source && s.clockSynced !== false) {
        out.push({ code: "check_wrong_content", severity: "critical", message: `It is showing ${shown === "logo" ? "the logo slide" : shown === "fallback" ? "the fallback playlist" : "something else"} but ${chk.expected.name ? `"${chk.expected.name}"` : "a scheduled entry"} should be on` });
      }
    }
    if (s.tvOnFailed) out.push({ code: "tv_on_failed", severity: "critical", message: "The TV did not turn on: it was told twice and never reported being on" });
    if (s.tvError) out.push({ code: "tv", severity: "warning", message: `The TV is not responding: ${s.tvError}` });
    if (s.underVoltage) out.push({ code: "power", severity: "warning", message: "Under-voltage: use the official power supply, not the TV's USB port" });
    if (s.diskFreeMb !== null && s.diskFreeMb !== undefined && s.diskTotalMb && s.diskFreeMb / s.diskTotalMb < 0.15) out.push({ code: "disk", severity: "warning", message: `Disk ${Math.round((1 - s.diskFreeMb / s.diskTotalMb) * 100)}% full` });
    const ran = /^(\d{3,5})x(\d{3,5})/.exec(s.outputMode ?? "");
    const want = /^(\d{3,5})x(\d{3,5})/.exec(d.wantedMode ?? DEFAULT_DISPLAY_MODE);
    if (ran && want && (ran[1] !== want[1] || ran[2] !== want[2])) out.push({ code: "display_mode", severity: "warning", message: `The TV runs at ${ran[1]}x${ran[2]} but the screen is set to ${want[1]}x${want[2]}: apply the settings again (it restarts the Pi), or check what the TV accepts` });
    const limits = d.clockLimits ?? { warnS: SIGNAGE_CLOCK_WARN_DEFAULT_S, errorS: SIGNAGE_CLOCK_ERROR_DEFAULT_S };
    const off = Math.abs(s.clockSkewS ?? 0);
    if (off > Math.min(limits.warnS, limits.errorS)) out.push({ code: "clock_skew", severity: off > limits.errorS ? "critical" : "warning", message: `Its clock is ${clockDifference(s.clockSkewS!)} the dashboard's, so schedules start and end at the wrong time` });
    if (s.clockSynced === false) out.push({ code: "clock", severity: "warning", message: "Its clock is not synced: it plays the fallback and skips power times until it is" });
    if (s.cpuTempC !== null && s.cpuTempC !== undefined && s.cpuTempC >= 80) out.push({ code: "temperature", severity: "warning", message: `Running hot (${formatTemperature(s.cpuTempC, temperatureUnit)})` });
    // The agent's words for an update that failed or was cut off (osupdate.py); they stay until one succeeds.
    if (s.osUpdateState?.startsWith("failed")) out.push({ code: "os_update_failed", severity: "warning", message: `The last OS update ${s.osUpdateState}` });
    if ((s.osUpdatesPending ?? 0) > 0) out.push({ code: "os_updates", severity: "info", message: `${s.osUpdatesPending} OS update${s.osUpdatesPending === 1 ? "" : "s"} waiting${d.osUpdatesOff ? " (automatic updates are off)" : d.osUpdateNext ? `, set to be installed automatically at ${d.osUpdateNext}` : " for the update window"}` });
  }
  if (d.agentOutOfDate) out.push({ code: "agent", severity: "info", message: `Agent ${s?.agentVersion ?? "unknown"} (current is ${d.currentAgent})` });
  const rank = { critical: 0, warning: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export interface SignageUpdateNoticeInput {
  status: SignageDeviceStatus;
  enabled: boolean;
  hostKeyMismatch: boolean;
  /** Answered a poll recently. */
  online: boolean;
  /** The agent version the Pi reports now. */
  agentVersion: string | null;
  /** True when that is older than the agent in the dashboard. */
  agentOutOfDate: boolean;
  osUpdatesPending: number | null;
  /** Automatic OS updates are on: the Pi installs them itself in its window, so the menu does not ask anyone. */
  osUpdatesAutomatic: boolean;
}

/**
 * The menu notice for one Pi, or null: only a Pi that is set up, switched on, trusted and answering, and then only for what a
 * person has to do (an agent update, always; OS updates only when the Pi will not install them itself). One notice per Pi, so the
 * count in the menu is Pis, never the number of updates.
 */
export function signageUpdateNotice(d: SignageUpdateNoticeInput): string | null {
  if (d.status !== "active" || !d.enabled || d.hostKeyMismatch || !d.online) return null;
  const parts: string[] = [];
  if (d.agentOutOfDate) parts.push("an agent update");
  const pending = d.osUpdatesPending ?? 0;
  if (pending > 0 && !d.osUpdatesAutomatic) parts.push(`${pending} OS update${pending === 1 ? "" : "s"}`);
  return parts.length ? `${parts.join(" and ")} waiting` : null;
}

/** Problems that put a device on the "Needs attention" tab (info-only ones do not). */
export function needsAttention(problems: SignageDeviceProblem[]): boolean {
  return problems.some((p) => p.severity !== "info");
}

// ------------------------------------------------------------------ Forget: waiting for the reset to finish

/** `lastError` of a device whose reset (Forget) did not finish; the device is `failed` and Forget can be tried again. */
export const FORGET_FAILED_PREFIX = "The reset did not finish: ";
/** How long Forget waits for the Pi to finish its reset (one or two restarts) before calling it stuck. */
export const FORGET_WAIT_MS = 15 * 60_000;

/** What `signage-ctl release-status` reports while the dashboard's key still opens the Pi. */
export interface SignageReleaseProgress {
  phase: string | null;
  startedBootId: string | null;
  bootId: string;
  readOnlyRoot: boolean;
  log: string[];
}

/**
 * The dashboard's key still opens the Pi during a reset: is that "still going" or "stuck"? A finished reset is seen
 * differently (the key no longer opens the Pi). `startedBootId` is what the Pi said when the reset started; a different
 * boot id means it has restarted since.
 */
export function forgetVerdict(startedBootId: string | null, p: SignageReleaseProgress | null, elapsedMs: number): { wait: true } | { wait: false; reason: string } {
  const restarted = !!p && !!startedBootId && !!p.bootId && p.bootId !== startedBootId;
  if (p && restarted && p.phase === "after-boot" && p.readOnlyRoot)
    return { wait: false, reason: "the Pi restarted with the read-only root still on (raspi-config did not turn it off), so the reset could not carry on" };
  if (p && restarted && !p.phase) return { wait: false, reason: "the Pi restarted but did not carry on with the reset (its note of the reset was gone after the restart)" };
  if (elapsedMs >= FORGET_WAIT_MS) {
    const where = !p ? "the dashboard's key still opens the Pi" : restarted ? "the Pi restarted but the dashboard's key still opens it" : "the Pi has not restarted";
    return { wait: false, reason: `${where} after ${Math.round(FORGET_WAIT_MS / 60_000)} minutes` };
  }
  return { wait: true };
}

// ---------------------------------------------------------------- what a screen's tile says about its TV

export interface ScreenTvView {
  /** "off" draws the black OFF frame; "unknown" keeps the picture but says the state is not known. */
  state: "on" | "off" | "unknown";
  /** One plain sentence saying where that came from. */
  reason: string;
}

/**
 * Whether the TV of a screen is off, for the Screens page. The TV's own answer (read by the Pi, over CEC or the Roku) wins
 * over the schedule: a TV turned off with its remote is off whatever the schedule says. A TV that only answers while it is on
 * (`silentWhenOff`) is off when it gives no answer. With no answer the schedule is the only evidence there is.
 */
export function screenTvView(s: {
  enabled: boolean;
  powerNow: "on" | "off" | "unmanaged";
  tvControl: string;
  silentWhenOff: boolean;
  hasPi: boolean;
  piOnline: boolean;
  reading: { power: "on" | "standby" | "unknown" } | null;
}): ScreenTvView {
  if (!s.enabled) return { state: "off", reason: "Switched off in the dashboard" };
  const bySchedule: ScreenTvView = { state: "off", reason: "TV off by its power schedule" };
  if (s.powerNow === "off" && (!s.hasPi || !s.piOnline || s.tvControl === "none" || !s.reading)) return bySchedule;
  if (!s.hasPi || s.tvControl === "none") return { state: "unknown", reason: "" };
  if (!s.piOnline) return { state: "unknown", reason: "The Pi is not answering, so the TV's state is not known" };
  const power = s.reading?.power ?? "unknown";
  if (power === "standby") return { state: "off", reason: "TV reports standby" };
  if (power === "on") return { state: "on", reason: "TV reports it is on" };
  if (s.silentWhenOff) return { state: "off", reason: "TV gives no answer, which this TV does when it is off" };
  if (s.powerNow === "off") return { ...bySchedule, reason: "TV off by its power schedule (it does not report its state)" };
  return { state: "unknown", reason: "TV does not report its state" };
}
