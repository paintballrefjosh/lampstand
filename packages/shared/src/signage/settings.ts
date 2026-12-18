import { parseCidrList, type SignageLoginAccount, type SignageSecuritySettings } from "./devices";

/**
 * The Signage module's settings (category `signage`, managed by `signage:admin`). They are edited on the module's own
 * pages (/signage/settings), never under Admin > Settings (docs/signage.md section 6).
 */
export const SIGNAGE_KEYS = {
  setupUsername: "signage.setup_username",
  setupPassword: "signage.setup_password",
  keyGeneration: "signage.ssh_key_generation",
  loginAccount: "signage.login_account",
  lockSetupPassword: "signage.lock_setup_password",
  refusePasswordLogin: "signage.ssh_refuse_passwords",
  refuseRootLogin: "signage.ssh_refuse_root",
  allowOnlyLogin: "signage.ssh_allow_only_login",
  onlyDashboard: "signage.ssh_only_dashboard",
  extraSources: "signage.ssh_from",
  restrictKey: "signage.ssh_restrict_key",
  firewall: "signage.pi_firewall",
  readOnlyRoot: "signage.read_only_root",
  osUpdates: "signage.os_updates",
  osUpdateWindow: "signage.os_update_window",
  ntpServer: "signage.ntp_server",
  setHostname: "signage.set_hostname",
  discoverNamePattern: "signage.discover_name_pattern",
  notifyNewPis: "signage.notify_new_pis",
  bulkWindow: "signage.bulk_window",
  liveMaxMinutes: "signage.live_max_minutes",
  checkGraceMinutes: "signage.check_grace_minutes",
  powerTimes: "signage.power_times",
  thumbnailMinutes: "signage.thumbnail_minutes",
  clockWarnSeconds: "signage.clock_warn_seconds",
  clockErrorSeconds: "signage.clock_error_seconds",
} as const;

/** Keys shown on the Security settings page (the rest are on the general Signage settings page or managed by actions). */
export const SIGNAGE_SECURITY_KEYS: readonly string[] = [
  SIGNAGE_KEYS.setupUsername,
  SIGNAGE_KEYS.setupPassword,
  SIGNAGE_KEYS.loginAccount,
  SIGNAGE_KEYS.lockSetupPassword,
  SIGNAGE_KEYS.refusePasswordLogin,
  SIGNAGE_KEYS.refuseRootLogin,
  SIGNAGE_KEYS.allowOnlyLogin,
  SIGNAGE_KEYS.onlyDashboard,
  SIGNAGE_KEYS.extraSources,
  SIGNAGE_KEYS.restrictKey,
  SIGNAGE_KEYS.firewall,
  SIGNAGE_KEYS.readOnlyRoot,
];

export const SIGNAGE_GENERAL_KEYS: readonly string[] = [
  SIGNAGE_KEYS.osUpdates,
  SIGNAGE_KEYS.osUpdateWindow,
  SIGNAGE_KEYS.ntpServer,
  SIGNAGE_KEYS.setHostname,
  SIGNAGE_KEYS.discoverNamePattern,
  SIGNAGE_KEYS.notifyNewPis,
  SIGNAGE_KEYS.bulkWindow,
  SIGNAGE_KEYS.liveMaxMinutes,
  SIGNAGE_KEYS.powerTimes,
  SIGNAGE_KEYS.checkGraceMinutes,
  SIGNAGE_KEYS.thumbnailMinutes,
  SIGNAGE_KEYS.clockWarnSeconds,
  SIGNAGE_KEYS.clockErrorSeconds,
];

/** Minutes a screen has after a start or a content change before a mismatch counts as an error. */
export const SIGNAGE_CHECK_GRACE_DEFAULT_MIN = 5;
export const SIGNAGE_CHECK_GRACE_MAX_MIN = 120;

type Getter = (key: string) => unknown;

