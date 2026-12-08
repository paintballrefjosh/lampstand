import { BadRequestException, Injectable } from "@nestjs/common";
import { findKnownSetting, LOADBALANCER_KEYS, validateSettingValue, type LbSettings, type LbSettingsInput } from "@lampstand/shared";
import { SettingsService } from "../../settings/settings.service";

/**
 * The load balancer's site values: the ACME account and the Cloudflare token (docs/load-balancers.md section 6). They live
 * in the settings table like every other module setting, so the token is encrypted by the settings service, not here.
 */
@Injectable()
export class LoadBalancerSettings {
  constructor(private readonly settings: SettingsService) {}

  private async text(key: string): Promise<string> {
    const value = await this.settings.get(key);
    if (typeof value === "string") return value;
    const fallback = findKnownSetting(key)?.defaultValue;
    return typeof fallback === "string" ? fallback : "";
  }

  /** The token is never returned: "[saved]" says one is stored. */
  async read(): Promise<LbSettings> {
    const token = await this.text(LOADBALANCER_KEYS.cloudflareToken);
    return {
      acmeEmail: await this.text(LOADBALANCER_KEYS.acmeEmail),
      acmeDirectory: (await this.text(LOADBALANCER_KEYS.acmeDirectory)) as LbSettings["acmeDirectory"],
      acmeCustomUrl: await this.text(LOADBALANCER_KEYS.acmeCustomUrl),
      dnsResolvers: await this.text(LOADBALANCER_KEYS.dnsResolvers),
      cloudflareToken: token === "" ? "" : "[saved]",
    };
  }

  /** "[saved]" keeps the stored token; "" removes it. Every value is checked before any is written. */
  async write(input: LbSettingsInput, userId: string | null): Promise<LbSettings> {
    const customUrl = input.acmeCustomUrl.trim();
    if (input.acmeDirectory === "custom" && customUrl === "") {
      throw new BadRequestException("Enter the custom directory address, or choose production or staging.");
    }
    const writes: [string, string][] = [
      [LOADBALANCER_KEYS.acmeEmail, input.acmeEmail],
      [LOADBALANCER_KEYS.acmeDirectory, input.acmeDirectory],
      [LOADBALANCER_KEYS.acmeCustomUrl, customUrl],
      [LOADBALANCER_KEYS.dnsResolvers, input.dnsResolvers.trim()],
    ];
    if (input.cloudflareToken !== "[saved]") writes.push([LOADBALANCER_KEYS.cloudflareToken, input.cloudflareToken]);
    for (const [key, value] of writes) {
      const problem = validateSettingValue(key, value);
      if (problem) throw new BadRequestException(problem);
    }
    for (const [key, value] of writes) await this.settings.set(key, value, userId);
    return this.read();
  }
}
