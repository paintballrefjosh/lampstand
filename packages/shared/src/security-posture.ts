import { isSingleTenant } from "./oauth-policy";
import { OFFSITE_STALE_DAYS } from "./backup-offsite";
import { judgeVerification, type VerifyFacts } from "./backup-verify";
import type { ClientIpMode } from "./client-ip";

/**
 * The admin "Security" overview: facts about how the site is set up, judged by plain rules into a list of checks an
 * administrator can read top to bottom. The API gathers `PostureFacts` (counts and settings, never secrets); everything
 * else is here so the rules are unit-tested (`apps/api/test/security-posture.test.ts`) and the page only draws them.
 */
export type PostureSeverity = "critical" | "warn" | "info" | "ok";

export interface PostureFacts {
  now: number; // epoch ms
  siteUrlSet: boolean;
  smtpConfigured: boolean;
  /** A live updater can replace the running software from Admin > Updates. */
  upgradesFromWeb?: boolean;
  /** The built-in admin account still has the password it was installed with (its change is still forced). */
  defaultAdminPassword: boolean;
  admins: { total: number; withoutTotp: number };
  users: { total: number; withoutTotp: number };
  requireTotpAdmin: boolean;
  requireTotpAll: boolean;
  signIn: {
    google: { enabled: boolean; workspaceDomain: string; allowExternal: boolean };
    microsoft: { enabled: boolean; tenant: string; allowedDomains: number };
  };
  pendingApprovals: number;
  apiTokens: {
    enabled: boolean;
    active: number;
    neverExpire: number;
    operational: number;
    /** Active tokens not used for 90 days (or never used and older than that). */
    idle: number;
  };
  ciscoUnpinned: number;
  maintenanceMode: boolean;
  /** End of the maintenance window (epoch ms), or null when it has none. Only meaningful while `maintenanceMode`. */
  maintenanceUntil: number | null;
  backups: { lastReadyAt: number | null; scheduleEnabled: boolean };
  /** Re-reads of stored backups (see backup-verify.ts). */
  backupChecks: VerifyFacts;
  /** Copies in a second bucket: switched on, newest verified copy (epoch ms), backups whose last copy attempt failed. */
  offsite: { enabled: boolean; lastCopyAt: number | null; failing: number };
  /** The helpdesk mailbox: switched on, how sure it is of a sender (`strict` | `aligned` | `off`), and whether the mail server's name is set. */
  helpdeskEmail: { enabled: boolean; auth: string; authServerSet: boolean };
  auditRetentionDays: number;
  /** The status page is also published without sign-in (`monitoring.status_public`). */
  publicStatus?: boolean;
  /**
   * Which forwarded address counts as a person's (client-ip.ts), plus what the asking admin's own request looked like:
   * the forwarded chain as it reached the API (leftmost first) and the entry the site picked from it.
   */
  clientIp?: { mode: ClientIpMode; proxies: number; fromEnv: boolean; yourAddress: string | null; yourChain: string[] };
  /** Signage (only when at least one Pi is set up or a setup password is saved; docs/signage.md section 6). */
  signage?: {
    devices: number;
    passwordLogin: boolean;
    rootLogin: boolean;
    onlyDashboard: boolean;
    restrictKey: boolean;
    /** Automatic OS updates. */
    osUpdates: boolean;
    setupPasswordSaved: boolean;
    /** Pis found more than a week ago, still not set up or dismissed. */
    staleFound: number;
    /** Set-up Pis whose host key changed (the dashboard refuses them until someone trusts the new key). */
    hostKeyMismatch: number;
  };
}

export interface PostureCheck {
  id: string;
  title: string;
  severity: PostureSeverity;
  detail: string;
  /** Where to fix it, when there is a page for that. */
  fix?: { label: string; href: string };
}

export interface PostureReport {
  checks: PostureCheck[];
  counts: Record<PostureSeverity, number>;
}

