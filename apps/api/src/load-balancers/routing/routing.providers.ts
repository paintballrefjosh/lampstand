import type { Provider, Type } from "@nestjs/common";
import { LoadBalancerRoutingController } from "./routing.controller";
import { LoadBalancerRouting } from "./routing.service";
import { LoadBalancerRoutingPlan } from "./routing-plan.service";
import { LoadBalancerRoutingJobs } from "./routing-jobs.service";

/** Registered by load-balancers.module.ts. Add this folder's controllers and providers here, not in the module. */
export const ROUTING_CONTROLLERS: Type<unknown>[] = [LoadBalancerRoutingController];
export const ROUTING_PROVIDERS: Provider[] = [LoadBalancerRouting, LoadBalancerRoutingPlan, LoadBalancerRoutingJobs];
