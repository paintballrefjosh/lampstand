import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { TopBar } from "@/components/topbar";
import { RequireModule } from "@/components/require-module";
import { AttendanceNav } from "./attendance-nav";

export const dynamic = "force-dynamic";

/** Attendance (the `attendance` module, docs/attendance.md). Each page draws its own title; the tabs come from the viewer's tier. */
export default async function AttendanceLayout({ children }: { children: ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  return (
    <RequireModule module="attendance">
      <div>
        <TopBar />
        <main id="main" className="mx-auto max-w-6xl px-4 py-8">
          <AttendanceNav />
          {children}
        </main>
      </div>
    </RequireModule>
  );
}
