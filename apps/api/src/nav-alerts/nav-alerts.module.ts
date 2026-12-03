import { Global, Module } from "@nestjs/common";
import { NavAlertRegistry } from "./nav-alert-registry";
import { NavAlertsController } from "./nav-alerts.controller";
import { NavAlertsService } from "./nav-alerts.service";

/** Menu alerts: the registry modules add their sources to, and the one route the menu reads. See nav-alerts.types.ts. */
@Global()
@Module({
  controllers: [NavAlertsController],
  providers: [NavAlertRegistry, NavAlertsService],
  exports: [NavAlertRegistry],
})
export class NavAlertsModule {}
