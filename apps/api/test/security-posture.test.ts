import { describe, expect, it } from "vitest";
import { evaluatePosture, type PostureFacts } from "@lampstand/shared";

const NOW = Date.UTC(2026, 9, 16);
const DAY = 86_400_000;

function facts(over: Partial<PostureFacts> = {}): PostureFacts {
  return {
    now: NOW,
    siteUrlSet: true,
    smtpConfigured: true,
    defaultAdminPassword: false,
    admins: { total: 2, withoutTotp: 0 },
    users: { total: 2, withoutTotp: 0 },
    requireTotpAdmin: true,
    requireTotpAll: false,
    signIn: { google: { enabled: false, workspaceDomain: "", allowExternal: false }, microsoft: { enabled: false, tenant: "common", allowedDomains: 0 } },
    pendingApprovals: 0,
    apiTokens: { enabled: true, active: 2, neverExpire: 0, operational: 0, idle: 0 },
    ciscoUnpinned: 0,
    maintenanceMode: false,
    maintenanceUntil: null,
    backups: { lastReadyAt: NOW - DAY, scheduleEnabled: true },
    backupChecks: { lastPassedAt: NOW - DAY, newestFailing: false, failing: 0 },
    offsite: { enabled: true, lastCopyAt: NOW - DAY, failing: 0 },
    helpdeskEmail: { enabled: false, auth: "strict", authServerSet: false },
    auditRetentionDays: 365,
    ...over,
  };
}
const byId = (r: ReturnType<typeof evaluatePosture>, id: string) => r.checks.find((c) => c.id === id);

