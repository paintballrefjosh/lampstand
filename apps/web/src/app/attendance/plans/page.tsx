"use client";

import Link from "next/link";
import { Map as MapIcon } from "lucide-react";
import { PERMISSIONS } from "@lampstand/shared";
import { PageTitle } from "@/components/page-title";
import { can, useViewer } from "@/components/assets-ui";
import { useAttendance } from "../attendance-ui";

interface RoomRow {
  locationId: string;
  name: string;
  building: string;
  hasPlan: boolean;
  boxes: number;
  hasImage: boolean;
}

/** Every room (from Rooms) with whether its floor plan is drawn. Admins open one to draw it and place its count boxes. */
export default function PlansPage() {
  const me = useViewer();
  const admin = can(me, PERMISSIONS.ATTENDANCE_ADMIN);
  const rooms = useAttendance<RoomRow[]>("/rooms");
  return (
    <div className="space-y-6">
      <div>
        <PageTitle icon={MapIcon}>Floor plans</PageTitle>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Each room can have a plan: a picture of the room, the chairs, tables and stage drawn on it, and the count boxes counters type numbers into. Rooms come from <Link className="underline" href="/rooms">Rooms</Link>.
        </p>
      </div>
      {!admin ? <p className="text-sm text-slate-600 dark:text-slate-300">Only an Attendance admin can draw plans.</p> : null}
      {rooms.data === null ? <p className="text-sm text-slate-600 dark:text-slate-300">Loading…</p> : null}
      {rooms.data?.length === 0 ? <p className="text-sm">There are no rooms yet. <Link className="underline" href="/rooms">Add one in Rooms</Link>.</p> : null}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(rooms.data ?? []).map((r) => (
          <li key={r.locationId} className="rounded-md border border-slate-300 p-3 dark:border-slate-800">
            <div className="font-medium">{r.name}</div>
            {r.building ? <div className="text-xs text-slate-600 dark:text-slate-300">{r.building}</div> : null}
            <div className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {r.hasPlan ? `${r.boxes} count ${r.boxes === 1 ? "box" : "boxes"}${r.hasImage ? ", with a picture" : ""}` : "No plan yet"}
            </div>
            {admin ? <Link href={`/attendance/plans/${r.locationId}`} className="mt-2 inline-block text-sm text-brand-700 hover:underline dark:text-brand-300">{r.hasPlan ? "Edit the plan" : "Draw the plan"}</Link> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
