import { Resolver, resolveNs, resolve4, resolve6 } from "node:dns/promises";
import type { AuthoritativeTxtResolver } from "./types";

/** Public resolvers that are asked for the zone's NS records and its name servers' addresses, before the system resolver. */
export const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8", "9.9.9.9"];

/** The DNS questions the check asks; a test replaces them. `servers` null means the system resolver. */
export interface DnsLookups {
  ns(name: string, servers: string[] | null): Promise<string[]>;
  address(name: string, servers: string[] | null): Promise<string[]>;
  txt(host: string, servers: string[]): Promise<string[][]>;
}

const realLookups: DnsLookups = {
  async ns(name, servers) {
    if (!servers) return resolveNs(name);
    const r = new Resolver({ timeout: 3000, tries: 1 });
    r.setServers(servers);
    return r.resolveNs(name);
  },
  async address(name, servers) {
    const out: string[] = [];
    if (!servers) {
      out.push(...(await resolve4(name).catch(() => [] as string[])), ...(await resolve6(name).catch(() => [] as string[])));
      return out;
    }
    const r = new Resolver({ timeout: 3000, tries: 1 });
    r.setServers(servers);
    out.push(...(await r.resolve4(name).catch(() => [] as string[])), ...(await r.resolve6(name).catch(() => [] as string[])));
    return out;
  },
  async txt(host, servers) {
    const r = new Resolver({ timeout: 5000, tries: 2 });
    r.setServers(servers);
    return r.resolveTxt(host);
  },
};

/**
 * The default: asks the zone's own name servers, so a value is only accepted once the authority itself serves it.
 *
 * The zone's NS records and the name servers' addresses come from PUBLIC resolvers first (the system resolver only if none of
 * them answers): on a network whose own DNS server is authoritative for the name (split-horizon), the system resolver returns
 * the internal servers, which never see the record that was just created at the public provider. Asking them was why a
 * certificate for such a name failed with "did not appear" unless a conditional forwarder was added per name.
 */
export class ZoneNameServerResolver implements AuthoritativeTxtResolver {
  constructor(private readonly lookups: DnsLookups = realLookups, private readonly publicServers: string[] = PUBLIC_RESOLVERS) {}

  async txtValues(zone: string, host: string): Promise<string[]> {
    const servers = await this.nameServerAddresses(zone);
    if (servers.length === 0) throw new Error(`no name servers found for ${zone}`);
    let records: string[][];
    try {
      records = await this.lookups.txt(host, servers);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENODATA" || code === "ENOTFOUND") return [];
      throw new Error(`asking ${servers.join(", ")} for ${host} failed: ${code ?? (err as Error).message}`);
    }
    return records.map((parts) => parts.join(""));
  }

  private async nameServerAddresses(zone: string): Promise<string[]> {
    const attempts: (string[] | null)[] = this.publicServers.length > 0 ? [this.publicServers, null] : [null];
    for (const via of attempts) {
      const hosts = await this.lookups.ns(zone, via).catch(() => [] as string[]);
      const out: string[] = [];
      for (const host of hosts) out.push(...(await this.lookups.address(host, via).catch(() => [] as string[])));
      if (out.length > 0) return out;
    }
    return [];
  }
}

/**
 * Polls until every expected value is visible, or the time runs out. `sleep` and `now` are injectable so a test does not
 * wait in real time.
 */
export async function waitForTxtValues(
  resolver: AuthoritativeTxtResolver,
  zone: string,
  host: string,
  expected: string[],
  options: { timeoutMs: number; intervalMs: number; onError?: (err: unknown) => void; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<boolean> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const deadline = now() + options.timeoutMs;
  for (;;) {
    let seen: string[] = [];
    try {
      seen = await resolver.txtValues(zone, host);
    } catch (err) {
      seen = [];
      options.onError?.(err);
    }
    if (expected.every((value) => seen.includes(value))) return true;
    if (now() >= deadline) return false;
    await sleep(options.intervalMs);
  }
}