const RANK: Record<PostureSeverity, number> = { critical: 0, warn: 1, info: 2, ok: 3 };
const DAY = 86_400_000;
const plural = (n: number, one: string, many: string = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function ageText(ms: number): string {
  const days = Math.floor(ms / DAY);
  if (days < 1) return "today";
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function evaluatePosture(f: PostureFacts): PostureReport {
  const checks: PostureCheck[] = [];
  const add = (c: PostureCheck) => checks.push(c);

  if (f.upgradesFromWeb) {
    add({
      id: "upgrades-from-web",
      title: "Upgrades can be started from the web interface",
      severity: "info",
      detail: "The updater service holds the Docker socket, which is full control of the server. An administrator with their password or code can start an upgrade. Turn it off by removing UPGRADE_FROM_UI from the server's .env.",
      fix: { label: "Open Updates", href: "/admin/updates" },
    });
  }

  // ---- who can get in ----
  if (f.defaultAdminPassword) {
    add({
      id: "default-admin-password",
      title: "The built-in admin still has its starting password",
      severity: "critical",
      detail: "Anyone who knows the install default can sign in as administrator. Sign in as that account and choose a password.",
      fix: { label: "Open users", href: "/admin/users" },
    });
  } else {
    add({ id: "default-admin-password", title: "No account is using the install password", severity: "ok", detail: "The built-in admin has chosen its own password." });
  }

  const enforced = f.requireTotpAdmin || f.requireTotpAll;
  if (f.admins.total > 0 && f.admins.withoutTotp === 0) {
    add({ id: "admin-two-factor", title: "Every administrator uses two-factor", severity: "ok", detail: `${plural(f.admins.total, "administrator")}, all with an authenticator.` });
  } else if (f.admins.withoutTotp > 0) {
    add({
      id: "admin-two-factor",
      title: `${plural(f.admins.withoutTotp, "administrator")} without two-factor`,
      severity: "warn",
      detail: enforced
        ? "Two-factor is required, but these people have not set it up yet: they can read but not change anything until they do."
        : `Of ${f.admins.total} administrators. Turn on "Require two-factor for administrators" so a stolen password is not enough.`,
      fix: { label: "Sign-in settings", href: "/admin/settings/auth" },
    });
  }
  if (f.users.total > f.admins.total) {
    const others = f.users.withoutTotp - f.admins.withoutTotp;
    if (f.requireTotpAll) {
      add({ id: "user-two-factor", title: "Two-factor is required for everyone", severity: "ok", detail: "Anyone without it is asked to set it up before they can change anything." });
    } else if (others > 0) {
      add({
        id: "user-two-factor",
        title: `${plural(others, "other account")} without two-factor`,
        severity: "info",
        detail: "Two-factor is optional for non-administrators. Requiring it for everyone is a choice for the church to make.",
        fix: { label: "Sign-in settings", href: "/admin/settings/auth" },
      });
    }
  }
  if (f.admins.total > 5) {
    add({
      id: "admin-count",
      title: `${f.admins.total} people are administrators`,
      severity: "info",
      detail: "Administrators can change everything. Consider a lower tier for people who only run one area.",
      fix: { label: "Open groups", href: "/admin/groups" },
    });
  }

  // ---- outside sign-in ----
  if (f.signIn.microsoft.enabled && f.signIn.microsoft.allowedDomains === 0 && !isSingleTenant(f.signIn.microsoft.tenant)) {
    add({
      id: "microsoft-sign-in",
      title: "Microsoft sign-in is refusing everyone",
      severity: "warn",
      detail: "It is on, but the tenant is a shared endpoint and no allowed domains are set, so it would be open to any organization and is turned away. Set the allowed domains, or a specific tenant id.",
      fix: { label: "Microsoft settings", href: "/admin/settings/microsoft" },
    });
  } else if (f.signIn.microsoft.enabled) {
    add({ id: "microsoft-sign-in", title: "Microsoft sign-in is limited to your organization", severity: "ok", detail: "A specific tenant or a list of allowed domains is set." });
  }
  if (f.signIn.google.enabled) {
    const g = f.signIn.google;
    if (g.allowExternal) {
      add({
        id: "google-sign-in",
        title: "Anyone with a Google account may ask for access",
        severity: "info",
        detail: g.workspaceDomain
          ? `People outside ${g.workspaceDomain} wait for an administrator's approval before they can see anything.`
          : "Every new account waits for an administrator's approval before it can see anything.",
        fix: { label: "Google settings", href: "/admin/settings/google" },
      });
    } else if (!g.workspaceDomain) {
      add({
        id: "google-sign-in",
        title: "Any verified Google account can sign in",
        severity: "warn",
        detail: "No workspace domain is set and external accounts are not held for approval, so a stranger with a Gmail address is let in with the default access.",
        fix: { label: "Google settings", href: "/admin/settings/google" },
      });
    } else {
      add({ id: "google-sign-in", title: "Google sign-in is limited to your domain", severity: "ok", detail: `Only ${g.workspaceDomain} accounts are accepted.` });
    }
  }
  if (f.pendingApprovals > 0) {
    add({
      id: "pending-approvals",
      title: `${plural(f.pendingApprovals, "account")} waiting for approval`,
      severity: "info",
      detail: "People who signed in from outside your domain and cannot see anything until approved.",
      fix: { label: "Open users", href: "/admin/users" },
    });
  }

  // ---- API tokens ----
  if (!f.apiTokens.enabled) {
    add({ id: "api-tokens", title: "API tokens are switched off", severity: "ok", detail: "No script or agent can sign in with a token." });
  } else if (f.apiTokens.neverExpire > 0) {
    add({
      id: "api-tokens",
      title: `${plural(f.apiTokens.neverExpire, "API token")} never expire${f.apiTokens.neverExpire === 1 ? "s" : ""}`,
      severity: "warn",
      detail: "A token that never expires is a password that never changes. Replace it with one that does, or lower the maximum lifetime.",
      fix: { label: "API tokens", href: "/admin/api-tokens" },
    });
  } else if (f.apiTokens.idle > 0) {
    add({
      id: "api-tokens",
      title: `${plural(f.apiTokens.idle, "API token")} not used for 90 days`,
      severity: "info",
      detail: "Revoke tokens nobody uses any more.",
      fix: { label: "API tokens", href: "/admin/api-tokens" },
    });
  } else {
    add({ id: "api-tokens", title: "API tokens all expire and are in use", severity: "ok", detail: `${plural(f.apiTokens.active, "active token")}.` });
  }
  if (f.apiTokens.enabled && f.apiTokens.operational > 0) {
    add({
      id: "api-tokens-operational",
      title: `${plural(f.apiTokens.operational, "token")} can act on live equipment`,
      severity: "info",
      detail: "These tokens may change switches, DNS records and ProPresenter. Check each still needs to.",
      fix: { label: "API tokens", href: "/admin/api-tokens" },
    });
  }

  // ---- equipment ----
  if (f.ciscoUnpinned > 0) {
    add({
      id: "cisco-host-keys",
      title: `${plural(f.ciscoUnpinned, "switch", "switches")} without a pinned host key`,
      severity: "warn",
      detail: "The first poll records the key; until then a connection could be to an impostor. Check the switch is reachable.",
      fix: { label: "Open Cisco", href: "/monitoring/network-cisco" },
    });
  }

  if (f.signage) {
    const g = f.signage;
    const fix = { label: "Open Signage security settings", href: "/signage/security" };
    const pis = plural(g.devices, "signage Pi");
    if (g.devices > 0 && g.passwordLogin) {
      add({ id: "signage-password-login", title: "Signage Pis may accept password logins", severity: "warn", detail: `Setup leaves the Pi's own SSH rule on ${pis}, which on Raspberry Pi OS takes a password, so anyone on that network who learns it can log in. The dashboard only needs its key: turn on "Refuse password logins".`, fix });
    }
    if (g.devices > 0 && g.rootLogin) {
      add({ id: "signage-root-login", title: "Signage Pis allow root to log in over SSH", severity: "warn", detail: `Root may log in directly on ${pis}. The dashboard never needs it.`, fix });
    }
    if (g.devices > 0 && !g.onlyDashboard) {
      add({ id: "signage-any-source", title: "Signage Pis take SSH from any address", severity: "warn", detail: `SSH on ${pis} answers every address, not only the dashboard's servers and the extra ones listed.`, fix });
    }
    if (g.devices > 0 && !g.restrictKey) {
      add({ id: "signage-unrestricted-key", title: "The dashboard's key opens a full shell on signage Pis", severity: "warn", detail: "With the key restricted, it can only run signage-ctl; unrestricted, a copy of it is a login to every Pi.", fix });
    }
    if (g.devices > 0 && !g.osUpdates) {
      add({ id: "signage-os-updates", title: "Signage Pis do not install OS updates by themselves", severity: "warn", detail: `Security fixes reach ${pis} only when someone presses Install OS updates on each one.`, fix: { label: "Open Signage settings", href: "/signage/settings" } });
    }
    if (g.setupPasswordSaved) {
      add({ id: "signage-setup-password", title: "A setup password for new Pis is saved", severity: "info", detail: "The Imager password is stored (encrypted) so new Pis can be set up without typing it. Remove it when no more Pis are coming.", fix: { label: "Open Signage settings", href: "/signage/settings" } });
    }
    if (g.staleFound > 0) {
      add({ id: "signage-found", title: `${plural(g.staleFound, "Pi")} found over a week ago and never adopted`, severity: "info", detail: "A Raspberry Pi answered a discovery scan and nobody adopted or dismissed it. Check it is one of yours.", fix: { label: "Open Signage devices", href: "/signage/devices?tab=found" } });
    }
    if (g.hostKeyMismatch > 0) {
      add({ id: "signage-host-key", title: `${plural(g.hostKeyMismatch, "signage Pi")} presented a different host key`, severity: "warn", detail: "The dashboard refused to log in. A reinstalled Pi does this; so would something pretending to be it. Trust the new key only once you know which.", fix: { label: "Open Signage devices", href: "/signage/devices?tab=attention" } });
    }
  }

  // ---- running the site ----
  if (f.maintenanceMode && f.maintenanceUntil === null) {
    add({
      id: "maintenance-mode",
      title: "Alert notifications are paused with no end time",
      severity: "warn",
      detail: "Maintenance mode is on and nothing will turn it off: incidents are recorded but nobody is told. Switch it off when the work is done, or set it again with an end time.",
      fix: { label: "Open Monitoring", href: "/monitoring" },
    });
  } else if (f.maintenanceMode && f.maintenanceUntil !== null) {
    const mins = Math.max(1, Math.round((f.maintenanceUntil - f.now) / 60_000));
    const left = mins < 90 ? plural(mins, "minute") : mins < 36 * 60 ? plural(Math.round(mins / 60), "hour") : plural(Math.round(mins / 1440), "day");
    add({
      id: "maintenance-mode",
      title: `Alert notifications are paused for another ${left}`,
      severity: "info",
      detail: "Maintenance mode has an end time, so alerts resume by themselves. Incidents are recorded meanwhile.",
      fix: { label: "Open Monitoring", href: "/monitoring" },
    });
  }
  if (f.publicStatus) {
    add({
      id: "public-status",
      title: "The status page is public",
      severity: "info",
      detail: "Anyone with the address can read /public-status without signing in: the names chosen for the status page, whether each is up, and the notice. Make sure those names say nothing you would not put on a noticeboard.",
      fix: { label: "Open Monitoring settings", href: "/monitoring/settings" },
    });
  }
  if (f.clientIp) {
    const c = f.clientIp;
    const fix = { label: "Authentication settings", href: "/admin/settings/auth" };
    const seen =
      c.yourChain.length > 1
        ? ` Your own request arrived through ${c.yourChain.join(" -> ")} (the last one is what connected to this site), and the site recorded ${c.yourAddress ?? "nothing"}.`
        : c.yourAddress
          ? ` The site recorded ${c.yourAddress} for your own request.`
          : "";
    if (c.mode === "any") {
      add({
        id: "client-ip",
        title: "Anyone can choose the address the site records for them",
        severity: "warn",
        detail:
          `No trusted proxy is set, so the site believes whatever forwarded address a request claims. A made-up one steps around the per-address sign-in and rate limits, and the audit log records it. Set "Trusted proxies" to your load balancer's address, or switch on strict mode with an empty list if nothing sits in front of the site.${seen}`,
        fix,
      });
    } else if (c.mode === "standard") {
      add({
        id: "client-ip",
        title: `The forwarded address is believed from ${plural(c.proxies, "trusted proxy", "trusted proxies")}`,
        severity: "info",
        detail: `This is right only if the proxy replaces the forwarded address. Most (nginx, HAProxy, cloud load balancers) add to it, which lets a sender put a made-up address first: switch on strict mode for those.${seen}`,
        fix,
      });
    } else {
      add({
        id: "client-ip",
        title: "The site records each person's real address",
        severity: "ok",
        detail: `${c.proxies === 0 ? "Nothing is trusted in front of the site, so the connecting address is used." : `Forwarded addresses are read from the right, past ${plural(c.proxies, "trusted proxy", "trusted proxies")}${c.fromEnv ? " (TRUSTED_PROXIES in .env, until the setting is filled in)" : ""}.`}${seen}`,
      });
    }
  }
  if (!f.siteUrlSet) {
    add({
      id: "site-url",
      title: "The site address is not set",
      severity: "warn",
      detail: "Password-reset and invitation emails carry a link that does not open until the Site URL is set.",
      fix: { label: "Site settings", href: "/admin/settings/site" },
    });
  }
  if (!f.smtpConfigured) {
    add({
      id: "smtp",
      title: "Outgoing email is not set up",
      severity: "warn",
      detail: "Password resets, alert emails and invitations cannot be delivered.",
      fix: { label: "SMTP settings", href: "/admin/settings/smtp" },
    });
  }
  if (f.backups.lastReadyAt === null) {
    add({
      id: "backups",
      title: "There is no backup yet",
      severity: "warn",
      detail: "Nothing can be restored if the database is lost.",
      fix: { label: "Backups", href: "/admin/backups" },
    });
  } else if (f.now - f.backups.lastReadyAt > 8 * DAY) {
    add({
      id: "backups",
      title: `The last backup is ${ageText(f.now - f.backups.lastReadyAt)}`,
      severity: "warn",
      detail: f.backups.scheduleEnabled ? "A schedule is on but is not producing backups. Check the Backups page." : "No schedule is turned on.",
      fix: { label: "Backups", href: "/admin/backups" },
    });
  } else {
    add({ id: "backups", title: `Last backup ${ageText(f.now - f.backups.lastReadyAt)}`, severity: "ok", detail: f.backups.scheduleEnabled ? "A schedule is on." : "Taken by hand; no schedule is turned on." });
  }
  if (f.backups.lastReadyAt !== null) {
    const offsiteFix = { label: "Offsite copies", href: "/admin/backups?tab=offsite" };
    if (!f.offsite.enabled) {
      add({
        id: "offsite",
        title: "Backups are only kept on this installation",
        severity: "info",
        detail: "A copy in another bucket survives losing this machine or its storage.",
        fix: offsiteFix,
      });
    } else if (f.offsite.lastCopyAt === null) {
      add({
        id: "offsite",
        title: "No backup has reached the offsite bucket yet",
        severity: f.offsite.failing > 0 ? "warn" : "info",
        detail: f.offsite.failing > 0 ? "The last attempt failed. See the Offsite tab for the reason." : "Copies are made after each scheduled backup.",
        fix: offsiteFix,
      });
    } else if (f.now - f.offsite.lastCopyAt > OFFSITE_STALE_DAYS * DAY) {
      add({
        id: "offsite",
        title: `The last offsite copy is ${ageText(f.now - f.offsite.lastCopyAt)}`,
        severity: "warn",
        detail: f.offsite.failing > 0 ? "Copies are failing. See the Offsite tab for the reason." : "Backups are being made but not copied. Check that the offsite schedule option is on.",
        fix: offsiteFix,
      });
    } else {
      add({ id: "offsite", title: `Last offsite copy ${ageText(f.now - f.offsite.lastCopyAt)}`, severity: f.offsite.failing > 0 ? "warn" : "ok", detail: f.offsite.failing > 0 ? "Some copies are failing. See the Offsite tab." : "Backups are also kept in another bucket." , fix: f.offsite.failing > 0 ? offsiteFix : undefined });
    }
  }
  const verdict = judgeVerification(f.backupChecks, f.backups.lastReadyAt, f.now);
  if (verdict) add({ id: "backup-check", ...verdict, fix: verdict.severity === "ok" ? undefined : { label: "Backups", href: "/admin/backups" } });
  if (f.helpdeskEmail.enabled) {
    const fix = { label: "Help Desk email settings", href: "/tickets/settings" };
    if (f.helpdeskEmail.auth === "off") {
      add({
        id: "helpdesk-email",
        title: "Email to the helpdesk is not checked for who sent it",
        severity: "warn",
        detail: "Anyone who can send mail to the help address can open tickets and comment as any person with an account, by writing their address in the From line.",
        fix,
      });
    } else if (!f.helpdeskEmail.authServerSet) {
      add({
        id: "helpdesk-email",
        title: "Helpdesk email is not being read",
        severity: "warn",
        detail: "Sender checks need your mail server's name, so that only a check it wrote is believed (a sender can forge one). Until it is filled in, mail waits in the mailbox and no tickets are opened from it.",
        fix,
      });
    } else {
      add({ id: "helpdesk-email", title: "Helpdesk email only trusts senders your mail server confirmed", severity: "ok", detail: "Tickets are opened only for accounts whose sender checks passed." });
    }
  }
  if (f.auditRetentionDays === 0) {
    add({ id: "audit-retention", title: "The audit log is kept forever", severity: "info", detail: "It grows without limit. Set a retention window in the site settings.", fix: { label: "Site settings", href: "/admin/settings/site/retention" } });
  } else if (f.auditRetentionDays < 90) {
    add({ id: "audit-retention", title: `The audit log keeps only ${f.auditRetentionDays} days`, severity: "warn", detail: "A problem found later than that cannot be traced.", fix: { label: "Site settings", href: "/admin/settings/site/retention" } });
  } else {
    add({ id: "audit-retention", title: `The audit log keeps ${f.auditRetentionDays} days`, severity: "ok", detail: "Long enough to trace a problem found later." });
  }

  // Most urgent first; within a severity keep the order above (it reads as: people, sign-in, tokens, equipment, running).
  const ordered = checks.map((c, i) => ({ c, i })).sort((a, b) => RANK[a.c.severity] - RANK[b.c.severity] || a.i - b.i).map((x) => x.c);
  const counts: Record<PostureSeverity, number> = { critical: 0, warn: 0, info: 0, ok: 0 };
  for (const c of ordered) counts[c.severity]++;
  return { checks: ordered, counts };
}
