import type { Provider, Type } from "@nestjs/common";
import { LoadBalancerOpsController } from "./ops.controller";
import { LoadBalancerServerState } from "./server-state.service";

/** Registered by load-balancers.module.ts. Add this folder's controllers and providers here, not in the module. */
export const OPS_CONTROLLERS: Type<unknown>[] = [LoadBalancerOpsController];
export const OPS_PROVIDERS: Provider[] = [LoadBalancerServerState];
