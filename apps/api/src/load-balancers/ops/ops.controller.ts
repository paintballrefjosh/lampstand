import { BadRequestException, Body, Controller, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { PERMISSIONS, lbServerStateInputSchema } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerServerState } from "./server-state.service";

/**
 * Operations on live servers (docs/load-balancers.md, phase 4): drain, maintenance and ready. Needs loadbalancers:operate
 * (the moderator tier) and changes the running nodes, so it is operational.
 */
@Controller("load-balancers")
export class LoadBalancerOpsController {
  constructor(private readonly serverState: LoadBalancerServerState) {}

  @Post("clusters/:id/servers/state")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_OPERATE)
  @Audited({ action: "loadbalancers.server.state", resourceType: "loadbalancer_cluster" })
  setState(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = lbServerStateInputSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.serverState.setState(id, parsed.data);
  }
}
