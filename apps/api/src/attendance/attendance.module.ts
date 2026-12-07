import { Module } from "@nestjs/common";
import { UnifiModule } from "../unifi/unifi.module";
import { AttendanceController } from "./attendance.controller";
import { PlansService } from "./plans.service";
import { EventsService } from "./events.service";
import { CamerasService } from "./cameras.service";
import { AttendanceNavAlerts } from "./attendance.nav-alerts";

/** Attendance (docs/attendance.md). DB, settings, attachments and cluster jobs come from global modules; UniFi gives Protect snapshots. */
@Module({ imports: [UnifiModule], controllers: [AttendanceController], providers: [PlansService, EventsService, CamerasService, AttendanceNavAlerts] })
export class AttendanceModule {}
