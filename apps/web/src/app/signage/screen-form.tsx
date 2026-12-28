"use client";

import { useEffect, useId, useState } from "react";
import { SIGNAGE_RESOLUTIONS, SIGNAGE_RESOLUTION_MODES, type SignageLiveTimerSource, type SignagePlaylist, type SignageResolution, type SignageScreen, type SignageScreenGroup } from "@lampstand/shared";
import { sendJson } from "@/components/assets-ui";
import { Modal } from "../monitoring/network-cisco/cisco-ui";
import { ErrorLine, Label, PlaylistSelect, btnCls, inputCls, primaryCls } from "./signage-ui";

/** Add or edit a screen (Signage admins). */
export function ScreenFormModal({
  initial,
  groups,
  playlists,
  onClose,
  onSaved,
}: {
  initial: SignageScreen | null;
  groups: SignageScreenGroup[];
  playlists: SignagePlaylist[];
  onClose: () => void;
  onSaved: (s: SignageScreen) => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [orientation, setOrientation] = useState(initial?.orientation ?? "landscape");
  const [tvControl, setTvControl] = useState(initial?.tvControl ?? "none");
  const [rokuIp, setRokuIp] = useState(initial?.rokuIp ?? "");
  const [hdmiInput, setHdmiInput] = useState<string>(initial?.hdmiInput ?? "");
  const [silentWhenOff, setSilentWhenOff] = useState(initial?.tvSilentWhenOff ?? false);
  const [liveInput, setLiveInput] = useState<string>(initial?.liveInput ?? "");
  const [timer, setTimer] = useState({ machine: initial?.liveProPresenterId ?? "", uuid: initial?.liveTimerUuid ?? "", name: initial?.liveTimerName ?? "" });
  const [timers, setTimers] = useState<SignageLiveTimerSource[] | "failed" | null>(null);
  const [fallback, setFallback] = useState<string | null>(initial?.fallbackPlaylistId ?? null);
  const [groupIds, setGroupIds] = useState<string[]>(initial?.groupIds ?? []);
  const [resolution, setResolution] = useState<SignageResolution>(initial?.resolution ?? "1080p");
  const [volume, setVolume] = useState(initial?.volume ?? 100);
  const [muted, setMuted] = useState(initial?.muted ?? false);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [timersAsked, setTimersAsked] = useState(0);
  const wantTimers = tvControl !== "none" && !!liveInput;
  useEffect(() => {
    if (!wantTimers) return;
    let canceled = false;
    setTimers(null);
    void fetch("/api/signage/live/timers", { credentials: "same-origin", cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<SignageLiveTimerSource[]>) : Promise.reject(new Error(String(r.status)))))
      .catch(() => "failed" as const)
      .then((t) => !canceled && setTimers(t));
    return () => {
      canceled = true;
    };
  }, [wantTimers, timersAsked]);

  // A timer is chosen as "computer/timer": two computers can have timers of the same name.
  const sources = Array.isArray(timers) ? timers : [];
  const timerKey = timer.uuid ? `${timer.machine}/${timer.uuid}` : "";
  const listed = sources.flatMap((s) => s.timers.map((t) => ({ key: `${s.id}/${t.uuid}`, machine: s.id, uuid: t.uuid, name: t.name })));
  const chosen = listed.find((t) => t.key === timerKey);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const body = {
      name: name.trim(),
      orientation,
      tvControl,
      rokuIp: tvControl === "roku_ecp" && rokuIp.trim() ? rokuIp.trim() : null,
      hdmiInput: hdmiInput || null,
      tvSilentWhenOff: tvControl !== "none" && silentWhenOff,
      liveInput: tvControl !== "none" && liveInput ? liveInput : null,
      liveProPresenterId: tvControl !== "none" && liveInput && timer.uuid && timer.machine ? timer.machine : null,
      liveTimerUuid: tvControl !== "none" && liveInput && timer.uuid ? timer.uuid : null,
      liveTimerName: tvControl !== "none" && liveInput && timer.uuid ? (chosen?.name ?? timer.name) : null,
      fallbackPlaylistId: fallback,
      resolution,
      volume,
      muted,
      groupIds,
      notes,
      enabled,
    };
    try {
      const saved = initial ? await sendJson<SignageScreen>(`/api/signage/screens/${initial.id}`, "PATCH", body) : await sendJson<SignageScreen>("/api/signage/screens", "POST", body);
      onSaved(saved);
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={initial ? `Edit ${initial.name}` : "Add a screen"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <Label htmlFor={`${id}-name`}>Name</Label>
          <input id={`${id}-name`} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="Lobby" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-or`}>Orientation</Label>
            <select id={`${id}-or`} className={inputCls} value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)}>
              <option value="landscape">Landscape</option>
              <option value="portrait">Portrait (TV on its side)</option>
            </select>
          </div>
          <div>
            <Label htmlFor={`${id}-tv`}>TV control</Label>
            <select id={`${id}-tv`} className={inputCls} value={tvControl} onChange={(e) => setTvControl(e.target.value as typeof tvControl)}>
              <option value="roku_ecp">Roku TV (over the network)</option>
              <option value="cec">HDMI-CEC (most other TVs)</option>
              <option value="none">None (the TV stays as it is)</option>
            </select>
          </div>
        </div>
        {tvControl === "roku_ecp" ? (
          <div>
            <Label htmlFor={`${id}-roku`} hint="Leave empty: the Pi finds the Roku on its own network. Give it to reach the TV when the Pi does not answer.">
              Roku address
            </Label>
            <input id={`${id}-roku`} className={inputCls} value={rokuIp} onChange={(e) => setRokuIp(e.target.value)} placeholder="10.20.30.40" inputMode="decimal" />
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-res`} hint="The picture mode the Pi forces on the TV at boot. Changing it needs Apply settings on the device, which restarts the Pi.">
              Resolution
            </Label>
            <select id={`${id}-res`} className={inputCls} value={resolution} onChange={(e) => setResolution(e.target.value as SignageResolution)}>
              {SIGNAGE_RESOLUTIONS.map((r) => (
                <option key={r} value={r}>
                  {SIGNAGE_RESOLUTION_MODES[r].label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor={`${id}-vol`} hint="For videos set to play their sound. The TV's own volume still applies.">
              Sound volume ({volume}%)
            </Label>
            <input id={`${id}-vol`} type="range" min={0} max={100} step={5} className="w-full" value={volume} onChange={(e) => setVolume(Number(e.target.value))} disabled={muted} />
            <label className="mt-1 inline-flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} /> Muted (no sound at all on this screen)
            </label>
          </div>
        </div>
        {tvControl !== "none" ? (
          <div>
            <Label htmlFor={`${id}-in`} hint="Chosen each time the TV is switched on.">
              TV input the Pi is plugged into
            </Label>
            <select id={`${id}-in`} className={inputCls} value={hdmiInput} onChange={(e) => setHdmiInput(e.target.value)}>
              <option value="">Leave the input alone</option>
              {["InputHDMI1", "InputHDMI2", "InputHDMI3", "InputHDMI4"].map((i) => (
                <option key={i} value={i}>
                  {i.replace("Input", "")}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {tvControl !== "none" ? (
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-1" checked={silentWhenOff} onChange={(e) => setSilentWhenOff(e.target.checked)} />
            <span>
              This TV answers nothing while it is off
              <span className="block text-xs text-slate-500 dark:text-slate-400">Some TVs only listen for the on command. Tick this and the Screens page shows OFF whenever the Pi gets no answer from the TV.</span>
            </span>
          </label>
        ) : null}
        {tvControl !== "none" ? (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">Live feed</legend>
            <div>
              <Label htmlFor={`${id}-live`} hint="The TV input carrying the live feed. It needs the Pi's input set above, to switch back to.">
                Live feed input
              </Label>
              <select id={`${id}-live`} className={inputCls} value={liveInput} onChange={(e) => setLiveInput(e.target.value)}>
                <option value="">No live feed</option>
                {["InputHDMI1", "InputHDMI2", "InputHDMI3", "InputHDMI4"].map((i) => (
                  <option key={i} value={i} disabled={i === hdmiInput}>
                    {i.replace("Input", "")}
                  </option>
                ))}
              </select>
            </div>
            {liveInput ? (
              <div>
                <Label htmlFor={`${id}-timer`} hint="While this timer runs the TV shows the live feed; when it stops the slides come back.">
                  Follow a ProPresenter timer
                </Label>
                <div className="flex gap-2">
                  <select
                    id={`${id}-timer`}
                    className={inputCls}
                    value={timerKey}
                    onChange={(e) => {
                      const t = listed.find((x) => x.key === e.target.value);
                      setTimer(t ? { machine: t.machine, uuid: t.uuid, name: t.name } : { machine: "", uuid: "", name: "" });
                    }}
                  >
                    <option value="">None (buttons only)</option>
                    {timerKey && !chosen ? <option value={timerKey}>{timer.name || "The saved timer"} (not in the list)</option> : null}
                    {sources
                      .filter((s) => s.timers.length)
                      .map((s) => {
                        const options = s.timers.map((t) => (
                          <option key={t.uuid} value={`${s.id}/${t.uuid}`}>
                            {t.name}
                          </option>
                        ));
                        return sources.length > 1 ? (
                          <optgroup key={s.id} label={s.name}>
                            {options}
                          </optgroup>
                        ) : (
                          options
                        );
                      })}
                  </select>
                  <button type="button" className={btnCls} onClick={() => setTimersAsked((n) => n + 1)}>
                    Reload timers
                  </button>
                </div>
                <p role="status" className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {timers === null
                    ? "Asking ProPresenter for its timers…"
                    : timers === "failed"
                      ? "The list of timers could not be read."
                      : sources.length === 0
                        ? "No ProPresenter is set up: add one on the ProPresenter settings page."
                        : sources
                            .filter((s) => !s.reachable || s.timers.length === 0)
                            .map((s) => `${sources.length > 1 ? s.name : "ProPresenter"} ${s.reachable ? "has no timers yet." : `did not answer: ${s.error ?? "unknown reason"}.`}`)
                            .join(" ")}
                </p>
              </div>
            ) : null}
          </fieldset>
        ) : null}
        <div>
          <Label htmlFor={`${id}-fb`} hint="Shown whenever nothing is scheduled.">
            Fallback playlist
          </Label>
          <PlaylistSelect id={`${id}-fb`} value={fallback} onChange={setFallback} playlists={playlists} allowNone="The logo slide" />
        </div>
        {groups.length ? (
          <fieldset>
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">Screen groups</legend>
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {groups.map((g) => (
                <label key={g.id} className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={groupIds.includes(g.id)} onChange={(e) => setGroupIds(e.target.checked ? [...groupIds, g.id] : groupIds.filter((x) => x !== g.id))} />
                  {g.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div>
          <Label htmlFor={`${id}-notes`}>Notes</Label>
          <textarea id={`${id}-notes`} className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Show content on this screen
        </label>
        <ErrorLine text={err} />
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primaryCls} disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
