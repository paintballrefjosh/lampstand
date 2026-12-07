"use client";

import { use } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { AttendancePlan } from "@lampstand/shared";
import { useAttendance } from "../../attendance-ui";
import { PlanEditor } from "./plan-editor";

export default function PlanEditorPage({ params }: { params: Promise<{ locationId: string }> }) {
  const { locationId } = use(params);
  const plan = useAttendance<AttendancePlan>(`/plans/${locationId}`);
  return (
    <div className="space-y-4">
      <Link href="/attendance/plans" className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"><ArrowLeft className="h-4 w-4" aria-hidden /> Floor plans</Link>
      {plan.failed === 403 ? <p className="text-sm">Only an Attendance admin can draw plans.</p> : null}
      {plan.failed === 404 ? <p className="text-sm">That room does not exist.</p> : null}
      {plan.data ? <PlanEditor initial={plan.data} onSaved={plan.reload} /> : plan.failed ? null : <p className="text-sm text-slate-600 dark:text-slate-300">Loading…</p>}
    </div>
  );
}
