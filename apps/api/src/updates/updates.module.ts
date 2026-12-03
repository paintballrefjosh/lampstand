import { Module } from "@nestjs/common";
import { UpdatesController } from "./updates.controller";
import { UpdatesService } from "./updates.service";

/** New version detection. Everything it needs comes from global modules. */
@Module({ providers: [UpdatesService], controllers: [UpdatesController] })
export class UpdatesModule {}
