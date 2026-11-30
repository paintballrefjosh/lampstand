"use client";

import { useState } from "react";
import { lbBackendInputSchema, type LbBackend } from "@lampstand/shared";
import { DialogFrame } from "@/components/modal";
import { lbCall } from "./lb-client";
import { lbBtnPrimary, lbBtnSecondary, lbDialog, lbError, lbHint, lbIconBtn, lbInput, lbLabel } from "./lb-ui";
import { Plus, Trash2 } from "lucide-react";

interface ServerRow {
  key: string;
  name: string;
  address: string;
  port: string;
  weight: string;
  backup: boolean;
}

interface BackendDraft {
  name: string;
  balance: string;
  hcType: "none" | "tcp" | "http";
  hcPath: string;
  hcExpect: string;
  hcInterval: string;
  tlsEnabled: boolean;
  tlsVerify: boolean;
  servers: ServerRow[];
}

// Not crypto.randomUUID: it is missing on plain HTTP (an insecure context), which is how a LAN address is usually reached.
let rowSeq = 0;
function newRow(seed: Partial<ServerRow> = {}): ServerRow {
  rowSeq += 1;
  return {
    key: `srv-${Date.now().toString(36)}-${rowSeq}`,
    name: "",
    address: "",
    port: "",
    weight: "100",
    backup: false,
    ...seed,
  };
}

function draftFrom(b: LbBackend | null): BackendDraft {
  if (!b) {
    return {
      name: "",
      balance: "roundrobin",
      hcType: "tcp",
      hcPath: "/",
      hcExpect: "",
      hcInterval: "5",
      tlsEnabled: false,
      tlsVerify: true,
      servers: [newRow({ name: "web1" })],
    };
  }
  return {
    name: b.name,
    balance: b.balance,
    hcType: b.healthCheck.type,
    hcPath: b.healthCheck.path,
    hcExpect: b.healthCheck.expectStatus === null ? "" : String(b.healthCheck.expectStatus),
    hcInterval: String(b.healthCheck.intervalSec),
    tlsEnabled: b.tls.enabled,
    tlsVerify: b.tls.verify,
    servers: b.servers.map((s) => newRow({ name: s.name, address: s.address, port: String(s.port), weight: String(s.weight), backup: s.backup })),
  };
}

/** The draft as the shared schema reads it; the schema then decides what is valid (the API checks the same). */
function candidateFrom(d: BackendDraft) {
  return {
    name: d.name.trim(),
    balance: d.balance,
    healthCheck: {
      type: d.hcType,
      path: d.hcPath,
      expectStatus: d.hcExpect.trim() === "" ? null : Number(d.hcExpect),
      intervalSec: Number(d.hcInterval),
    },
    tls: { enabled: d.tlsEnabled, verify: d.tlsVerify },
    servers: d.servers.map((s) => ({
      name: s.name.trim(),
      address: s.address.trim(),
      port: Number(s.port),
      weight: s.weight.trim() === "" ? 100 : Number(s.weight),
      backup: s.backup,
    })),
  };
}

