import { describe, expect, it } from "vitest";
import { PROXY_TEST_FORGED_ADDRESS as FORGED, judgeProxyTest } from "@lampstand/shared";
import { forwardedEntries, readProxyTest } from "../src/auth/client-ip";

/** The "Test proxy settings" button, run against the headers each kind of proxy produces (Caddy appends what connected to it). */
const CLIENT = "203.0.113.9";
const LB = "10.0.0.7";
type Proxy = (sent: string[]) => string[];
const adds: Proxy = (sent) => [...sent, CLIENT, LB];
const replaces: Proxy = () => [CLIENT, LB];
const addsIfNone: Proxy = (sent) => (sent.length ? [...sent, LB] : [CLIENT, LB]);
const silent: Proxy = (sent) => [...sent, LB];
const direct: Proxy = (sent) => [...sent, CLIENT];
const twoProxies: Proxy = (sent) => [...sent, CLIENT, "10.0.1.1", LB];

function run(proxy: Proxy, trustedProxies: string, strict: boolean, env = "") {
  const input = { trustedProxies, strict };
  return judgeProxyTest(readProxyTest(input, proxy([]), env), readProxyTest(input, proxy([FORGED]), env));
}

describe("the proxy settings test", () => {
  it("passes strict mode with the load balancer listed, whether it adds or replaces", () => {
    for (const proxy of [adds, replaces]) {
      const v = run(proxy, LB, true);
      expect(v.result).toBe("ok");
      expect(v.title).toContain(CLIENT);
    }
  });

  it("standard mode passes only behind a proxy that replaces the header", () => {
    expect(run(replaces, LB, false).result).toBe("ok");
    const v = run(adds, LB, false);
    expect(v.result).toBe("fail");
    expect(v.detail).toMatch(/Turn on strict/);
  });

  it("names a load balancer that is missing from the list", () => {
    for (const list of ["10.9.9.9", ""]) {
      const v = run(adds, list, true);
      expect(v.result).toBe("fail");
      expect(v.title).toBe(`${LB} is not in the list`);
    }
  });

  it("catches a proxy that sends no address, or passes a made-up one on", () => {
    expect(run(silent, LB, true).title).toMatch(/did not pass on your address/);
    expect(run(addsIfNone, LB, true).title).toMatch(/lets a made-up address through/);
  });

  it("catches a list that covers the person's own address", () => {
    expect(run(adds, "0.0.0.0/0", true).title).toBe("The list is too wide");
  });

  it("asks about a second proxy that is not listed, and passes once it is", () => {
    const v = run(twoProxies, LB, true);
    expect(v.result).toBe("warn");
    expect(v.title).toContain("10.0.1.1");
    expect(run(twoProxies, `${LB} 10.0.1.1`, true).result).toBe("ok");
  });

  it("does not pass a direct visit as a test of the proxy, but accepts it when nothing is in front", () => {
    expect(run(direct, LB, true).result).toBe("warn");
    expect(run(direct, "", true).result).toBe("ok");
  });

  it("fails settings that trust everyone and a list it cannot read", () => {
    expect(run(adds, "", false).title).toBe("These settings trust everyone");
    expect(run(adds, "lb.local", true).detail).toMatch(/lb\.local/);
  });

  it("does not claim a pass when the made-up address could not be tried", () => {
    expect(judgeProxyTest(readProxyTest({ trustedProxies: LB, strict: true }, replaces([]), ""), null).result).toBe("warn");
  });

  it("uses TRUSTED_PROXIES from .env while the list is blank", () => {
    const r = readProxyTest({ trustedProxies: "", strict: false }, adds([]), "10.0.0.0/24");
    expect(r).toMatchObject({ fromEnv: true, envRestricts: true, mode: "strict", address: CLIENT });
    expect(run(silent, LB, true, "10.0.0.0/24").detail).toMatch(/\.env/);
  });

  it("reads the header the way it arrives", () => {
    expect(forwardedEntries(undefined)).toEqual([]);
    expect(forwardedEntries([`${CLIENT}, `, LB])).toEqual([CLIENT, LB]);
  });
});
