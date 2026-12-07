"use client";

import Link from "next/link";
import { Armchair } from "lucide-react";
import { PageTitle } from "@/components/page-title";
import { useAttendance } from "../attendance-ui";

interface RoomRow {
  locationId: string;
  name: string;
  building: string;
  seats: number;
  fisheyeCameras: number;
}

/** The rooms that have a seat view: chairs drawn on the plan and at least one ceiling fisheye camera. */
export default function SeatsPage() {
  const rooms = useAttendance<RoomRow[]>("/rooms");
  const ready = (rooms.data ?? []).filter((r) => r.seats > 0 && r.fisheyeCameras > 0);
  const rest = (rooms.data ?? []).filter((r) => r.seats === 0 || r.fisheyeCameras === 0).filter((r) => r.seats > 0 || r.fisheyeCameras > 0);
  return (
    <div className="space-y-6">
      <div>
        <PageTitle icon={Armchair}>Seats</PageTitle>
        <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          Which seats are free right now, for ushers. A room needs chairs drawn on its floor plan and ceiling fisheye cameras reading it.
        </p>
      </div>
      {rooms.data === null ? <p className="text-sm text-slate-600 dark:text-slate-300">{rooms.failed ? "The rooms could not be read." : "Loading…"}</p> : null}
      {rooms.data && ready.length === 0 ? <p className="text-sm">No room is set up for this yet.</p> : null}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ready.map((r) => (
          <li key={r.locationId}>
            <Link href={`/attendance/seats/${r.locationId}`} className="block rounded-md border border-slate-300 p-3 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60">
              <span className="block font-medium">{r.name}</span>
              <span className="block text-xs text-slate-600 dark:text-slate-300">{r.building ? `${r.building} · ` : ""}{r.seats} seats · {r.fisheyeCameras} fisheye camera{r.fisheyeCameras === 1 ? "" : "s"}</span>
            </Link>
          </li>
        ))}
      </ul>
      {rest.length ? (
        <section aria-labelledby="notyet-h">
          <h2 id="notyet-h" className="mb-1 text-sm font-semibold">Not ready</h2>
          <ul className="space-y-0.5 text-sm text-slate-600 dark:text-slate-300">
            {rest.map((r) => (
              <li key={r.locationId}>{r.name}: {r.seats === 0 ? "no chairs on its plan" : "no fisheye camera"}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
