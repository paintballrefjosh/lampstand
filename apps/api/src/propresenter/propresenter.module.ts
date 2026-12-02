import { Module } from "@nestjs/common";
import { PropresenterController } from "./propresenter.controller";
import { PropresenterService } from "./propresenter.service";
import { PropresenterNavAlerts } from "./propresenter.nav-alerts";

@Module({
  controllers: [PropresenterController],
  providers: [PropresenterService, PropresenterNavAlerts],
  exports: [PropresenterService],
})
export class PropresenterModule {}
