import { describe, expect, it } from "vitest";
import * as acme from "acme-client";
import { request as httpRequest } from "node:http";
import { OutboundBlockedError } from "../src/net/outbound";
import { CloudflareError, type CloudflareApi, type CloudflareRecord, type CloudflareRecordInput, type CloudflareZone } from "../src/load-balancers/dns-providers/cloudflare";
import { AcmeIssuer, AcmeIssueError, certificateValidity, describeAcmeError } from "../src/load-balancers/acme/issuer";
import { generateAccountKey, type AcmeAuthorization, type AcmeChallenge, type AcmeOrder, type AcmeProtocol } from "../src/load-balancers/acme/protocol";
import { guardAcmeTransport } from "../src/load-balancers/acme/transport";
import type { AcmeAccountKeyStore, AuthoritativeTxtResolver, HttpChallengePublisher } from "../src/load-balancers/acme/types";

/**
 * The ACME issuer (docs/load-balancers.md, section 6) with fakes for the authority, Cloudflare, the resolver and the node
 * publisher. The real protocol against a real authority is the harness test (LB_HARNESS=1). Rules under test: a wildcard
 * is refused for HTTP-01; the directory must be an https address the guard accepts; the account key is created once and
 * reused; a DNS-01 check puts its TXT values in place (apex and wildcard together), waits for them on the zone's name
 * servers, and removes exactly what it created, also when the issue fails; a failure says why and carries no secret.
 */

// A self-signed certificate (fixture), standing in for the authority's chain.
const FIXTURE_CERT = `-----BEGIN CERTIFICATE-----
MIIBjDCCATGgAwIBAgIUZFhmHZRIajJvMSmWuzw0qauybKEwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQbGJhY21lLXRlc3QtbGVhZjAeFw0yNjExMzAwNDM2MTdaFw0z
NjExMjcwNDM2MTdaMBsxGTAXBgNVBAMMEGxiYWNtZS10ZXN0LWxlYWYwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQ91a9FuFE88cCoS0c6xmuy9MGOdNiIo4ylAhWO
uae+p43rVcFzD+9zWTvi//H8YkGap8o7Ve2C8JIDJ3BHlN/2o1MwUTAdBgNVHQ4E
FgQUa2r8tnBrKrS4FHxKIdGHgJzmfn0wHwYDVR0jBBgwFoAUa2r8tnBrKrS4FHxK
IdGHgJzmfn0wDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAk4Hm
JBW38F95hjcykYKjr8QI3Sj4s8Sggp2+IPrGiGICIQC9IMrR3wLAe49MK9ICCIYu
zKS3Z7EQqn7LjUQjX3rPzw==
-----END CERTIFICATE-----
`;

const ZONE: CloudflareZone = { id: "zone-lbacme", name: "lbacme.test" };
const DIRECTORY = "https://pebble:14000/dir";
const NO_DNS = async (): Promise<void> => undefined;
const NO_SLEEP = async (): Promise<void> => undefined;

interface Stored {
  id: string;
  zoneId: string;
  name: string;
  type: string;
  content: string;
}

/** An in-memory Cloudflare with a switch for the clean-up failure path. */
class FakeCloudflare implements CloudflareApi {
  readonly records: Stored[] = [];
  readonly deleted: string[] = [];
  failDeleteFor: string | null = null;
  private seq = 0;

  async zoneFor(name: string): Promise<CloudflareZone> {
    if (!name.replace(/^\*\./, "").endsWith("lbacme.test")) throw new CloudflareError(`Cloudflare has no zone for ${name}`, "not-found");
    return ZONE;
  }
  async listRecords(zoneId: string, filter: { name?: string; type?: string } = {}): Promise<CloudflareRecord[]> {
    return this.records
      .filter((r) => r.zoneId === zoneId && (!filter.name || r.name === filter.name) && (!filter.type || r.type === filter.type))
      .map((r) => ({ id: r.id, name: r.name, type: r.type, content: r.content, ttl: 60, comment: null }));
  }
  async createRecord(zoneId: string, input: CloudflareRecordInput): Promise<CloudflareRecord> {
    const rec: Stored = { id: `cf-${++this.seq}`, zoneId, name: input.name, type: input.type, content: input.content };
    this.records.push(rec);
    return { id: rec.id, name: rec.name, type: rec.type, content: rec.content, ttl: 60, comment: null };
  }
  async deleteRecord(_zoneId: string, recordId: string): Promise<void> {
    if (this.failDeleteFor === recordId) throw new CloudflareError("Cloudflare did not delete it", "api");
    const i = this.records.findIndex((r) => r.id === recordId);
    if (i < 0) throw new CloudflareError("Record does not exist.", "not-found");
    this.records.splice(i, 1);
    this.deleted.push(recordId);
  }
  txtAt(host: string): string[] {
    return this.records.filter((r) => r.type === "TXT" && r.name === host).map((r) => r.content);
  }
}

