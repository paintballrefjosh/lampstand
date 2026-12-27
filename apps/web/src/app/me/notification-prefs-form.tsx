"use client";

import { useEffect, useState } from "react";
import { Save, Bell, Mail, Smartphone } from "lucide-react";
import { defaultChannelsFor, type NotificationKind } from "@lampstand/shared";

// Human-readable labels for the catalog. Anything not listed here falls
// back to the raw kind id so a new kind shows up immediately even before we
// give it a label.
const KIND_LABELS: Record<string, { title: string; hint: string }> = {
  "ticket.assigned": {
    title: "Ticket assigned to you",
    hint: "When someone assigns a ticket to you.",
  },
  "ticket.status_changed": {
    title: "Ticket status changes",
    hint: "Status moves on a ticket you opened or that's assigned to you.",
  },
  "ticket.comment": {
    title: "Ticket comments",
    hint: "New comment on a ticket you own or are assigned to.",
  },
  "ticket.sla_warning": {
    title: "Ticket nearing its SLA",
    hint: "A ticket assigned to you (or, for staff, one nobody has) has used most of its response or resolution time.",
  },
  "ticket.sla_breached": {
    title: "Ticket missed its SLA",
    hint: "A ticket assigned to you (or, for staff, one nobody has) went past its response or resolution target.",
  },
  "wiki.updated": {
    title: "Wiki page updates",
    hint: "A page you own or have access to is edited.",
  },
  "wiki.review_due": {
    title: "Wiki pages to review",
    hint: "A page you own has gone a long time without an edit or a check, so it may be out of date.",
  },
  "monitor.incident.opened": {
    title: "Monitoring incident opened",
    hint: "A monitored service goes down.",
  },
  "monitor.incident.resolved": {
    title: "Monitoring incident resolved",
    hint: "A previously-down service recovers.",
  },
  "monitor.incident.escalated": {
    title: "Unacknowledged incident",
    hint: "An incident has stayed open and nobody has acknowledged it (a reminder, or because you are in the escalation group).",
  },
  "monitor.flapping": {
    title: "Unstable service",
    hint: "A service keeps going down and up, and when it has settled.",
  },
  "infra.update_run": {
    title: "Host update runs",
    hint: "The result of an update run on a monitored host, one notice per host. (Monitoring staff, and whoever started the run.)",
  },
  mention: {
    title: "Mentions",
    hint: "Someone @mentions you in a comment or note.",
  },
  "checklist.assigned": {
    title: "Checklist task assigned",
    hint: "A checklist task is assigned to you.",
  },
  "user.approval_pending": {
    title: "Account awaiting approval",
    hint: "A new external account needs an admin to approve it. (Admins only.)",
  },
  "cisco.device_offline": {
    title: "Cisco switch offline",
    hint: "A Cisco switch becomes unreachable (or recovers). Per-switch toggle in switch settings.",
  },
  "cisco.port_change": {
    title: "Cisco port state change",
    hint: "A switch port goes up or down between polls.",
  },
  "cisco.config_change": {
    title: "Cisco config change",
    hint: "A switch's running-config changed (a new backup was captured).",
  },
  "cisco.uptime_change": {
    title: "Cisco switch rebooted",
    hint: "A switch's uptime reset, indicating a reboot.",
  },
  "unifi.device_offline": {
    title: "UniFi device offline",
    hint: "A UniFi device (AP, switch, gateway) goes offline or recovers. Enable in Monitoring & Network settings.",
  },
  "dns.primary_unreachable": {
    title: "DNS primary unreachable",
    hint: "The Technitium primary's API stops answering (or recovers). Enable in Monitoring & Network settings.",
  },
  "cluster.node_down": {
    title: "App node stopped",
    hint: "In a multi node deployment, a node stops checking in (or comes back). Silenced by maintenance mode. (Admins only.)",
  },
  "backup.failed": {
    title: "Scheduled backup failed",
    hint: "A scheduled backup could not be made. (Admins only.)",
  },
  "asset.overdue": {
    title: "Equipment overdue",
    hint: "An item checked out to you (or one you checked out to someone) is past the date it was due back.",
  },
  "livestream.problem": {
    title: "Livestream problem",
    hint: "A stream whose alerts go to one of your groups is not live when it should be, or has no sound or picture (and when it is back).",
  },
  "signage.device_offline": {
    title: "Signage Pi offline",
    hint: "A signage Pi has not answered for 5 minutes while its screen should be on (and when it answers again). (Signage admins.)",
  },
  "signage.screen_check": {
    title: "Signage screen not matching its schedule",
    hint: "While a schedule is running (or a TV should be on), a screen's TV is off, its Pi is not showing what is scheduled, or its content is out of date (and when it is back to normal). (Signage admins.)",
  },
  "signage.live_failed": {
    title: "Signage live feed switch failed",
    hint: "A TV could not be switched to or from the live feed. (People with Signage access.)",
  },
  "signage.pi_found": {
    title: "New Pi found",
    hint: "Continuous discovery found a Raspberry Pi that is not set up yet, when that notice is switched on in Signage settings. (Signage admins.)",
  },
  "assistant.budget": {
    title: "Assistant budget",
    hint: "The assistant has spent 80% of this month's budget, or all of it. (Admins only.)",
  },
  "loadbalancers.certificate": {
    title: "Load balancer certificate",
    hint: "A certificate keeps failing to renew, is close to expiry, or a load balancer node serves a different certificate. (Load balancer admins.)",
  },
  "loadbalancer.drift": {
    title: "Load balancer changed by hand",
    hint: "A node no longer matches what Lampstand last applied to it. (Load balancer admins.)",
  },
  "system.update_available": {
    title: "New version available",
    hint: "A newer version of the dashboard has been published. (Admins only.)",
  },
  "assistant.provider_down": {
    title: "Assistant model not answering",
    hint: "The assistant's answers keep failing on its model or provider (and when it answers again). (Admins only.)",
  },
};