describe("security posture", () => {
  it("a tidy site has nothing above ok", () => {
    const r = evaluatePosture(facts());
    expect(r.counts.critical + r.counts.warn + r.counts.info).toBe(0);
    expect(r.counts.ok).toBeGreaterThan(3);
  });

  it("the install password is critical and sorts first", () => {
    const r = evaluatePosture(facts({ defaultAdminPassword: true, siteUrlSet: false }));
    expect(r.checks[0]).toMatchObject({ id: "default-admin-password", severity: "critical" });
    expect(r.counts.critical).toBe(1);
  });

  it("administrators without two-factor warn, and say what the policy does", () => {
    const off = byId(evaluatePosture(facts({ requireTotpAdmin: false, admins: { total: 3, withoutTotp: 2 } })), "admin-two-factor")!;
    expect(off.severity).toBe("warn");
    expect(off.title).toBe("2 administrators without two-factor");
    expect(off.detail).toContain("Require two-factor");
    const on = byId(evaluatePosture(facts({ admins: { total: 3, withoutTotp: 1 } })), "admin-two-factor")!;
    expect(on.detail).toContain("see only the setup screen");
  });

  it("other accounts without two-factor are only a note, and nothing once it is required of everyone", () => {
    const base = { admins: { total: 1, withoutTotp: 0 }, users: { total: 6, withoutTotp: 5 } };
    expect(byId(evaluatePosture(facts(base)), "user-two-factor")).toMatchObject({ severity: "info", title: "5 other accounts without two-factor" });
    expect(byId(evaluatePosture(facts({ ...base, requireTotpAll: true })), "user-two-factor")?.severity).toBe("ok");
  });

  it("Microsoft on a shared tenant without domains is flagged, a single tenant or domains are fine", () => {
    const ms = (tenant: string, allowedDomains: number) => byId(evaluatePosture(facts({ signIn: { ...facts().signIn, microsoft: { enabled: true, tenant, allowedDomains } } })), "microsoft-sign-in")!;
    expect(ms("common", 0).severity).toBe("warn");
    expect(ms("organizations", 0).severity).toBe("warn");
    expect(ms("common", 2).severity).toBe("ok");
    expect(ms("8a1b2c3d-0000-1111-2222-333344445555", 0).severity).toBe("ok");
    expect(byId(evaluatePosture(facts()), "microsoft-sign-in")).toBeUndefined();
  });

  it("Google: open to any account warns, a domain is ok, external-with-approval is a note", () => {
    const g = (workspaceDomain: string, allowExternal: boolean) => byId(evaluatePosture(facts({ signIn: { ...facts().signIn, google: { enabled: true, workspaceDomain, allowExternal } } })), "google-sign-in")!;
    expect(g("", false).severity).toBe("warn");
    expect(g("church.org", false).severity).toBe("ok");
    expect(g("church.org", true).severity).toBe("info");
    expect(g("", true).severity).toBe("info");
  });

  it("tokens: never-expiring warns before idle, which only notes", () => {
    expect(byId(evaluatePosture(facts({ apiTokens: { enabled: true, active: 3, neverExpire: 1, operational: 0, idle: 2 } })), "api-tokens")).toMatchObject({ severity: "warn", title: "1 API token never expires" });
    expect(byId(evaluatePosture(facts({ apiTokens: { enabled: true, active: 3, neverExpire: 0, operational: 0, idle: 2 } })), "api-tokens")?.severity).toBe("info");
    expect(byId(evaluatePosture(facts({ apiTokens: { enabled: false, active: 0, neverExpire: 0, operational: 0, idle: 0 } })), "api-tokens")?.severity).toBe("ok");
    expect(byId(evaluatePosture(facts({ apiTokens: { enabled: true, active: 3, neverExpire: 0, operational: 2, idle: 0 } })), "api-tokens-operational")?.severity).toBe("info");
  });

  it("flags switches without a pinned key, paused alerts, and missing site address or mail", () => {
    const r = evaluatePosture(facts({ ciscoUnpinned: 2, maintenanceMode: true, siteUrlSet: false, smtpConfigured: false }));
    for (const id of ["cisco-host-keys", "maintenance-mode", "site-url", "smtp"]) expect(byId(r, id)?.severity).toBe("warn");
    expect(byId(r, "cisco-host-keys")!.title).toBe("2 switches without a pinned host key");
  });

  it("maintenance: no end time warns, a window with an end is only a note and says how long is left", () => {
    expect(byId(evaluatePosture(facts({ publicStatus: true })), "public-status")).toMatchObject({ severity: "info" });
    expect(byId(evaluatePosture(facts({})), "public-status")).toBeUndefined();
    expect(byId(evaluatePosture(facts({ maintenanceMode: true, maintenanceUntil: null })), "maintenance-mode")).toMatchObject({ severity: "warn", title: "Alert notifications are paused with no end time" });
    const timed = (ms: number) => byId(evaluatePosture(facts({ maintenanceMode: true, maintenanceUntil: NOW + ms })), "maintenance-mode")!;
    expect(timed(30 * 60_000)).toMatchObject({ severity: "info", title: "Alert notifications are paused for another 30 minutes" });
    expect(timed(4 * 3_600_000).title).toContain("4 hours");
    expect(timed(3 * DAY).title).toContain("3 days");
    expect(byId(evaluatePosture(facts()), "maintenance-mode")).toBeUndefined();
  });

  it("backups: none, stale, fresh", () => {
    expect(byId(evaluatePosture(facts({ backups: { lastReadyAt: null, scheduleEnabled: false } })), "backups")?.title).toBe("There is no backup yet");
    const stale = byId(evaluatePosture(facts({ backups: { lastReadyAt: NOW - 20 * DAY, scheduleEnabled: true } })), "backups")!;
    expect(stale).toMatchObject({ severity: "warn", title: "The last backup is 20 days ago" });
    expect(stale.detail).toContain("not producing");
    expect(byId(evaluatePosture(facts({ backups: { lastReadyAt: NOW - 3 * 3_600_000, scheduleEnabled: true } })), "backups")?.title).toBe("Last backup today");
  });

  it("helpdesk email: silent while off, warns when it believes the From line or names no server (nothing is read), ok when pinned", () => {
    const check = (h: Partial<PostureFacts["helpdeskEmail"]>) =>
      byId(evaluatePosture(facts({ helpdeskEmail: { enabled: true, auth: "strict", authServerSet: true, ...h } })), "helpdesk-email");
    expect(byId(evaluatePosture(facts()), "helpdesk-email")).toBeUndefined();
    expect(check({ auth: "off" })).toMatchObject({ severity: "warn" });
    expect(check({ auth: "aligned", authServerSet: false })).toMatchObject({ severity: "warn" });
    expect(check({ authServerSet: true })).toMatchObject({ severity: "ok" });
  });

  it("client address: warns while any claim is believed, notes the standard mode, ok when strict, shows the admin's own chain", () => {
    const check = (c: Partial<NonNullable<PostureFacts["clientIp"]>>) =>
      byId(evaluatePosture(facts({ clientIp: { mode: "strict", proxies: 1, fromEnv: false, yourAddress: "203.0.113.9", yourChain: [], ...c } })), "client-ip");
    expect(byId(evaluatePosture(facts()), "client-ip")).toBeUndefined();
    const any = check({ mode: "any", proxies: 0, yourAddress: "10.66.3.7", yourChain: ["10.66.3.7", "203.0.113.9"] });
    expect(any).toMatchObject({ severity: "warn", title: "Anyone can choose the address the site records for them", fix: { href: "/admin/settings/auth" } });
    expect(any?.detail).toContain("10.66.3.7 -> 203.0.113.9");
    expect(any?.detail).toContain("recorded 10.66.3.7");
    expect(check({ mode: "standard", proxies: 2 })).toMatchObject({ severity: "info", title: "The forwarded address is believed from 2 trusted proxies" });
    expect(check({ mode: "strict", proxies: 0 })?.detail).toContain("connecting address");
    expect(check({ mode: "strict", proxies: 1, fromEnv: true })).toMatchObject({ severity: "ok" });
    expect(check({ mode: "strict", proxies: 1, fromEnv: true })?.detail).toContain("TRUSTED_PROXIES");
  });

  it("backup checks: failing newest is critical, failing older warns, unchecked warns after a day, fresh is ok", () => {
    const check = (c: Partial<PostureFacts["backupChecks"]>, lastReadyAt: number | null = NOW - 3_600_000) =>
      byId(evaluatePosture(facts({ backups: { lastReadyAt, scheduleEnabled: true }, backupChecks: { lastPassedAt: NOW - DAY, newestFailing: false, failing: 0, ...c } })), "backup-check");
    expect(check({ newestFailing: true, failing: 1 })).toMatchObject({ severity: "critical", title: "The newest backup failed its check" });
    expect(check({ failing: 1 })).toMatchObject({ severity: "warn", title: "An earlier backup failed its check" });
    expect(check({ lastPassedAt: null })).toBeUndefined(); // made an hour ago: not its turn yet
    expect(check({ lastPassedAt: null }, NOW - 3 * DAY)).toMatchObject({ severity: "warn", title: "No backup has been checked" });
    expect(check({ lastPassedAt: NOW - 30 * DAY })).toMatchObject({ severity: "warn" });
    expect(check({})).toMatchObject({ severity: "ok" });
    expect(check({}, null)).toBeUndefined();
  });

  it("offsite copies: off, none yet, failing, stale, fresh", () => {
    const check = (o: Partial<PostureFacts["offsite"]>, lastReadyAt: number | null = NOW - DAY) =>
      byId(evaluatePosture(facts({ backups: { lastReadyAt, scheduleEnabled: true }, offsite: { enabled: true, lastCopyAt: NOW - DAY, failing: 0, ...o } })), "offsite");
    expect(check({ enabled: false })).toMatchObject({ severity: "info", title: "Backups are only kept on this installation" });
    expect(check({ lastCopyAt: null })).toMatchObject({ severity: "info", title: "No backup has reached the offsite bucket yet" });
    expect(check({ lastCopyAt: null, failing: 2 })?.severity).toBe("warn");
    expect(check({ lastCopyAt: NOW - 20 * DAY })).toMatchObject({ severity: "warn", title: "The last offsite copy is 20 days ago" });
    expect(check({ lastCopyAt: NOW - 20 * DAY, failing: 1 })?.detail).toContain("failing");
    expect(check({})).toMatchObject({ severity: "ok" });
    expect(check({ failing: 1 })?.severity).toBe("warn");
    // Nothing to copy until a backup exists; the "no backup" check already speaks.
    expect(check({ enabled: false }, null)).toBeUndefined();
  });

  it("audit retention: forever, short, long", () => {
    const sev = (d: number) => byId(evaluatePosture(facts({ auditRetentionDays: d })), "audit-retention")?.severity;
    expect(sev(0)).toBe("info");
    expect(sev(30)).toBe("warn");
    expect(sev(365)).toBe("ok");
  });

  it("orders by severity and keeps the counts honest", () => {
    const r = evaluatePosture(facts({ defaultAdminPassword: true, ciscoUnpinned: 1, pendingApprovals: 3 }));
    const sev = r.checks.map((c) => c.severity);
    const rank = { critical: 0, warn: 1, info: 2, ok: 3 } as const;
    expect([...sev].sort((a, b) => rank[a] - rank[b])).toEqual(sev);
    expect(r.counts.critical + r.counts.warn + r.counts.info + r.counts.ok).toBe(r.checks.length);
  });

  it("signage: nothing while unused; each loosened setting warns once Pis are set up", () => {
    const tight = { devices: 3, passwordLogin: false, rootLogin: false, onlyDashboard: true, restrictKey: true, osUpdates: true, setupPasswordSaved: false, staleFound: 0, hostKeyMismatch: 0 };
    expect(evaluatePosture(facts({ signage: tight })).checks.filter((c) => c.id.startsWith("signage-"))).toEqual([]);
    expect(evaluatePosture(facts()).checks.filter((c) => c.id.startsWith("signage-"))).toEqual([]);
    const loose = evaluatePosture(facts({ signage: { ...tight, passwordLogin: true, rootLogin: true, onlyDashboard: false, restrictKey: false, osUpdates: false, hostKeyMismatch: 1 } }));
    for (const id of ["signage-password-login", "signage-root-login", "signage-any-source", "signage-unrestricted-key", "signage-os-updates", "signage-host-key"]) {
      expect(byId(loose, id)?.severity).toBe("warn");
    }
    expect(byId(loose, "signage-password-login")?.fix?.href).toBe("/signage/security");
    // No Pi set up yet: the settings are not in force anywhere, so they are not a finding.
    expect(byId(evaluatePosture(facts({ signage: { ...tight, devices: 0, passwordLogin: true, setupPasswordSaved: true } })), "signage-password-login")).toBeUndefined();
    const notes = evaluatePosture(facts({ signage: { ...tight, setupPasswordSaved: true, staleFound: 2 } }));
    expect(byId(notes, "signage-setup-password")?.severity).toBe("info");
    expect(byId(notes, "signage-found")).toMatchObject({ severity: "info", title: "2 Pis found over a week ago and never adopted" });
  });
});
