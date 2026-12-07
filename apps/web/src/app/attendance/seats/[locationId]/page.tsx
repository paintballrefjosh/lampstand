"use client";

import { use, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PERMISSIONS, type AttendancePlan, type RoomSeats, type SeatState } from "@lampstand/shared";
import { can, useViewer } from "@/components/assets-ui";
import { usePoll } from "@/lib/use-poll";
import { fmtTime, getJson, useAttendance } from "../../attendance-ui";
import { PlanBackdrop, PlanObjectShape, drawOrder } from "../../plan-svg";

type Reply = RoomSeats & { eventNow: { id: string; title: string } | null };

const SEAT = 1.4;

/** How a seat is drawn: color and shape both say its state, so the map reads without color. */
function Seat({ x, y, state }: { x: number; y: number; state: SeatState }) {
  const half = SEAT / 2;
  if (state === "taken") {
    return (
      <g>
        <rect x={x - half} y={y - half} width={SEAT} height={SEAT} rx={0.3} className="fill-red-600 stroke-red-800 dark:fill-red-400 dark:stroke-red-200" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <circle cx={x} cy={y} r={SEAT * 0.22} className="fill-white dark:fill-slate-900" />
      </g>
    );
  }
  if (state === "free") {
    return <rect x={x - half} y={y - half} width={SEAT} height={SEAT} rx={0.3} className="fill-green-600 stroke-green-800 dark:fill-green-400 dark:stroke-green-200" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
  }
  return <rect x={x - half} y={y - half} width={SEAT} height={SEAT} rx={0.3} className="fill-slate-200 stroke-slate-500 dark:fill-slate-700 dark:stroke-slate-400" strokeWidth={1} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />;
}

/**
 * Which seats are free, for an usher on a tablet or computer (docs/attendance.md, "Seat view"). Colors and positions only: no camera
 * picture is shown or kept. It asks every few seconds; the data itself is only as new as each camera's last reading, which the page says.
 */
export default function SeatViewPage({ params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = use(params);
  const me = useViewer();
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const plan = useAttendance<AttendancePlan>(`/plans/${locationId}`);
  const [seats, setSeats] = useState<Reply | null>(null);
  const [problem, setProblem] = useState<number | null>(null);
  const [at, setAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await getJson<Reply>(`/rooms/${locationId}/seats`);
    if (r.ok) {
      setSeats(r.data);
      setProblem(null);
      setAt(new Date().toISOString());
    } else setProblem(r.status);
  }, [locationId]);
  usePoll(load, 7000);

  const others = useMemo(() => drawOrder(plan.data?.objects ?? []).filter((o) => o.type !== "chair" && o.type !== "chair-row" && o.type !== "person"), [plan.data]);
  const p = plan.data;
  const c = seats?.counts;
  const total = seats?.seats.length ?? 0;
  const stale = seats !== null && total > 0 && c!.unknown === total;

  return (
    <div className="space-y-4">
      <Link href="/attendance/seats" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden /> All rooms</Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{p?.locationName ?? "Seats"}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {seats?.eventNow ? `${seats.eventNow.title} is on.` : "No event that reads the cameras is on right now."}
            {seats?.oldestReadAt ? ` The cameras last read the room at ${fmtTime(seats.oldestReadAt)}.` : ""}
            {at ? ` Checked ${fmtTime(at)}.` : ""}
          </p>
        </div>
        {c ? (
          <dl className="flex flex-wrap gap-3 text-sm" aria-label="Seat totals">
            <div className="rounded-md border border-slate-300 px-3 py-1.5 dark:border-slate-700"><dt className="flex items-center gap-1.5"><svg width="14" height="14" aria-hidden><rect width="14" height="14" rx="3" className="fill-green-600 dark:fill-green-400" /></svg> Free</dt><dd className="text-2xl font-semibold">{c.free}</dd></div>
            <div className="rounded-md border border-slate-300 px-3 py-1.5 dark:border-slate-700"><dt className="flex items-center gap-1.5"><svg width="14" height="14" aria-hidden><rect width="14" height="14" rx="3" className="fill-red-600 dark:fill-red-400" /><circle cx="7" cy="7" r="3" className="fill-white dark:fill-slate-900" /></svg> Taken</dt><dd className="text-2xl font-semibold">{c.taken}</dd></div>
            <div className="rounded-md border border-slate-300 px-3 py-1.5 dark:border-slate-700"><dt className="flex items-center gap-1.5"><svg width="14" height="14" aria-hidden><rect x="0.5" y="0.5" width="13" height="13" rx="3" strokeDasharray="3 2" className="fill-slate-200 stroke-slate-500 dark:fill-slate-700 dark:stroke-slate-400" /></svg> Cannot tell</dt><dd className="text-2xl font-semibold">{c.unknown}</dd></div>
            <div className="rounded-md border border-slate-300 px-3 py-1.5 dark:border-slate-700"><dt>People in the room</dt><dd className="text-2xl font-semibold">{seats?.people}</dd></div>
          </dl>
        ) : null}
      </div>

      <div role="status" aria-live="polite" className="space-y-2">
        {problem === 403 ? <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">Live seat availability is shown to counters and admins. An admin can turn it on for everyone in Attendance Settings.</p> : null}
        {problem !== null && problem !== 403 ? <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">The seats could not be read{problem ? ` (${problem})` : ""}. The map below is the last one that was.</p> : null}
        {seats && total === 0 ? <p className="text-sm">This room has no chairs on its floor plan.{admin ? <> <Link href={`/attendance/plans/${locationId}`} className="text-brand-700 underline dark:text-brand-300">Draw them in the plan</Link>.</> : null}</p> : null}
        {seats && seats.cameras.length === 0 ? <p className="text-sm">This room has no ceiling fisheye camera.{admin ? <> <Link href="/attendance/cameras" className="text-brand-700 underline dark:text-brand-300">Add one on the Cameras page</Link>.</> : null}</p> : null}
        {stale ? <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">No camera has read this room lately, so every seat shows as unknown. Cameras read a room while an event that uses cameras is on.</p> : null}
      </div>

      {p && seats ? (
        <svg
          role="img"
          aria-label={`Seat map of ${p.locationName}: ${c!.free} free, ${c!.taken} taken, ${c!.unknown} cannot be told.`}
          viewBox={`-1 -1 ${p.widthFt + 2} ${p.depthFt + 2}`}
          className="w-full rounded-md border border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
          style={{ aspectRatio: `${p.widthFt + 2} / ${p.depthFt + 2}` }}
        >
          <PlanBackdrop plan={{ ...p, hasImage: false }} objects={[]}>
            <g opacity={0.55}>{others.map((o) => <PlanObjectShape key={o.id} o={o} />)}</g>
            {seats.seats.map((s) => <Seat key={s.id} x={s.x} y={s.y} state={s.state} />)}
          </PlanBackdrop>
        </svg>
      ) : null}

      {seats && seats.cameras.length ? (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {seats.cameras.map((cam) => `${cam.name}: ${cam.fresh ? `read ${cam.readAt ? fmtTime(cam.readAt) : ""}` : "not reading"}`).join(" · ")}. A seat far from every camera, or one a camera has not read lately, is shown as unknown rather than guessed.
        </p>
      ) : null}
    </div>
  );
}
