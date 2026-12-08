import { Inject, Injectable, Optional, BadRequestException } from "@nestjs/common";
import { LOADBALANCER_KEYS, parseDnsResolverList, type LbCertMethod } from "@lampstand/shared";
import { SettingsService } from "../../settings/settings.service";
import { LoadBalancerSettings } from "../core/load-balancer-settings.service";
import { CloudflareClientFactory, type CloudflareApi } from "../dns-providers/cloudflare";
import { ZoneNameServerResolver } from "./dns-check";
import { AcmeIssuer, type AcmeIssuerOptions } from "./issuer";
import type { AcmeAccountKeyStore, HttpChallengePublisher, IssuedCertificate } from "./types";

/** Let's Encrypt's own addresses. The custom one is the settings' `acme_custom_url`. */
export const LETS_ENCRYPT_PRODUCTION = "https://acme-v02.api.letsencrypt.org/directory";
export const LETS_ENCRYPT_STAGING = "https://acme-staging-v02.api.letsencrypt.org/directory";

/**
 * The ACME account key lives in the settings table, encrypted like every secret setting (`loadbalancers.acme_account_key`).
 * No route returns it.
 */
@Injectable()
export class SettingsAcmeAccountKeys implements AcmeAccountKeyStore {
  constructor(private readonly settings: SettingsService) {}

  async load(): Promise<string | null> {
    const value = await this.settings.get(LOADBALANCER_KEYS.acmeAccountKey);
    return typeof value === "string" && value.trim() !== "" ? value : null;
  }

  async save(privateKeyPem: string): Promise<void> {
    await this.settings.set(LOADBALANCER_KEYS.acmeAccountKey, privateKeyPem, null);
  }
}

/** The directory the site chose: production, staging or the custom address. */
export function directoryFor(choice: "production" | "staging" | "custom", customUrl: string): string {
  if (choice === "staging") return LETS_ENCRYPT_STAGING;
  if (choice === "custom") {
    const url = customUrl.trim();
    if (url === "") throw new BadRequestException("Enter the custom directory address first.");
    return url;
  }
  return LETS_ENCRYPT_PRODUCTION;
}

/**
 * Options the issuer takes from the deployment rather than from the site: the TXT resolver and the wait for it, the sleep,
 * the host check. Production provides none (the issuer then asks the zone's own name servers); the harness points the real
 * issuer at its own DNS.
 */
export const ACME_ISSUER_OPTIONS = Symbol("ACME_ISSUER_OPTIONS");
export type AcmeIssuerExtras = Partial<Pick<AcmeIssuerOptions, "txtResolver" | "dnsWait" | "sleep" | "checkHost">>;

/**
 * Issues certificates with the site's ACME account (the certificate jobs and routes call it). The HTTP-01 publisher is
 * passed per request: it belongs to one cluster's nodes (certificates/challenge-publisher.ts).
 */
@Injectable()
export class AcmeService {
  constructor(
    private readonly settings: LoadBalancerSettings,
    private readonly accountKeys: SettingsAcmeAccountKeys,
    private readonly cloudflare: CloudflareClientFactory,
    @Optional() @Inject(ACME_ISSUER_OPTIONS) private readonly extras: AcmeIssuerExtras | null = null,
  ) {}

  async issue(names: string[], method: LbCertMethod, http: HttpChallengePublisher): Promise<IssuedCertificate> {
    const site = await this.settings.read();
    const directory = directoryFor(site.acmeDirectory, site.acmeCustomUrl);
    const issuer = new AcmeIssuer({
      directoryUrl: directory,
      email: site.acmeEmail,
      accountKeys: this.accountKeys,
      http,
      cloudflare: (): Promise<CloudflareApi> => this.cloudflare.client(),
      txtResolver: new ZoneNameServerResolver(undefined, parseDnsResolverList(site.dnsResolvers).servers),
      ...(this.extras ?? {}),
    });
    return issuer.issue({ names, method });
  }
}