interface Pref {
  /** In-app (bell + realtime) — the baseline channel for an enabled category. */
  enabled: boolean;
  /** Also deliver this category by email. */
  email: boolean;
  /** Also push it to the browsers push is turned on in. */
  push: boolean;
}

export interface PrefsResponse {
  muted?: string[];
  channels?: Record<string, string[]>;
}

/**
 * Map the stored channel array (or the muted flag) to the two-toggle model.
 * No row => default to in-app + email (matches the server's default).
 */
function toPref(kind: string, channels: string[] | undefined, muted: boolean): Pref {
  if (muted) return { enabled: false, email: false, push: false };
  const ch = channels ?? defaultChannelsFor(kind);
  const enabled = ch.length > 0;
  return { enabled, email: enabled && ch.includes("email"), push: enabled && ch.includes("push") };
}

function toPrefs(kinds: readonly NotificationKind[], data: PrefsResponse): Record<string, Pref> {
  const muted = new Set(data.muted ?? []);
  return Object.fromEntries(kinds.map((k) => [k, toPref(k, data.channels?.[k], muted.has(k))]));
}

interface Props {
  kinds: readonly NotificationKind[];
  /** Read by the page, so the table is there from the start and moves nothing below it; null (that read failed) is read here. */
  initial: PrefsResponse | null;
  push: { enabled: boolean; devices: readonly unknown[] } | null;
}

