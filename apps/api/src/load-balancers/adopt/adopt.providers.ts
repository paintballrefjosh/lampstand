import type { Provider, Type } from "@nestjs/common";
import { LoadBalancerAdoptController } from "./adopt.controller";
import { LoadBalancerAdoption } from "./load-balancer-adoption.service";

/** Registered by load-balancers.module.ts. Add this folder's controllers and providers here, not in the module. */
export const ADOPT_CONTROLLERS: Type<unknown>[] = [LoadBalancerAdoptController];
export const ADOPT_PROVIDERS: Provider[] = [LoadBalancerAdoption];
