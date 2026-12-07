import { Module } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { LoggerModule } from "nestjs-pino";

import { DbModule } from "./db/db.module";
import { ClusterModule } from "./cluster/cluster.module";
import { RestoreWriteGuard } from "./cluster/restore-gate";
import { HealthModule } from "./health/health.module";
import { MetricsModule } from "./metrics/metrics.module";
import { AuthModule } from "./auth/auth.module";
import { UsersModule } from "./users/users.module";
import { GroupsModule } from "./groups/groups.module";
import { AuditModule } from "./audit/audit.module";
import { SettingsModule } from "./settings/settings.module";
import { NotesModule } from "./notes/notes.module";
import { TicketsModule } from "./tickets/tickets.module";
import { WikiModule } from "./wiki/wiki.module";
import { AttachmentsModule } from "./attachments/attachments.module";
import { DashboardModule } from "./dashboard/dashboard.module";
import { MailerModule } from "./mailer/mailer.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { MonitorsModule } from "./monitors/monitors.module";
import { NavAlertsModule } from "./nav-alerts/nav-alerts.module";
import { InfraModule } from "./infra/infra.module";
import { PrintersModule } from "./printers/printers.module";
import { UnifiModule } from "./unifi/unifi.module";
import { PropresenterModule } from "./propresenter/propresenter.module";
import { SearchModule } from "./search/search.module";
import { TagsModule } from "./tags/tags.module";
import { TicketCategoriesModule } from "./ticket-categories/ticket-categories.module";
import { MentionsModule } from "./mentions/mentions.module";
import { ActivityModule } from "./activity/activity.module";
import { RetentionModule } from "./retention/retention.module";
import { SecurityPostureModule } from "./security-posture/security-posture.module";
import { PlanningCenterModule } from "./planning-center/planning-center.module";
import { ChecklistsModule } from "./checklists/checklists.module";
import { RealtimeModule } from "./realtime/realtime.module";
import { SavedViewsModule } from "./saved-views/saved-views.module";
import { AuthTokensModule } from "./auth-tokens/auth-tokens.module";
import { CiscoModule } from "./cisco/cisco.module";
import { SwitchModelsModule } from "./switch-models/switch-models.module";
import { RacksModule } from "./racks/racks.module";
import { AlertsModule } from "./alerts/alerts.module";
import { RenewalsModule } from "./renewals/renewals.module";
import { AssetsModule } from "./assets/assets.module";
import { LivestreamsModule } from "./livestreams/livestreams.module";
import { AttendanceModule } from "./attendance/attendance.module";
import { SignageModule } from "./signage/signage.module";
import { ServiceMonitoringModule } from "./service-monitoring/service-monitoring.module";
import { ReportsModule } from "./reports/reports.module";
import { AssistantModule } from "./assistant/assistant.module";
import { IpamModule } from "./ipam/ipam.module";
import { UpsModule } from "./ups/ups.module";
import { DnsModule } from "./dns/dns.module";
import { ApiTokensModule } from "./api-tokens/api-tokens.module";
import { McpModule } from "./mcp/mcp.module";
import { BackupModule } from "./backup/backup.module";
import { ClusterAdminModule } from "./cluster-admin/cluster-admin.module";
import { UpdatesModule } from "./updates/updates.module";
import { AvailabilityModule } from "./availability/availability.module";
import { LoadBalancersModule } from "./load-balancers/load-balancers.module";
import { SessionGuard } from "./auth/session.guard";
import { PermissionsGuard } from "./auth/permissions.guard";
import { AuditInterceptor } from "./audit/audit.interceptor";

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? "info",
        transport:
          process.env.NODE_ENV === "production"
            ? undefined
            : { target: "pino-pretty", options: { colorize: true, singleLine: true } },
        redact: ["req.headers.cookie", "req.headers.authorization"],
      },
    }),
    DbModule,
    ClusterModule,
    HealthModule,
    MetricsModule,
    AuthModule,
    UsersModule,
    GroupsModule,
    AuditModule,
    SettingsModule,
    RealtimeModule,
    AttachmentsModule,
    MailerModule,
    NotificationsModule,
    NotesModule,
    TicketsModule,
    WikiModule,
    DashboardModule,
    MonitorsModule,
    NavAlertsModule,
    InfraModule,
    PrintersModule,
    UnifiModule,
    PropresenterModule,
    SearchModule,
    TagsModule,
    TicketCategoriesModule,
    MentionsModule,
    ActivityModule,
    RetentionModule,
    SecurityPostureModule,
    PlanningCenterModule,
    ChecklistsModule,
    SavedViewsModule,
    AuthTokensModule,
    CiscoModule,
    SwitchModelsModule,
    RacksModule,
    AlertsModule,
    RenewalsModule,
    AssetsModule,
    LivestreamsModule,
    AttendanceModule,
    SignageModule,
    ServiceMonitoringModule,
    ReportsModule,
    AssistantModule,
    IpamModule,
    UpsModule,
    DnsModule,
    ApiTokensModule,
    McpModule,
    BackupModule,
    ClusterAdminModule,
    UpdatesModule,
    AvailabilityModule,
    LoadBalancersModule,
  ],
  providers: [
    // First, so a change is refused before anything else looks at it while a backup is being restored.
    { provide: APP_GUARD, useClass: RestoreWriteGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
