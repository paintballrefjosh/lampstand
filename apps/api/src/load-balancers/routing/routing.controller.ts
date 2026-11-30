import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import { PERMISSIONS, lbApplyInputSchema, lbBackendInputSchema, lbEndpointInputSchema } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { CurrentUser, type AuthenticatedUser } from "../../auth/current-user.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerRouting } from "./routing.service";
import { LoadBalancerRoutingPlan } from "./routing-plan.service";

const READ = PERMISSIONS.LOADBALANCERS_READ_ANY;
const ADMIN = PERMISSIONS.LOADBALANCERS_ADMIN;

function parseBody<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { flatten: () => unknown } } }, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/**
 * Load balancers, routing (docs/load-balancers.md, phase 2; the contract in packages/shared/src/schemas/load-balancer-routing.ts).
 * Backends and endpoints change only the desired state; the plan reads the nodes and the apply changes them, so the apply is
 * operational. Reads need loadbalancers:read:any, changes need loadbalancers:admin.
 */
@Controller("load-balancers")
export class LoadBalancerRoutingController {
  constructor(
    private readonly routing: LoadBalancerRouting,
    private readonly plans: LoadBalancerRoutingPlan,
  ) {}

  @Get("clusters/:id/backends")
  @RequirePermissions(READ)
  listBackends(@Param("id", ParseUUIDPipe) id: string) {
    return this.routing.listBackends(id);
  }

  @Post("clusters/:id/backends")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.backend.create", resourceType: "loadbalancer_backend" })
  createBackend(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.routing.createBackend(id, parseBody(lbBackendInputSchema, body));
  }

  @Put("backends/:backendId")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.backend.update", resourceType: "loadbalancer_backend" })
  updateBackend(@Param("backendId", ParseUUIDPipe) backendId: string, @Body() body: unknown) {
    return this.routing.updateBackend(backendId, parseBody(lbBackendInputSchema, body));
  }

  @Delete("backends/:backendId")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.backend.delete", resourceType: "loadbalancer_backend" })
  deleteBackend(@Param("backendId", ParseUUIDPipe) backendId: string) {
    return this.routing.deleteBackend(backendId);
  }

  @Get("clusters/:id/endpoints")
  @RequirePermissions(READ)
  listEndpoints(@Param("id", ParseUUIDPipe) id: string) {
    return this.routing.listEndpoints(id);
  }

  @Post("clusters/:id/endpoints")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.endpoint.create", resourceType: "loadbalancer_endpoint" })
  createEndpoint(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.routing.createEndpoint(id, parseBody(lbEndpointInputSchema, body));
  }

  @Put("endpoints/:endpointId")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.endpoint.update", resourceType: "loadbalancer_endpoint" })
  updateEndpoint(@Param("endpointId", ParseUUIDPipe) endpointId: string, @Body() body: unknown) {
    return this.routing.updateEndpoint(endpointId, parseBody(lbEndpointInputSchema, body));
  }

  /** `?removeDns=true` removes the DNS records Lampstand created for the endpoint first; a failure keeps the endpoint. */
  @Delete("endpoints/:endpointId")
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.endpoint.delete", resourceType: "loadbalancer_endpoint" })
  deleteEndpoint(@Param("endpointId", ParseUUIDPipe) endpointId: string, @Query("removeDns") removeDns?: string) {
    return this.routing.deleteEndpoint(endpointId, removeDns === "true");
  }

  /** Reads every node, so it is operational. */
  @Get("clusters/:id/plan")
  @OperationalOnly()
  @RequirePermissions(READ)
  plan(@Param("id", ParseUUIDPipe) id: string) {
    return this.plans.plan(id);
  }

  @Post("clusters/:id/apply")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.apply", resourceType: "loadbalancer_cluster" })
  apply(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseBody(lbApplyInputSchema, body);
    return this.plans.apply(id, input.planId, { id: user.id, name: user.name ?? user.email ?? null });
  }

  @Get("clusters/:id/applies")
  @RequirePermissions(READ)
  listApplies(@Param("id", ParseUUIDPipe) id: string) {
    return this.plans.listApplies(id);
  }

  @Get("applies/:applyId")
  @RequirePermissions(READ)
  getApply(@Param("applyId", ParseUUIDPipe) applyId: string) {
    return this.plans.getApply(applyId);
  }
}
