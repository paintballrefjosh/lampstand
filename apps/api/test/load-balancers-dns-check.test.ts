import { describe, expect, it } from "vitest";
import { ZoneNameServerResolver, waitForTxtValues, type DnsLookups } from "../src/load-balancers/acme/dns-check";

const PUBLIC = ["9.9.9.9"];

/** `internal` is what the system resolver says (a split-horizon DNS server); `external` what the public resolvers say. */
function lookups(opts: { internalNs?: string[]; externalNs?: string[]; txtBy: Record<string, string[][] | Error> }): DnsLookups {
  return {
    async ns(_name, servers) {
      const r = servers ? opts.externalNs : opts.internalNs;
      if (!r) throw Object.assign(new Error("none"), { code: "ENOTFOUND" });
      return r;
    },
    async address(name) {
      return [name === "ns.cloudflare.test" ? "203.0.113.5" : "10.0.0.53"];
    },
    async txt(_host, servers) {
      const r = opts.txtBy[servers[0]!];
      if (r instanceof Error) throw r;
      if (!r) throw Object.assign(new Error("none"), { code: "ENODATA" });
      return r;
    },
  };
}

describe("ZoneNameServerResolver", () => {
  it("asks the public name servers even when the system resolver says the zone is internal", async () => {
    const l = lookups({ internalNs: ["ns.internal.test"], externalNs: ["ns.cloudflare.test"], txtBy: { "203.0.113.5": [["abc", "def"]], "10.0.0.53": [] } });
    const r = new ZoneNameServerResolver(l, PUBLIC);
    expect(await r.txtValues("nplife.dev", "_acme-challenge.auction.nplife.dev")).toEqual(["abcdef"]);
  });

  it("falls back to the system resolver when no public resolver answers", async () => {
    const l = lookups({ internalNs: ["ns.cloudflare.test"], txtBy: { "203.0.113.5": [["x"]] } });
    expect(await new ZoneNameServerResolver(l, PUBLIC).txtValues("z.dev", "h.z.dev")).toEqual(["x"]);
  });

  it("says why when the name servers cannot be asked, and treats a missing record as empty", async () => {
    const down = lookups({ externalNs: ["ns.cloudflare.test"], txtBy: { "203.0.113.5": Object.assign(new Error("t"), { code: "ETIMEOUT" }) } });
    await expect(new ZoneNameServerResolver(down, PUBLIC).txtValues("z.dev", "h.z.dev")).rejects.toThrow(/203\.0\.113\.5.*ETIMEOUT/);
    const missing = lookups({ externalNs: ["ns.cloudflare.test"], txtBy: {} });
    expect(await new ZoneNameServerResolver(missing, PUBLIC).txtValues("z.dev", "h.z.dev")).toEqual([]);
    const none = lookups({ txtBy: {} });
    await expect(new ZoneNameServerResolver(none, PUBLIC).txtValues("z.dev", "h.z.dev")).rejects.toThrow(/no name servers found/);
  });

  it("hands the last error to the caller while waiting", async () => {
    const l = lookups({ externalNs: ["ns.cloudflare.test"], txtBy: { "203.0.113.5": new Error("blocked") } });
    let seen = "";
    let t = 0;
    const ok = await waitForTxtValues(new ZoneNameServerResolver(l, PUBLIC), "z.dev", "h.z.dev", ["v"], {
      timeoutMs: 10,
      intervalMs: 5,
      now: () => (t += 5),
      sleep: async () => undefined,
      onError: (e) => (seen = (e as Error).message),
    });
    expect(ok).toBe(false);
    expect(seen).toMatch(/blocked/);
  });
});

describe("the DNS servers setting", async () => {
  const { parseDnsResolverList, validateSettingValue, LOADBALANCER_KEYS } = await import("@lampstand/shared");
  it("reads addresses and names what is not one", () => {
    expect(parseDnsResolverList("1.1.1.1, 8.8.8.8 2606:4700:4700::1111,1.1.1.1")).toEqual({ servers: ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"], bad: [] });
    expect(parseDnsResolverList("dns.google, 999.1.1.1, 1.1.1")).toEqual({ servers: [], bad: ["dns.google", "999.1.1.1", "1.1.1"] });
    expect(parseDnsResolverList("")).toEqual({ servers: [], bad: [] });
  });
  it("validates it, and an empty list means the system resolver only", async () => {
    const key = LOADBALANCER_KEYS.dnsResolvers;
    expect(validateSettingValue(key, "")).toBeNull();
    expect(validateSettingValue(key, "1.1.1.1, 9.9.9.9")).toBeNull();
    expect(validateSettingValue(key, "dns.google")).toMatch(/Not an IP address/);
    expect(validateSettingValue(key, "1.1.1.1 1.0.0.1 8.8.8.8 8.8.4.4 9.9.9.9 149.112.112.112 208.67.222.222")).toMatch(/at most 6/);
    const seen: (string[] | null)[] = [];
    const l: DnsLookups = {
      async ns(_n, s) { seen.push(s); return ["ns.cloudflare.test"]; },
      async address() { return ["203.0.113.5"]; },
      async txt() { return [["v"]]; },
    };
    expect(await new ZoneNameServerResolver(l, []).txtValues("z.dev", "h.z.dev")).toEqual(["v"]);
    expect(seen).toEqual([null]);
  });
});
