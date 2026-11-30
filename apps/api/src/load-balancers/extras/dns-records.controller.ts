import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, BadRequestException } from "@nestjs/common";
import { PERMISSIONS, lbDnsInputSchema } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerDnsRecords } from "./dns-records.service";

/**
 * DNS records of an endpoint (docs/load-balancers.md, section 7): the routes of the contract in
 * packages/shared/src/schemas/load-balancer-routing.ts. Reads need loadbalancers:read:any; creating and removing need
 * loadbalancers:admin and operate on live DNS, so they are operational (a token needs that level).
 */
@Controller("load-balancers")
export class LoadBalancerDnsController {
  constructor(private readonly records: LoadBalancerDnsRecords) {}

  @Get("endpoints/:endpointId/dns")
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_READ_ANY)
  list(@Param("endpointId", ParseUUIDPipe) endpointId: string) {
    return this.records.list(endpointId);
  }

  @Post("endpoints/:endpointId/dns")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_ADMIN)
  @Audited({ action: "loadbalancers.dns.create", resourceType: "loadbalancer_endpoint" })
  create(@Param("endpointId", ParseUUIDPipe) endpointId: string, @Body() body: unknown) {
    const parsed = lbDnsInputSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.records.create(endpointId, parsed.data);
  }

  /** Only a record Lampstand created can be removed through this route. */
  @Delete("dns-records/:recordId")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.LOADBALANCERS_ADMIN)
  @Audited({ action: "loadbalancers.dns.delete", resourceType: "loadbalancer_dns_record" })
  remove(@Param("recordId", ParseUUIDPipe) recordId: string) {
    return this.records.remove(recordId);
  }
}
