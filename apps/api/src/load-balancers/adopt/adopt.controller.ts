import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { PERMISSIONS, lbAdoptInputSchema } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerAdoption } from "./load-balancer-adoption.service";

/**
 * Adoption (docs/load-balancers.md, phase 5). Both routes read the nodes' configuration live, so both are operational; the
 * POST changes Lampstand's own rows only and nothing on a node.
 */
@Controller("load-balancers")
export class LoadBalancerAdoptController {
  constructor(private readonly adoption: LoadBalancerAdoption) {}

  @Get("clusters/:id/adoptable")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_READ_ANY)
  adoptable(@Param("id", ParseUUIDPipe) id: string) {
    return this.adoption.adoptable(id);
  }

  @Post("clusters/:id/adopt")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_ADMIN)
  @Audited({ action: "loadbalancers.adopt", resourceType: "loadbalancer_cluster" })
  adopt(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = lbAdoptInputSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.adoption.adopt(id, parsed.data);
  }
}