export function BackendDialog({
  clusterId,
  existing,
  onClose,
  onSaved,
}: {
  clusterId: string;
  existing: LbBackend | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState<BackendDraft>(() => draftFrom(existing));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function set<K extends keyof BackendDraft>(key: K, value: BackendDraft[K]) {
    setD((prev) => ({ ...prev, [key]: value }));
  }
  function setServer(key: string, patch: Partial<ServerRow>) {
    setD((prev) => ({ ...prev, servers: prev.servers.map((s) => (s.key === key ? { ...s, ...patch } : s)) }));
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const parsed = lbBackendInputSchema.safeParse(candidateFrom(d));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue && issue.path.length ? `${issue.path.map(String).join(" > ")}: ` : "";
      setError(`${where}${issue?.message ?? "Check the backend."}`);
      return;
    }
    setBusy(true);
    const res = existing
      ? await lbCall("PUT", `backends/${existing.id}`, parsed.data)
      : await lbCall("POST", `clusters/${clusterId}/backends`, parsed.data);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onSaved();
  }

  const title = existing ? `Edit backend ${existing.name}` : "Add a backend";
  const idBase = existing ? `lb-backend-${existing.id}` : "lb-backend-new";

  return (
    <DialogFrame onClose={onClose} label={title} overlayClassName="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" className={lbDialog}>
      <form onSubmit={save} className="space-y-5" aria-labelledby={`${idBase}-title`} noValidate>
        <h2 id={`${idBase}-title`} className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          {title}
        </h2>
        {error ? (
          <p role="alert" className={lbError}>
            {error}
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`${idBase}-name`} className={lbLabel}>
              Name
            </label>
            <input id={`${idBase}-name`} className={lbInput} value={d.name} onChange={(e) => set("name", e.target.value)} aria-describedby={`${idBase}-name-hint`} />
            <p id={`${idBase}-name-hint`} className={lbHint}>
              Letters, numbers, dot, dash and underscore. HAProxy uses it in the configuration.
            </p>
          </div>
          <div>
            <label htmlFor={`${idBase}-balance`} className={lbLabel}>
              Balancing
            </label>
            <select id={`${idBase}-balance`} className={lbInput} value={d.balance} onChange={(e) => set("balance", e.target.value)}>
              <option value="roundrobin">Round robin</option>
              <option value="leastconn">Least connections</option>
              <option value="source">Source address (same client, same server)</option>
              <option value="first">First available</option>
            </select>
          </div>
        </div>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">Health check</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor={`${idBase}-hc`} className={lbLabel}>
                Check type
              </label>
              <select id={`${idBase}-hc`} className={lbInput} value={d.hcType} onChange={(e) => set("hcType", e.target.value as BackendDraft["hcType"])}>
                <option value="tcp">TCP connection</option>
                <option value="http">HTTP request</option>
                <option value="none">None</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${idBase}-hc-path`} className={lbLabel}>
                Path (HTTP)
              </label>
              <input id={`${idBase}-hc-path`} className={lbInput} value={d.hcPath} disabled={d.hcType !== "http"} onChange={(e) => set("hcPath", e.target.value)} />
            </div>
          </div>
          <div className="max-w-xs">
            <label htmlFor={`${idBase}-hc-interval`} className={lbLabel}>
              Interval (seconds)
            </label>
            <input id={`${idBase}-hc-interval`} className={lbInput} inputMode="numeric" value={d.hcInterval} disabled={d.hcType === "none"} onChange={(e) => set("hcInterval", e.target.value)} />
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">TLS to the servers</legend>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={d.tlsEnabled} onChange={(e) => set("tlsEnabled", e.target.checked)} />
            Connect to the servers over HTTPS
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={d.tlsVerify} disabled={!d.tlsEnabled} onChange={(e) => set("tlsVerify", e.target.checked)} />
            Check the servers' certificates
          </label>
          <p className={lbHint}>Turn off the check only for a server with a certificate from an internal authority that is not uploaded here.</p>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-slate-800 dark:text-slate-200">Servers</legend>
          <div className="space-y-3">
            {d.servers.map((s, i) => (
              <div key={s.key} className="grid gap-2 rounded-md border border-slate-200 p-3 sm:grid-cols-[1fr_1.5fr_0.7fr_0.7fr_auto_auto] sm:items-end dark:border-slate-800">
                <div>
                  <label htmlFor={`${s.key}-name`} className={lbLabel}>
                    Server name
                  </label>
                  <input id={`${s.key}-name`} className={lbInput} value={s.name} onChange={(e) => setServer(s.key, { name: e.target.value })} />
                </div>
                <div>
                  <label htmlFor={`${s.key}-address`} className={lbLabel}>
                    Address
                  </label>
                  <input id={`${s.key}-address`} className={lbInput} value={s.address} onChange={(e) => setServer(s.key, { address: e.target.value })} />
                </div>
                <div>
                  <label htmlFor={`${s.key}-port`} className={lbLabel}>
                    Port
                  </label>
                  <input id={`${s.key}-port`} className={lbInput} inputMode="numeric" value={s.port} onChange={(e) => setServer(s.key, { port: e.target.value })} />
                </div>
                <div>
                  <label htmlFor={`${s.key}-weight`} className={lbLabel}>
                    Weight
                  </label>
                  <input id={`${s.key}-weight`} className={lbInput} inputMode="numeric" value={s.weight} onChange={(e) => setServer(s.key, { weight: e.target.value })} />
                </div>
                <label className="inline-flex items-center gap-2 pb-2 text-sm">
                  <input type="checkbox" checked={s.backup} onChange={(e) => setServer(s.key, { backup: e.target.checked })} />
                  Backup only
                </label>
                <button
                  type="button"
                  aria-label={`Remove server ${s.name || i + 1}`}
                  className={lbIconBtn}
                  disabled={d.servers.length <= 1}
                  onClick={() => set("servers", d.servers.filter((x) => x.key !== s.key))}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className={lbBtnSecondary} disabled={d.servers.length >= 64} onClick={() => set("servers", [...d.servers, newRow()])}>
            <Plus className="mr-1 inline h-4 w-4" aria-hidden /> Add server
          </button>
        </fieldset>

        <div className="flex flex-wrap justify-end gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
          <button type="button" className={lbBtnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={lbBtnPrimary} disabled={busy}>
            {busy ? "Saving..." : "Save backend"}
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
