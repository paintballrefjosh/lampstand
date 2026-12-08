import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { lbCertificates, lbNodes } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";
import { certificateProblems } from "./certificates/certificate-rules";

/**
 * The Load balancers entry, from what the checks and jobs have stored (nothing contacts a node): a node whose last check
 * failed (critical) or warned, a degraded node, and a certificate that is not renewing (critical), is expiring or is served
 * differently by a node.
 */
@Injectable()
export class LoadBalancersNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "loadbalancers", href: "/load-balancers", permission: PERMISSIONS.LOADBALANCERS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const out: NavAlert[] = [];
    const [nodes, certs] = await Promise.all([this.db.select().from(lbNodes), this.db.select().from(lbCertificates)]);
    for (const n of nodes) {
      const failing = n.lastCheck?.results.find((r) => r.status !== "ok");
      if (n.lastCheck?.status === "fail" || n.lastCheck?.status === "warn") {
        out.push({
          id: `check:${n.id}`,
          severity: n.lastCheck.status === "fail" ? "critical" : "warning",
          text: `${n.name}: ${failing?.message ?? "the last check found a problem"}`.slice(0, 160),
          dismissible: true,
          tab: `${n.clusterId}/overview`,
        });
      }
      if (n.degraded !== "") {
        out.push({ id: `degraded:${n.id}`, severity: "warning", text: `${n.name} is degraded and will be resynced before the next change`, dismissible: true, tab: `${n.clusterId}/overview` });
      }
    }
    const now = new Date();
    for (const c of certs) {
      const label = c.names.join(", ");
      for (const problem of certificateProblems({
        attempts: c.attempts,
        lastError: c.lastError,
        notAfter: c.notAfter,
        issued: c.certPem !== null,
        now,
        nodes: (c.nodeState ?? []).map((s) => ({ nodeId: s.nodeId, serving: s.serving })),
      })) {
        const text =
          problem === "renewal-failing"
            ? `Certificate for ${label} is not renewing`
            : problem === "expiring"
              ? `Certificate for ${label} expires soon`
              : `A node serves another certificate for ${label}`;
        out.push({ id: `cert:${c.id}:${problem}`, severity: problem === "renewal-failing" ? "critical" : "warning", text: text.slice(0, 160), dismissible: true, tab: `${c.clusterId}/certificates` });
      }
    }
    return out;
  }
}
