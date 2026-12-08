import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { attendanceCameras } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/**
 * The Attendance entry: a camera whose last reading failed (an hour at most: a camera is only read while an event that counts
 * by camera is on, so an old error means nothing is being counted for it now). Counters and admins see it, because only they see
 * the Cameras page it leads to. Nothing contacts a camera here; it reads what the reader already wrote.
 */
@Injectable()
export class AttendanceNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "attendance", href: "/attendance", permission: PERMISSIONS.ATTENDANCE_WRITE_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: attendanceCameras.id, name: attendanceCameras.name, error: attendanceCameras.lastError })
      .from(attendanceCameras)
      .where(and(eq(attendanceCameras.enabled, true), isNotNull(attendanceCameras.lastError), gt(attendanceCameras.lastReadAt, new Date(Date.now() - 3_600_000))));
    return rows.map((c) => ({ id: `${c.id}:read`, severity: "warning" as const, text: `Camera ${c.name} could not be read`, dismissible: true, tab: "cameras" }));
  }
}
