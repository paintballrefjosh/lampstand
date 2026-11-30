import { describe, expect, it, beforeAll } from "vitest";
import { Resolver } from "node:dns/promises";
import { X509Certificate } from "node:crypto";
import { CloudflareClient, type CloudflareZone } from "../src/load-balancers/dns-providers/cloudflare";
import { AcmeIssuer } from "../src/load-balancers/acme/issuer";
import type { AcmeAccountKeyStore, AuthoritativeTxtResolver, HttpChallengePublisher } from "../src/load-balancers/acme/types";

/**
 * The ACME issuer against a real ACME server (Pebble), the real challenge DNS (challtestsrv), the fake Cloudflare API and
 * a stand-in node that answers HTTP-01. Opt-in: LB_HARNESS=1, run by tests/loadbalancers/acme-run.sh inside the lbacme
 * compose project, which sets every address used here. Nothing outside that project is contacted.
 *
 * The issuer is the real one with the real guard (no checkHost override), so "pebble" and the 10.211.78.x addresses pass
 * through the same rules as a production directory. The TXT resolver asks challtestsrv directly: the test zone has no
 * delegation, so the zone's name servers cannot be found through the system resolver.
 */
const enabled = process.env.LB_HARNESS === "1";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; run tests/loadbalancers/acme-run.sh`);
  return v;
}

class MemoryAccountKeys implements AcmeAccountKeyStore {
  key: string | null = null;
  async load(): Promise<string | null> {
    return this.key;
  }
  async save(pem: string): Promise<void> {
    this.key = pem;
  }
}

/**
 * A tiny publisher for the one stand-in node: the token goes to its management API, and verify asks the node's own address
 * with the name as Host, the way the production check does.
 */
class TestPublisher implements HttpChallengePublisher {
  constructor(
    private readonly mgmt: string,
    private readonly nodeIp: string,
  ) {}
  async publish(token: string, keyAuthorization: string): Promise<void> {
    const res = await fetch(`${this.mgmt}/tokens/${token}`, { method: "PUT", body: keyAuthorization });
    if (res.status !== 204) throw new Error(`publish ${res.status}`);
  }
  async verify(name: string, token: string, keyAuthorization: string): Promise<void> {
    const res = await fetch(`http://${this.nodeIp}/.well-known/acme-challenge/${token}`, { headers: { host: name } });
    const body = await res.text();
    if (body !== keyAuthorization) throw new Error(`${this.nodeIp} does not answer ${name} with the key authorization (${res.status})`);
  }
  async remove(token: string): Promise<void> {
    await fetch(`${this.mgmt}/tokens/${token}`, { method: "DELETE" });
  }
}

function dnsTxt(server: string): AuthoritativeTxtResolver {
  const resolver = new Resolver();
  resolver.setServers([server]);
  return {
    async txtValues(_zone: string, host: string): Promise<string[]> {
      try {
        return (await resolver.resolveTxt(host)).map((parts) => parts.join(""));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENODATA" || code === "ENOTFOUND") return [];
        throw err;
      }
    },
  };
}

describe.skipIf(!enabled)("ACME issuer against Pebble (LB_HARNESS=1)", () => {
  // Read only when enabled: a plain test run must not need the harness environment.
  let directory = "";
  let cf: CloudflareClient;
  let challMgmt = "";
  let challIp = "";
  let dnsServer = "";
  let zone: CloudflareZone;

  beforeAll(async () => {
    directory = need("LB_PEBBLE_DIRECTORY");
    cf = new CloudflareClient(need("LB_CF_TOKEN"), need("LB_CF_URL"));
    challMgmt = need("LB_CHALL_MGMT");
    challIp = need("LB_CHALL_IP");
    dnsServer = need("LB_DNS_SERVER");
    // Pebble starts after the compose services; wait for its directory (with the test CA from NODE_EXTRA_CA_CERTS).
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        const res = await fetch(directory);
        if (res.ok) break;
      } catch {
        // not yet
      }
      if (Date.now() > deadline) throw new Error(`Pebble did not answer at ${directory}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    zone = await cf.zoneFor("lbacme.test");
  }, 120_000);

  function issuer(http: HttpChallengePublisher): AcmeIssuer {
    return new AcmeIssuer({
      directoryUrl: directory,
      email: "",
      accountKeys: new MemoryAccountKeys(),
      http,
      cloudflare: async () => cf,
      txtResolver: dnsTxt(dnsServer),
      dnsWait: { timeoutMs: 30_000, intervalMs: 500 },
    });
  }

  it("issues for an apex and a wildcard by DNS-01, and leaves no TXT record behind", async () => {
    const out = await issuer(new TestPublisher(challMgmt, challIp)).issue({ names: ["lbacme.test", "*.lbacme.test"], method: "dns-01" });
    const cert = new X509Certificate(out.fullchainPem.slice(0, out.fullchainPem.indexOf("-----END CERTIFICATE-----") + 25));
    expect(cert.subjectAltName).toContain("DNS:*.lbacme.test");
    expect(cert.subjectAltName).toContain("DNS:lbacme.test");
    expect(out.privateKeyPem).toMatch(/PRIVATE KEY/);
    expect(out.warnings).toEqual([]);
    expect(await cf.listRecords(zone.id, { name: "_acme-challenge.lbacme.test", type: "TXT" })).toEqual([]);
    console.log(`DNS-01 issued: notBefore ${out.notBefore.toISOString()} notAfter ${out.notAfter.toISOString()} chain ${out.fullchainPem.split("BEGIN CERTIFICATE").length - 1} certificates`);
  }, 180_000);

  it("issues for one name by HTTP-01 through the stand-in node, and removes the token", async () => {
    const name = "web.lbacme.test";
    const a = await cf.createRecord(zone.id, { type: "A", name, content: challIp, ttl: 60, comment: "acme harness" });
    try {
      const out = await issuer(new TestPublisher(challMgmt, challIp)).issue({ names: [name], method: "http-01" });
      const cert = new X509Certificate(out.fullchainPem.slice(0, out.fullchainPem.indexOf("-----END CERTIFICATE-----") + 25));
      expect(cert.subjectAltName).toContain(`DNS:${name}`);
      const tokens = (await (await fetch(`${challMgmt}/tokens`)).json()) as string[];
      expect(tokens).toEqual([]);
      console.log(`HTTP-01 issued for ${name}: notAfter ${out.notAfter.toISOString()}`);
    } finally {
      await cf.deleteRecord(zone.id, a.id);
    }
  }, 180_000);
});
