import { Module } from "@nestjs/common";
import { PrintersController } from "./printers.controller";
import { PrintersService } from "./printers.service";
import { PrintersNavAlerts } from "./printers.nav-alerts";

@Module({
  providers: [PrintersService, PrintersNavAlerts],
  controllers: [PrintersController],
  exports: [PrintersService],
})
export class PrintersModule {}
