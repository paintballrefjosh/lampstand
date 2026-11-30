import { Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { PERMISSIONS } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerChecks } from "./load-balancer-checks.service";
import { LoadBalancerReads } from "./load-balancer-reads.service";

const READ = PERMISSIONS.LOADBALANCERS_READ_ANY;
const ADMIN = PERMISSIONS.LOADBALANCERS_ADMIN;

/**
 * Load balancers, phase 1 (docs/load-balancers.md): the node check, the node's status and configuration, and the differences
 * between a cluster's nodes. Every route here contacts a node on request, so each is operational (a token must carry the
 * operational level); the reads need loadbalancers:read:any and the check needs loadbalancers:admin, as the probe does.
 */
@Controller("load-balancers")
export class LoadBalancerStatusController {
  constructor(
    private readonly checks: LoadBalancerChecks,
    private readonly reads: LoadBalancerReads,
  ) {}

  @Post("nodes/:nodeId/check")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.node.check", resourceType: "loadbalancer_node" })
  check(@Param("nodeId", ParseUUIDPipe) nodeId: string) {
    return this.checks.checkNode(nodeId);
  }

  @Get("nodes/:nodeId/status")
  @OperationalOnly()
  @RequirePermissions(READ)
  status(@Param("nodeId", ParseUUIDPipe) nodeId: string) {
    return this.reads.status(nodeId);
  }

  @Get("nodes/:nodeId/config")
  @OperationalOnly()
  @RequirePermissions(READ)
  config(@Param("nodeId", ParseUUIDPipe) nodeId: string) {
    return this.reads.config(nodeId);
  }

  @Get("clusters/:id/differences")
  @OperationalOnly()
  @RequirePermissions(READ)
  differences(@Param("id", ParseUUIDPipe) id: string) {
    return this.reads.differences(id);
  }
}
