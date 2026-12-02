import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, BadRequestException } from "@nestjs/common";
import { PERMISSIONS, lbCertificateInputSchema } from "@lampstand/shared";
import { RequirePermissions } from "../../auth/permissions.decorator";
import { OperationalOnly } from "../../auth/operational-only.decorator";
import { Audited } from "../../audit/audit.decorator";
import { LoadBalancerCertificates } from "./certificates.service";

const READ = PERMISSIONS.LOADBALANCERS_READ_ANY;
const ADMIN = PERMISSIONS.LOADBALANCERS_ADMIN;

/**
 * Certificates (docs/load-balancers.md, section 6; routes in packages/shared/src/schemas/load-balancer-routing.ts, phase 3).
 * Reads need loadbalancers:read:any. Issuing, renewing and deleting need loadbalancers:admin and the operational level, since
 * they change the nodes and ask the authority. No route returns a key or a certificate text.
 */
@Controller("load-balancers")
export class LoadBalancerCertificatesController {
  constructor(private readonly certificates: LoadBalancerCertificates) {}

  @Get("clusters/:id/certificates")
  @RequirePermissions(READ)
  list(@Param("id", ParseUUIDPipe) id: string) {
    return this.certificates.list(id);
  }

  /** Starts the issue in the background; the answer shows the row as "issuing" (or "pending" if the cluster was busy). */
  @Post("clusters/:id/certificates")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.certificate.create", resourceType: "loadbalancer_certificate" })
  create(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = lbCertificateInputSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.certificates.create(id, parsed.data);
  }

  @Post("certificates/:certId/renew")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.certificate.renew", resourceType: "loadbalancer_certificate" })
  renew(@Param("certId", ParseUUIDPipe) certId: string) {
    return this.certificates.renew(certId);
  }

  /** Checks what every node serves for the certificate and copies it again where it is missing. Does not ask the authority. */
  @Post("certificates/:certId/recheck")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.certificate.recheck", resourceType: "loadbalancer_certificate" })
  recheck(@Param("certId", ParseUUIDPipe) certId: string) {
    return this.certificates.recheck(certId);
  }

  @Delete("certificates/:certId")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "loadbalancers.certificate.delete", resourceType: "loadbalancer_certificate" })
  delete(@Param("certId", ParseUUIDPipe) certId: string) {
    return this.certificates.delete(certId);
  }
}