/** The resolver sees what Cloudflare holds, unless `hidden` says the name servers have not caught up. */
class FakeResolver implements AuthoritativeTxtResolver {
  hidden = false;
  constructor(private readonly cf: FakeCloudflare) {}
  async txtValues(_zone: string, host: string): Promise<string[]> {
    return this.hidden ? [] : this.cf.txtAt(host);
  }
}

class FakeStore implements AcmeAccountKeyStore {
  saves = 0;
  constructor(public key: string | null = null) {}
  async load(): Promise<string | null> {
    return this.key;
  }
  async save(pem: string): Promise<void> {
    this.saves++;
    this.key = pem;
  }
}

class FakePublisher implements HttpChallengePublisher {
  published: string[] = [];
  removed: string[] = [];
  verifyFails = false;
  async publish(token: string): Promise<void> {
    this.published.push(token);
  }
  async verify(name: string, token: string): Promise<void> {
    if (this.verifyFails) throw new AcmeIssueError(`node-b does not answer for ${name} (${token})`);
  }
  async remove(token: string): Promise<void> {
    this.removed.push(token);
  }
}

/** The authority: two challenges per name, a validation failure on demand, and the TXT values seen when it is asked. */
class FakeAuthority implements AcmeProtocol {
  txtWhenAsked: string[][] = [];
  failComplete: string | null = null;
  readonly asked: string[] = [];
  constructor(private readonly cf: FakeCloudflare | null) {}
  async createAccount(): Promise<void> {
    // Registered.
  }
  async createCsr(names: string[]): Promise<{ privateKeyPem: string; csr: Buffer }> {
    return { privateKeyPem: `KEY-FOR-${names[0]}`, csr: Buffer.from("csr") };
  }
  async createOrder(names: string[]): Promise<AcmeOrder> {
    return { url: `order-${names.join("+")}` } as unknown as AcmeOrder;
  }
  async authorizations(order: AcmeOrder): Promise<AcmeAuthorization[]> {
    const names = String((order as unknown as { url: string }).url).replace(/^order-/, "").split("+");
    return names.map((value, i) => ({
      identifier: { type: "dns", value },
      challenges: [
        { type: "http-01", token: `h${i}`, url: `u-h${i}`, status: "pending" },
        { type: "dns-01", token: `d${i}`, url: `u-d${i}`, status: "pending" },
      ],
    })) as unknown as AcmeAuthorization[];
  }
  async keyAuthorization(challenge: AcmeChallenge): Promise<string> {
    return `ka-${challenge.token}`;
  }
  async completeChallenge(challenge: AcmeChallenge): Promise<void> {
    this.asked.push(challenge.type);
    if (this.cf) this.txtWhenAsked.push(this.cf.txtAt("_acme-challenge.lbacme.test"));
    if (this.failComplete) throw Object.assign(new Error("Request failed with status code 400"), { response: { data: { detail: this.failComplete } } });
  }
  async challengeValid(): Promise<void> {
    // Valid.
  }
  async orderValid(): Promise<void> {
    // Ready.
  }
  async finalize(): Promise<void> {
    // Finalised.
  }
  async certificate(): Promise<string> {
    return FIXTURE_CERT;
  }
}

function issuerWith(parts: {
  cf: FakeCloudflare;
  resolver: FakeResolver;
  http?: FakePublisher;
  store?: FakeStore;
  authority: FakeAuthority;
  directory?: string;
}): AcmeIssuer {
  return new AcmeIssuer({
    directoryUrl: parts.directory ?? DIRECTORY,
    email: "",
    accountKeys: parts.store ?? new FakeStore(),
    http: parts.http ?? new FakePublisher(),
    cloudflare: async () => parts.cf,
    txtResolver: parts.resolver,
    dnsWait: { timeoutMs: 50, intervalMs: 1 },
    sleep: NO_SLEEP,
    protocol: () => parts.authority,
    checkHost: NO_DNS,
  });
}

