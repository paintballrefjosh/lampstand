"use client";

import { useEffect, useId, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { PROPRESENTER_DEFAULT_PORT, PROPRESENTER_SAVED, type ProPresenterMachineInfo } from "@lampstand/shared";
import { RoomSelect, sendJson, useRooms } from "@/components/assets-ui";
import { Modal } from "../../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Label, btnCls, dangerCls, inputCls, primaryCls } from "../../signage/signage-ui";

/** The list of ProPresenter computers, with add, edit and remove. */
export function MachinesEditor() {
  const [list, setList] = useState<ProPresenterMachineInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<ProPresenterMachineInfo | "new" | null>(null);
  const [removing, setRemoving] = useState<ProPresenterMachineInfo | null>(null);

  async function load() {
    const r = await fetch("/api/propresenter/machines", { credentials: "same-origin", cache: "no-store" }).catch(() => null);
    setFailed(!r?.ok);
    if (r?.ok) setList((await r.json()) as ProPresenterMachineInfo[]);
  }
  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="space-y-3">
      {failed ? <ErrorLine text="The list could not be read." /> : null}
      {list === null && !failed ? <p className="text-sm text-slate-500 dark:text-slate-400">Loading…</p> : null}
      {list?.length === 0 ? <p className="text-sm text-slate-600 dark:text-slate-300">None yet.</p> : null}
      {list?.length ? (
        <ul className="space-y-2">
          {list.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 px-3 py-2 dark:border-slate-800">
              <span className="mr-auto min-w-0">
                <span className="block text-sm font-medium text-slate-900 dark:text-slate-100">{m.name}</span>
                <span className="block break-all text-xs text-slate-600 dark:text-slate-300">
                  {m.host}:{m.port}
                  {m.locationName ? ` · ${m.locationName}` : ""}
                  {m.password ? " · password saved" : ""}
                </span>
              </span>
              <button type="button" className={btnCls} aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)}>
                <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
              </button>
              <button type="button" className={dangerCls} aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <button type="button" className={primaryCls} onClick={() => setEditing("new")}>
        <Plus className="h-4 w-4" aria-hidden /> Add a ProPresenter
      </button>
      {editing ? (
        <MachineForm
          initial={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {removing ? (
        <RemoveMachine
          machine={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            setRemoving(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function RemoveMachine({ machine, onClose, onRemoved }: { machine: ProPresenterMachineInfo; onClose: () => void; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setErr(null);
    try {
      await sendJson(`/api/propresenter/machines/${machine.id}`, "DELETE");
      onRemoved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={`Remove ${machine.name}?`} onClose={onClose}>
      <p className="mb-3 text-sm text-slate-700 dark:text-slate-200">The dashboard forgets its address and password. Nothing changes on the computer itself.</p>
      <ErrorLine text={err} />
      <div className="flex justify-end gap-2">
        <button type="button" className={btnCls} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className={dangerCls} disabled={busy} onClick={() => void remove()}>
          Remove
        </button>
      </div>
    </Modal>
  );
}

function MachineForm({ initial, onClose, onSaved }: { initial: ProPresenterMachineInfo | null; onClose: () => void; onSaved: () => void }) {
  const id = useId();
  const [rooms] = useRooms();
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? PROPRESENTER_DEFAULT_PORT));
  const [locationId, setLocationId] = useState<string | null>(initial?.locationId ?? null);
  // null = the box was not touched: the stored password (if any) stays.
  const [password, setPassword] = useState<string | null>(null);
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  const saved = !!initial?.password;
  const secret = clear ? "" : (password || (saved ? PROPRESENTER_SAVED : ""));

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    setTest(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const body = { name: name.trim(), host: host.trim(), port: Number(port), password: secret, locationId };
      await sendJson(initial ? `/api/propresenter/machines/${initial.id}` : "/api/propresenter/machines", initial ? "PATCH" : "POST", body);
      onSaved();
    });
  };

  return (
    <Modal title={initial ? `Edit ${initial.name}` : "Add a ProPresenter"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={`${id}-name`} hint="What people pick on the ProPresenter page.">
            Name
          </Label>
          <input id={`${id}-name`} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Sanctuary" />
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <div>
            <Label htmlFor={`${id}-host`}>Host name or address</Label>
            <input id={`${id}-host`} className={inputCls} value={host} onChange={(e) => setHost(e.target.value)} required maxLength={253} placeholder="10.20.30.40" autoCapitalize="none" spellCheck={false} />
          </div>
          <div>
            <Label htmlFor={`${id}-port`}>Port</Label>
            <input id={`${id}-port`} type="number" min={1} max={65535} className={inputCls} value={port} onChange={(e) => setPort(e.target.value)} required />
          </div>
        </div>
        <div>
          <Label htmlFor={`${id}-pw`} hint={saved ? "One is saved. Leave empty to keep it; a new address needs it typed again." : "Leave empty if ProPresenter has none."}>
            Password
          </Label>
          <input id={`${id}-pw`} type="password" autoComplete="new-password" className={inputCls} value={password ?? ""} onChange={(e) => setPassword(e.target.value)} disabled={clear} maxLength={256} />
          {saved ? (
            <label className="mt-1 inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} /> Remove the saved password
            </label>
          ) : null}
        </div>
        <div>
          <Label htmlFor={`${id}-room`}>Room</Label>
          <RoomSelect id={`${id}-room`} value={locationId} onChange={setLocationId} rooms={rooms} className={inputCls} />
        </div>
        <ErrorLine text={err} />
        <p role="status" className={`text-sm empty:hidden ${test?.ok ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"}`}>
          {test?.message}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={`${btnCls} mr-auto`}
            disabled={busy || !host.trim()}
            onClick={() => void run(async () => setTest(await sendJson("/api/propresenter/test", "POST", { ...(initial ? { id: initial.id } : {}), host: host.trim(), port: Number(port), password: secret })))}
          >
            Test connection
          </button>
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={busy || !name.trim() || !host.trim()}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
