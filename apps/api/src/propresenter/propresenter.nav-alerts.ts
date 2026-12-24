import { Injectable, type OnModuleInit } from "@nestjs/common";
import { PERMISSIONS } from "@lampstand/shared";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";
import { PropresenterService } from "./propresenter.service";

/**
 * The ProPresenter entry: a computer not answering, one alert each. A warning a person can dismiss, since the machine is often switched
 * off between services; it shows again once ProPresenter has answered and then stops. The registry caches the answer, so
 * the probe runs at most every few seconds however many people have a page open.
 */
@Injectable()
export class PropresenterNavAlerts implements OnModuleInit {
  constructor(
    private readonly registry: NavAlertRegistry,
    private readonly propresenter: PropresenterService,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "propresenter", href: "/propresenter", permission: PERMISSIONS.PROPRESENTER_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const h = await this.propresenter.health();
    return h.machines
      .filter((m) => !m.reachable)
      .map((m) => ({
        id: `unreachable:${m.id}`,
        severity: "warning" as const,
        text: `${h.machines.length > 1 ? `ProPresenter "${m.name}"` : "ProPresenter"} is not answering${m.error ? `: ${m.error}` : ""}`.slice(0, 160),
        dismissible: true,
      }));
  }
}
