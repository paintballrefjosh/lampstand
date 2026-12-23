import { Module } from "@nestjs/common";
import { UnifiModule } from "../unifi/unifi.module";
import { SignageController } from "./signage.controller";
import { SignageDevicesController, SignageSummaryController } from "./devices.controller";
import { SignageService } from "./signage.service";
import { SignageCompiler } from "./compiler.service";
import { SignageMediaService } from "./media.service";
import { SignageFolderService } from "./folders.service";
import { SignageAccess } from "./access.service";
import { SignageAccessController } from "./access.controller";
import { SignageDevices } from "./devices.service";
import { SignageDiscovery } from "./discovery.service";
import { SignageSetup } from "./setup.service";
import { SignageSync } from "./sync.service";
import { SignagePoller } from "./poller.service";
import { SignageReleases } from "./releases.service";
import { SignageLive } from "./live.service";
import { SignageLiveController } from "./live.controller";
import { SignageFloorController } from "./floorplan.controller";
import { SignageFloorService } from "./floorplan.service";
import { SignageNavAlerts } from "./signage.nav-alerts";
import { PropresenterModule } from "../propresenter/propresenter.module";

/** Signage (docs/signage.md). DB, settings, notifications, rooms and cluster jobs come from global modules. */
@Module({
  imports: [UnifiModule, PropresenterModule],
  controllers: [SignageController, SignageDevicesController, SignageSummaryController, SignageLiveController, SignageFloorController, SignageAccessController],
  providers: [SignageService, SignageCompiler, SignageMediaService, SignageFolderService, SignageAccess, SignageDevices, SignageDiscovery, SignageSetup, SignageSync, SignagePoller, SignageReleases, SignageLive, SignageNavAlerts, SignageFloorService],
  exports: [SignageService, SignageCompiler, SignageMediaService, SignageDevices, SignageDiscovery],
})
export class SignageModule {}