/** How often each screen's picture is refreshed for the Screens page, in minutes; 0 = never. */
export const SIGNAGE_THUMBNAIL_DEFAULT_MIN = 10;
export function readThumbnailMinutes(get: Getter): number {
  const v = get(SIGNAGE_KEYS.thumbnailMinutes);
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return SIGNAGE_THUMBNAIL_DEFAULT_MIN;
  return Math.min(1440, Math.max(0, Math.round(n)));
}

/** The grace period from the setting: a whole number of minutes from 0 to 120 (anything else is the default). */
export function readCheckGraceMinutes(get: Getter): number {
  const v = get(SIGNAGE_KEYS.checkGraceMinutes);
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return SIGNAGE_CHECK_GRACE_DEFAULT_MIN;
  return Math.min(SIGNAGE_CHECK_GRACE_MAX_MIN, Math.max(0, Math.round(n)));
}

/** How far a Pi's clock may be from the dashboard's before it is a warning, and an error. */
export const SIGNAGE_CLOCK_WARN_DEFAULT_S = 5;
export const SIGNAGE_CLOCK_ERROR_DEFAULT_S = 60;
export function readClockLimits(get: Getter): { warnS: number; errorS: number } {
  const read = (key: string, fallback: number) => {
    const v = get(key);
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.min(86_400, Math.max(1, Math.round(n))) : fallback;
  };
  return { warnS: read(SIGNAGE_KEYS.clockWarnSeconds, SIGNAGE_CLOCK_WARN_DEFAULT_S), errorS: read(SIGNAGE_KEYS.clockErrorSeconds, SIGNAGE_CLOCK_ERROR_DEFAULT_S) };
}

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const str = (v: unknown, d: string) => (typeof v === "string" ? v.trim() : d);

/** The security settings with defaults filled in (the same as `KNOWN_SETTINGS`; changed 2026-11-11 to a relaxed set: lock-down is opt-in). */
export function readSignageSecurity(get: Getter): SignageSecuritySettings {
  const account = str(get(SIGNAGE_KEYS.loginAccount), "dedicated");
  return {
    loginAccount: (account === "setup" ? "setup" : "dedicated") as SignageLoginAccount,
    lockSetupPassword: bool(get(SIGNAGE_KEYS.lockSetupPassword), false),
    refusePasswordLogin: bool(get(SIGNAGE_KEYS.refusePasswordLogin), false),
    refuseRootLogin: bool(get(SIGNAGE_KEYS.refuseRootLogin), false),
    allowOnlyLogin: bool(get(SIGNAGE_KEYS.allowOnlyLogin), false),
    onlyDashboard: bool(get(SIGNAGE_KEYS.onlyDashboard), false),
    extraSources: parseCidrList(str(get(SIGNAGE_KEYS.extraSources), "")).cidrs,
    restrictKey: bool(get(SIGNAGE_KEYS.restrictKey), false),
    firewall: bool(get(SIGNAGE_KEYS.firewall), false),
    readOnlyRoot: bool(get(SIGNAGE_KEYS.readOnlyRoot), true),
    osUpdates: bool(get(SIGNAGE_KEYS.osUpdates), true),
    osUpdateWindow: str(get(SIGNAGE_KEYS.osUpdateWindow), "Tue 02:00-04:00") || "Tue 02:00-04:00",
    ntpServer: str(get(SIGNAGE_KEYS.ntpServer), ""),
    setHostname: bool(get(SIGNAGE_KEYS.setHostname), true),
  };
}

/** "HH:MM-HH:MM" (crossing midnight allowed). */
export function parseBulkWindow(text: string): { start: number; end: number } | null {
  const m = /^\s*([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)\s*$/.exec(text);
  if (!m) return null;
  return { start: Number(m[1]) * 60 + Number(m[2]), end: Number(m[3]) * 60 + Number(m[4]) };
}

export function inBulkWindow(window: { start: number; end: number }, minuteOfDay: number): boolean {
  return window.start <= window.end ? minuteOfDay >= window.start && minuteOfDay < window.end : minuteOfDay >= window.start || minuteOfDay < window.end;
}
