import { Resolver, resolveNs, resolve4, resolve6 } from "node:dns/promises";
import type { AuthoritativeTxtResolver } from "./types";

/**
 * The default: asks the zone's own name servers (the NS records of the zone, looked up through the system resolver), so
 * a value is only accepted once the authority itself serves it. The harness and tests pass another resolver.
 */
export class ZoneNameServerResolver implements AuthoritativeTxtResolver {
  async txtValues(zone: string, host: string): Promise<string[]> {
    const servers = await this.nameServerAddresses(zone);
    if (servers.length === 0) throw new Error(`no name servers found for ${zone}`);
    const resolver = new Resolver();
    resolver.setServers(servers);
    let records: string[][];
    try {
      records = await resolver.resolveTxt(host);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENODATA" || (err as NodeJS.ErrnoException).code === "ENOTFOUND") return [];
      throw err;
    }
    return records.map((parts) => parts.join(""));
  }

  private async nameServerAddresses(zone: string): Promise<string[]> {
    const hosts = await resolveNs(zone).catch(() => [] as string[]);
    const out: string[] = [];
    for (const host of hosts) {
      const v4 = await resolve4(host).catch(() => [] as string[]);
      const v6 = await resolve6(host).catch(() => [] as string[]);
      out.push(...v4, ...v6);
    }
    return out;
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
  options: { timeoutMs: number; intervalMs: number; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<boolean> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  const deadline = now() + options.timeoutMs;
  for (;;) {
    let seen: string[] = [];
    try {
      seen = await resolver.txtValues(zone, host);
    } catch {
      seen = [];
    }
    if (expected.every((value) => seen.includes(value))) return true;
    if (now() >= deadline) return false;
    await sleep(options.intervalMs);
  }
}
