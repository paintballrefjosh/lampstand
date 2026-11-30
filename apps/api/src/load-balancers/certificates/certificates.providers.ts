import type { Provider, Type } from "@nestjs/common";
import { CertificateDeployer } from "./certificate-deployer";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import { LoadBalancerCertificates } from "./certificates.service";
import { LoadBalancerCertificatesController } from "./certificates.controller";
import { ACME_ISSUER_OPTIONS } from "../acme/acme.service";

/** Registered by load-balancers.module.ts. Add this folder's controllers and providers here, not in the module. */
export const CERTIFICATES_CONTROLLERS: Type<unknown>[] = [LoadBalancerCertificatesController];
/** No extras in production: the issuer uses the zone's own name servers. The harness overrides the token in its own module. */
export const CERTIFICATES_PROVIDERS: Provider[] = [
  { provide: ACME_ISSUER_OPTIONS, useValue: null },
  // A factory: the second constructor argument is a test seam with a default, which dependency injection cannot supply.
  { provide: CertificateDeployer, useFactory: (factory: DataplaneFactory) => new CertificateDeployer(factory), inject: [DataplaneFactory] },
  LoadBalancerCertificates,
];
