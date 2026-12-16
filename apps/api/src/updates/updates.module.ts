import { Module } from "@nestjs/common";
import { UpgradeController } from "./upgrade.controller";
import { UpgradeService } from "./upgrade.service";
import { UpgradeNavAlerts } from "./upgrade.nav-alerts";
import { UpdatesController } from "./updates.controller";
import { UpdatesService } from "./updates.service";

/** New version detection. Everything it needs comes from global modules. */
@Module({ providers: [UpdatesService, UpgradeService, UpgradeNavAlerts], controllers: [UpdatesController, UpgradeController] })
export class UpdatesModule {}
