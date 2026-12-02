import { Module } from "@nestjs/common";
import { DnsModule } from "../dns/dns.module";
import { DnsService } from "../dns/dns.service";
import { LoadBalancersController } from "./core/load-balancers.controller";
import { LoadBalancerNodes } from "./core/load-balancer-nodes.service";
import { LoadBalancerSettings } from "./core/load-balancer-settings.service";
import { CloudflareClientFactory } from "./dns-providers/cloudflare";
import { AcmeService, SettingsAcmeAccountKeys } from "./acme/acme.service";
import { LoadBalancersNavAlerts } from "./load-balancers.nav-alerts";
import { DNS_RECORD_TECHNITIUM, LoadBalancerDnsRecords } from "./extras/dns-records.service";
import { DrizzleDnsRecordStore } from "./extras/dns-records.store";
import { LoadBalancerDnsController } from "./extras/dns-records.controller";
import { DataplaneFactory } from "./dataplane/dataplane.factory";
import { LoadBalancerChecks } from "./status/load-balancer-checks.service";
import { LoadBalancerReads } from "./status/load-balancer-reads.service";
import { LoadBalancerStatusController } from "./status/load-balancer-status.controller";
import { ROUTING_CONTROLLERS, ROUTING_PROVIDERS } from "./routing/routing.providers";
import { CERTIFICATES_CONTROLLERS, CERTIFICATES_PROVIDERS } from "./certificates/certificates.providers";
import { OPS_CONTROLLERS, OPS_PROVIDERS } from "./ops/ops.providers";
import { ADOPT_CONTROLLERS, ADOPT_PROVIDERS } from "./adopt/adopt.providers";

/**
 * Load balancers (HAProxy), docs/load-balancers.md. DB and settings come from global modules. The HTTP-01 publisher is made
 * per cluster by certificates/challenge-publisher.ts, so it is not provided here.
 */
@Module({
  imports: [DnsModule],
  controllers: [
    LoadBalancersController,
    LoadBalancerDnsController,
    LoadBalancerStatusController,
    ...ROUTING_CONTROLLERS,
    ...CERTIFICATES_CONTROLLERS,
    ...OPS_CONTROLLERS,
    ...ADOPT_CONTROLLERS,
  ],
  providers: [
    LoadBalancerNodes,
    LoadBalancersNavAlerts,
    LoadBalancerSettings,
    DataplaneFactory,
    LoadBalancerChecks,
    LoadBalancerReads,
    CloudflareClientFactory,
    SettingsAcmeAccountKeys,
    AcmeService,
    DrizzleDnsRecordStore,
    LoadBalancerDnsRecords,
    { provide: DNS_RECORD_TECHNITIUM, useExisting: DnsService },
    ...ROUTING_PROVIDERS,
    ...CERTIFICATES_PROVIDERS,
    ...OPS_PROVIDERS,
    ...ADOPT_PROVIDERS,
  ],
  exports: [LoadBalancerNodes, LoadBalancerDnsRecords, AcmeService],
})
export class LoadBalancersModule {}