export function NotificationPrefsForm({ kinds, initial, push }: Props) {
  const [prefs, setPrefs] = useState<Record<string, Pref>>(() => (initial ? toPrefs(kinds, initial) : {}));
  const [loaded, setLoaded] = useState(initial !== null);
  // Push is offered per category only when the site allows it; it does nothing until a browser has it turned on.
  const [pushOffered, setPushOffered] = useState(push?.enabled ?? false);
  const [pushDevices, setPushDevices] = useState(push?.devices.length ?? 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  // Only when the page could not read them: load current prefs (channels + legacy muted) and fold them into the
  // enabled/email model.
  const missing = initial === null;
  useEffect(() => {
    if (!missing) return;
    let canceled = false;
    void (async () => {
      let data: PrefsResponse = {};
      try {
        const r = await fetch("/api/me/notification-prefs", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (r.ok) data = (await r.json()) as PrefsResponse;
      } catch {
        /* fall through to defaults */
      }
      try {
        const r = await fetch("/api/v1/me/push", { credentials: "same-origin", cache: "no-store" });
        if (r.ok) {
          const p = (await r.json()) as { enabled: boolean; devices: unknown[] };
          if (!canceled) {
            setPushOffered(p.enabled);
            setPushDevices(p.devices.length);
          }
        }
      } catch {
        /* no push column */
      }
      if (canceled) return;
      setPrefs(toPrefs(kinds, data));
      setLoaded(true);
    })();
    return () => {
      canceled = true;
    };
  }, [kinds, missing]);

  // The push panel above reports when a browser is added or removed.
  useEffect(() => {
    const onDevices = (e: Event) => setPushDevices(Number((e as CustomEvent<number>).detail) || 0);
    window.addEventListener("push:devices", onDevices);
    return () => window.removeEventListener("push:devices", onDevices);
  }, []);

  function setEnabled(kind: string, value: boolean) {
    setPrefs((prev) => ({
      ...prev,
      // Turning a category off also drops email; turning it on keeps whatever
      // email choice was there.
      [kind]: {
        enabled: value,
        email: value ? (prev[kind]?.email ?? false) : false,
        push: value ? (prev[kind]?.push ?? false) : false,
      },
    }));
    setOk(null);
  }

  function setEmail(kind: string, value: boolean) {
    setPrefs((prev) => ({
      ...prev,
      [kind]: { enabled: prev[kind]?.enabled ?? true, email: value, push: prev[kind]?.push ?? false },
    }));
    setOk(null);
  }

  function setPush(kind: string, value: boolean) {
    setPrefs((prev) => ({
      ...prev,
      [kind]: { enabled: prev[kind]?.enabled ?? true, email: prev[kind]?.email ?? false, push: value },
    }));
    setOk(null);
  }

  async function save() {
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      // channels is the source of truth: in-app is implied for every enabled
      // category, email is opt-in. We also clear the legacy muted list so it
      // can never override these channel choices.
      const channels: Record<string, string[]> = {};
      for (const k of kinds) {
        const p = prefs[k] ?? { enabled: true, email: true, push: false };
        channels[k] = p.enabled ? ["in_app", ...(p.email ? ["email"] : []), ...(p.push ? ["push"] : [])] : [];
      }
      const r = await fetch("/api/me/notification-prefs", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channels, muted: [] }),
      });
      if (!r.ok) {
        const body = (await r.json().catch(() => ({}))) as { message?: string | string[] };
        const msg = Array.isArray(body.message) ? body.message.join(", ") : body.message;
        setErr(msg ?? `Request failed (${r.status})`);
        return;
      }
      setOk("Preferences saved.");
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) {
    return <p className="text-sm text-slate-500 dark:text-slate-400">Loading preferences…</p>;
  }

  return (
    <div className="space-y-3">
      <ul className="divide-y divide-slate-200 rounded-md border border-slate-300 dark:divide-slate-800 dark:border-slate-800">
        {kinds.map((kind) => {
          const pref = prefs[kind] ?? { enabled: true, email: true, push: false };
          const meta = KIND_LABELS[kind] ?? { title: kind, hint: "" };
          return (
            <li key={kind} className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3">
              <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
                <Bell
                  className={`mt-0.5 h-4 w-4 shrink-0 ${pref.enabled ? "text-brand-600" : "text-slate-500 dark:text-slate-400"}`}
                  aria-hidden
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium">{meta.title}</div>
                  {meta.hint ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400">{meta.hint}</div>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={pref.enabled}
                    onChange={(e) => setEnabled(kind, e.target.checked)}
                    className="h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 focus:ring-brand-500 dark:border-slate-700 dark:bg-slate-900"
                  />
                  <span>In-app</span>
                </label>
                <label
                  className={`inline-flex items-center gap-2 text-xs ${
                    pref.enabled
                      ? "cursor-pointer text-slate-600 dark:text-slate-300"
                      : "cursor-not-allowed text-slate-400 dark:text-slate-600"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={pref.email}
                    disabled={!pref.enabled}
                    onChange={(e) => setEmail(kind, e.target.checked)}
                    className="h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 focus:ring-brand-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
                  />
                  <Mail className="h-3.5 w-3.5" aria-hidden />
                  <span>Email</span>
                </label>
                {pushOffered ? (
                  <label
                    className={`inline-flex items-center gap-2 text-xs ${
                      pref.enabled && pushDevices > 0
                        ? "cursor-pointer text-slate-600 dark:text-slate-300"
                        : "cursor-not-allowed text-slate-400 dark:text-slate-600"
                    }`}
                    title={pushDevices === 0 ? "Turn push on for a browser first (above)." : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={pref.push}
                      disabled={!pref.enabled || pushDevices === 0}
                      onChange={(e) => setPush(kind, e.target.checked)}
                      data-testid={`pref-push-${kind}`}
                      className="h-4 w-4 rounded-sm border-slate-300 text-brand-600 dark:text-brand-400 focus:ring-brand-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <Smartphone className="h-3.5 w-3.5" aria-hidden />
                    <span>Push</span>
                  </label>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-3 text-sm">
        <button
          type="button"
          onClick={save}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-white hover:bg-brand-700 disabled:opacity-50"
        >
          <Save className="h-4 w-4" aria-hidden /> Save preferences
        </button>
        {err ? <span className="text-rose-600 dark:text-rose-400">{err}</span> : null}
        {ok ? <span className="text-emerald-700 dark:text-emerald-400">{ok}</span> : null}
      </div>
    </div>
  );
}