describe("ACME issuer, DNS-01", () => {
  it("puts apex and wildcard TXT values side by side, waits for them, and removes only what it created", async () => {
    const cf = new FakeCloudflare();
    cf.records.push({ id: "someone-else", zoneId: ZONE.id, name: "_acme-challenge.lbacme.test", type: "TXT", content: "not ours" });
    const authority = new FakeAuthority(cf);
    const issuer = issuerWith({ cf, resolver: new FakeResolver(cf), authority });
    const out = await issuer.issue({ names: ["lbacme.test", "*.lbacme.test"], method: "dns-01" });
    // The foreign TXT value is visible too; the check is that both of its own values are in place.
    expect(authority.txtWhenAsked[0]!.filter((v) => v.startsWith("ka-")).sort()).toEqual(["ka-d0", "ka-d1"]);
    expect(out.fullchainPem).toBe(FIXTURE_CERT);
    expect(out.privateKeyPem).toBe("KEY-FOR-lbacme.test");
    expect(out.notAfter.getTime()).toBeGreaterThan(out.notBefore.getTime());
    expect(out.warnings).toEqual([]);
    expect(cf.records.map((r) => r.content)).toEqual(["not ours"]);
    expect(cf.deleted).toHaveLength(2);
  });

  it("removes its records when the authority refuses the check, and says why", async () => {
    const cf = new FakeCloudflare();
    const authority = new FakeAuthority(cf);
    authority.failComplete = 'Incorrect TXT record "ka-d0" found';
    const issuer = issuerWith({ cf, resolver: new FakeResolver(cf), authority });
    const err = await issuer.issue({ names: ["app.lbacme.test"], method: "dns-01" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcmeIssueError);
    expect((err as Error).message).toContain("Incorrect TXT record");
    expect((err as Error).message).toContain("app.lbacme.test");
    expect(cf.records).toEqual([]);
  });

  it("does not ask the authority while the TXT value is not visible, and removes the record", async () => {
    const cf = new FakeCloudflare();
    const resolver = new FakeResolver(cf);
    resolver.hidden = true;
    const authority = new FakeAuthority(cf);
    const issuer = issuerWith({ cf, resolver, authority });
    const err = await issuer.issue({ names: ["app.lbacme.test"], method: "dns-01" }).catch((e: unknown) => e);
    expect((err as Error).message).toMatch(/did not appear on the zone's name servers within/);
    expect(authority.asked).toEqual([]);
    expect(cf.records).toEqual([]);
  });

  it("reports a clean-up that failed as a warning when the issue worked", async () => {
    const cf = new FakeCloudflare();
    cf.failDeleteFor = "cf-1";
    const issuer = issuerWith({ cf, resolver: new FakeResolver(cf), authority: new FakeAuthority(cf) });
    const out = await issuer.issue({ names: ["app.lbacme.test"], method: "dns-01" });
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain("_acme-challenge.app.lbacme.test");
  });

  it("creates the account key once and reuses it", async () => {
    const cf = new FakeCloudflare();
    const store = new FakeStore();
    const seen: string[] = [];
    const make = (): AcmeIssuer =>
      new AcmeIssuer({
        directoryUrl: DIRECTORY,
        email: "ops@example.org",
        accountKeys: store,
        http: new FakePublisher(),
        cloudflare: async () => cf,
        txtResolver: new FakeResolver(cf),
        dnsWait: { timeoutMs: 50, intervalMs: 1 },
        sleep: NO_SLEEP,
        protocol: (_d, key) => {
          seen.push(key);
          return new FakeAuthority(cf);
        },
        checkHost: NO_DNS,
      });
    await make().issue({ names: ["app.lbacme.test"], method: "dns-01" });
    await make().issue({ names: ["app.lbacme.test"], method: "dns-01" });
    expect(store.saves).toBe(1);
    expect(seen[0]).toMatch(/PRIVATE KEY/);
    expect(seen[1]).toBe(seen[0]);
  });
});

describe("ACME issuer, HTTP-01", () => {
  it("refuses a wildcard before anything is sent", async () => {
    const cf = new FakeCloudflare();
    const http = new FakePublisher();
    const issuer = issuerWith({ cf, resolver: new FakeResolver(cf), http, authority: new FakeAuthority(cf) });
    await expect(issuer.issue({ names: ["*.lbacme.test"], method: "http-01" })).rejects.toThrow(/A wildcard name needs DNS validation/);
    expect(http.published).toEqual([]);
  });

  it("publishes, verifies on every node, validates and then removes the token", async () => {
    const cf = new FakeCloudflare();
    const http = new FakePublisher();
    const authority = new FakeAuthority(null);
    const out = await issuerWith({ cf, resolver: new FakeResolver(cf), http, authority }).issue({ names: ["app.lbacme.test"], method: "http-01" });
    expect(out.method).toBe("http-01");
    expect(http.published).toEqual(["h0"]);
    expect(http.removed).toEqual(["h0"]);
    expect(authority.asked).toEqual(["http-01"]);
  });

  it("removes the token when a node does not answer, and does not ask the authority", async () => {
    const cf = new FakeCloudflare();
    const http = new FakePublisher();
    http.verifyFails = true;
    const authority = new FakeAuthority(null);
    const err = await issuerWith({ cf, resolver: new FakeResolver(cf), http, authority })
      .issue({ names: ["app.lbacme.test"], method: "http-01" })
      .catch((e: unknown) => e);
    expect((err as Error).message).toContain("node-b does not answer");
    expect(http.removed).toEqual(["h0"]);
    expect(authority.asked).toEqual([]);
  });
});

describe("ACME issuer, the directory and the transport", () => {
  const base = { names: ["app.lbacme.test"], method: "dns-01" as const };

  it("refuses a directory on this machine, a metadata address and a plain http address", async () => {
    const cf = new FakeCloudflare();
    const make = (directory: string): AcmeIssuer => issuerWith({ cf, resolver: new FakeResolver(cf), authority: new FakeAuthority(cf), directory });
    await expect(make("https://127.0.0.1:14000/dir").issue(base)).rejects.toThrow(/may not contact|not an address/);
    await expect(make("https://169.254.169.254/dir").issue(base)).rejects.toThrow(/link-local|may not contact|not an address/);
    await expect(make("http://pebble:14000/dir").issue(base)).rejects.toThrow(/must start with https/);
  });

  it("guards the shared axios instance: a metadata address is refused before anything is sent", async () => {
    guardAcmeTransport();
    const err = await acme.axios.get("https://169.254.169.254/latest/meta-data").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OutboundBlockedError);
    expect((err as Error).message).toMatch(/169\.254\.169\.254|link-local|may not contact/);
  });

  it("the installed agent refuses a name that resolves to a blocked address, at connect time", async () => {
    guardAcmeTransport();
    const agent = acme.axios.defaults.httpAgent;
    // "localhost" resolves to loopback: the name rules are bypassed here on purpose, so only the agent's lookup can refuse it.
    const err = await new Promise<unknown>((resolve) => {
      const req = httpRequest({ host: "localhost", port: 9, path: "/", agent, timeout: 5000 }, () => resolve(null));
      req.on("error", (e) => resolve(e));
      req.end();
    });
    expect(err).toBeInstanceOf(OutboundBlockedError);
  });

  it("reads the authority's detail from an ACME problem and nothing else", () => {
    expect(describeAcmeError(Object.assign(new Error("Request failed"), { response: { data: { detail: "Rate limited" } } }))).toBe(
      "The certificate authority said: Rate limited",
    );
    expect(describeAcmeError(new Error("socket hang up"))).toBe("socket hang up");
  });

  it("reads the validity of the leaf certificate", () => {
    const v = certificateValidity(FIXTURE_CERT);
    expect(v.notBefore.getUTCFullYear()).toBe(2026);
    expect(v.notAfter.getUTCFullYear()).toBe(2036);
  });

  it("creates a P-256 account key in PEM", async () => {
    expect(await generateAccountKey()).toMatch(/-----BEGIN (EC )?PRIVATE KEY-----/);
  });
});
