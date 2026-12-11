import { Module, Global } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { AuthController } from "./auth.controller";
import { TotpController } from "./totp.controller";
import { MeController } from "./me.controller";
import { SessionsService } from "./sessions.service";
import { PresenceService } from "./presence.service";
import { PresenceController } from "./presence.controller";
import { IdentitiesService } from "./identities.service";
import { ClientIpPolicyService } from "./client-ip";

@Global()
@Module({
  providers: [AuthService, SessionsService, PresenceService, IdentitiesService, ClientIpPolicyService],
  controllers: [AuthController, TotpController, MeController, PresenceController],
  exports: [AuthService, SessionsService, ClientIpPolicyService],
})
export class AuthModule {}
