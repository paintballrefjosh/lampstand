import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { PERMISSIONS, screenCheckIssues, signageUpdateNotice, type SignageDeviceStatus } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageDevices } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";
import { SIGNAGE_ONLINE_MS } from "./constants";
import { SignageDevices } from "./devices.service";
import { compareVersions } from "./agent-bundle";
import { currentAgentVersion } from "./releases.service";

/**
 * The Signage entry, from what the `signage-watch` job already decided (nothing contacts a Pi): a Pi it flagged offline
 * (silent past the limit while its screen should be on, `offline_alerted`) is critical, and so is one whose SSH host key
 * changed. Both are dismissible; a Pi that is switched off or not yet set up is left out.
 *
 * The screen check adds what is wrong with a screen while it is being checked (a schedule entry running or its TV due on): TV off,
 * showing the wrong thing, content not up to date (a warning while it is still copying), player and Pi health. A screen inside its
 * grace period raises nothing.
 *
 * Notices (the blue circle, one per Pi): an agent update waiting, and OS updates waiting when automatic updates are OFF (a Pi that
 * installs them itself says so on its device page instead). Only a Pi that is set up, switched on, trusted and answering.
 */
@Injectable()
export class SignageNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
    private readonly devices: SignageDevices,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "signage", href: "/signage", permission: PERMISSIONS.SIGNAGE_READ_ANY, collect: () => this.collect() });
  }

  /** One notice per Pi with an agent update (or OS updates, when automatic updates are off) waiting. The Signage tab row counts these too. */
  async updateNotices(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: signageDevices.id, name: signageDevices.name, agentVersion: signageDevices.agentVersion, latest: signageDevices.latest, mismatch: signageDevices.hostKeyMismatch, lastSeenAt: signageDevices.lastSeenAt })
      .from(signageDevices)
      .where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true)));
    const out: NavAlert[] = [];
    const current = await currentAgentVersion(this.db);
    const automatic = (await this.devices.security()).osUpdates;
    const now = Date.now();
    for (const d of rows) {
      const version = d.latest?.agentVersion ?? d.agentVersion;
      const notice = signageUpdateNotice({
        status: "active" satisfies SignageDeviceStatus,
        enabled: true,
        hostKeyMismatch: d.mismatch,
        online: !!d.lastSeenAt && now - d.lastSeenAt.getTime() < SIGNAGE_ONLINE_MS,
        agentVersion: version,
        agentOutOfDate: !!current && !!version && compareVersions(version, current) < 0,
        osUpdatesPending: d.latest?.osUpdatesPending ?? null,
        osUpdatesAutomatic: automatic,
      });
      if (notice) out.push({ id: `${d.id}:updates`, severity: "notice", text: `${d.name}: ${notice}`, dismissible: true, tab: "devices" });
    }
    return out;
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: signageDevices.id, name: signageDevices.name, offline: signageDevices.offlineAlerted, mismatch: signageDevices.hostKeyMismatch, lastSeenAt: signageDevices.lastSeenAt })
      .from(signageDevices)
      .where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true)));
    const out: NavAlert[] = await this.updateNotices();
    for (const d of rows) {
      if (d.offline) out.push({ id: `${d.id}:offline`, severity: "critical", text: `${d.name} is offline${d.lastSeenAt ? "" : " (never answered)"}`, dismissible: true, tab: "devices" });
      if (d.mismatch) out.push({ id: `${d.id}:hostkey`, severity: "critical", text: `${d.name}: its SSH host key changed`, dismissible: true, tab: "devices" });
    }
    // The screen check: while a screen is being checked, what is wrong with it besides being offline (shown above).
    for (const dto of await this.devices.list()) {
      if (!dto.enabled || dto.status !== "active") continue;
      for (const p of screenCheckIssues(dto.problems, dto.checking)) {
        if (p.code === "offline") continue;
        out.push({ id: `${dto.id}:check:${p.code}`, severity: p.severity === "critical" ? "critical" : "warning", text: `${dto.name}: ${p.message}`.slice(0, 200), dismissible: true, tab: "screens" });
      }
    }
    return out;
  }
}
