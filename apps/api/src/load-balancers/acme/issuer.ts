import { X509Certificate } from "node:crypto";
import { contactUrlProblem, lbCertificateInputSchema, type LbCertMethod } from "@lampstand/shared";
import { assertOutboundHost, outboundBlockedMessage } from "../../net/outbound";
import { CloudflareError, type CloudflareApi } from "../dns-providers/cloudflare";
import { ZoneNameServerResolver, waitForTxtValues } from "./dns-check";
import { acmeProtocol, generateAccountKey, type AcmeAuthorization, type AcmeChallenge, type AcmeOrder, type AcmeProtocol } from "./protocol";
import { guardAcmeTransport } from "./transport";
import type { AcmeAccountKeyStore, AuthoritativeTxtResolver, HttpChallengePublisher, IssuedCertificate } from "./types";

/** The label the TXT record of a DNS-01 check sits under (RFC 8555 section 8.4). */
export const ACME_CHALLENGE_LABEL = "_acme-challenge";
/** How long a TXT value may take to reach the zone's name servers before the authority is not asked. */
export const DNS_WAIT_DEFAULT = { timeoutMs: 120_000, intervalMs: 2_000 } as const;

/** A readable reason, safe to show: it never carries a key, a token or a request. */
export class AcmeIssueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AcmeIssueError";
  }
}

export interface AcmeIssuerOptions {
  /** The directory address (production, staging or the custom one), already chosen by the caller. */
  directoryUrl: string;
  /** The account's contact address, "" for none. */
  email: string;
  accountKeys: AcmeAccountKeyStore;
  http: HttpChallengePublisher;
  /** Asked for only when a name is checked by DNS-01, so a missing token is a DNS-01 problem and nothing else. */
  cloudflare: () => Promise<CloudflareApi>;
  /** Defaults to the zone's own name servers. */
  txtResolver?: AuthoritativeTxtResolver;
  dnsWait?: { timeoutMs: number; intervalMs: number };
  sleep?: (ms: number) => Promise<void>;
  /** Builds the protocol for a directory and account key. Defaults to acme-client; tests pass a fake. */
  protocol?: (directoryUrl: string, accountKeyPem: string) => AcmeProtocol;
  /** Judges the directory's host after DNS (the outbound guard by default). A test with no DNS passes its own. */
  checkHost?: (host: string) => Promise<void>;
}

interface Pending {
  domain: string;
  challenge: AcmeChallenge;
}

interface DnsPending extends Pending {
  zoneName: string;
  zoneId: string;
  host: string;
  value: string;
}

/** What one issue has put in place, so every item is taken away again, also after a failure. */
interface Ctx {
  tokens: string[];
  records: { zoneId: string; recordId: string; name: string }[];
  cloudflare: CloudflareApi | null;
}

/** Text of an error from the protocol or the network, cut down. The ACME problem document's detail is the useful part. */
export function describeAcmeError(err: unknown): string {
  const blocked = outboundBlockedMessage(err);
  if (blocked) return blocked;
  if (err instanceof AcmeIssueError || err instanceof CloudflareError) return err.message;
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  const text = typeof detail === "string" && detail !== "" ? `The certificate authority said: ${detail}` : err instanceof Error ? err.message : String(err);
  return text.slice(0, 400);
}

/** The two certificates' validity from the leaf. */
export function certificateValidity(pem: string): { notBefore: Date; notAfter: Date } {
  const first = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!first) throw new AcmeIssueError("The certificate authority returned no certificate.");
  const cert = new X509Certificate(first[0]);
  const notBefore = new Date(cert.validFrom);
  const notAfter = new Date(cert.validTo);
  if (Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) {
    throw new AcmeIssueError("The issued certificate has no readable validity dates.");
  }
  return { notBefore, notAfter };
}

/**
 * Issues one certificate for a set of names (docs/load-balancers.md, section 6). Stateless apart from its options: the
 * account key, the HTTP-01 publisher, Cloudflare and the resolver are all passed in, so the same code runs against
 * Let's Encrypt, Pebble and a fake in tests. Every temporary thing it creates (a TXT record, an HTTP-01 token) is removed
 * again, whether the issue worked or not; only what it created is removed.
 */
export class AcmeIssuer {
  private readonly txt: AuthoritativeTxtResolver;
  private readonly wait: { timeoutMs: number; intervalMs: number };
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;

  constructor(private readonly options: AcmeIssuerOptions) {
    this.txt = options.txtResolver ?? new ZoneNameServerResolver();
    this.wait = options.dnsWait ?? DNS_WAIT_DEFAULT;
    this.sleep = options.sleep;
  }

  async issue(request: { names: string[]; method: LbCertMethod }): Promise<IssuedCertificate> {
    const parsed = lbCertificateInputSchema.safeParse(request);
    if (!parsed.success) throw new AcmeIssueError(parsed.error.issues[0]?.message ?? "The certificate request is not valid.");
    const { names, method } = parsed.data;
    await this.checkDirectory();
    guardAcmeTransport();

    const ctx: Ctx = { tokens: [], records: [], cloudflare: null };
    let result: Omit<IssuedCertificate, "warnings"> | null = null;
    let failure: unknown = null;
    try {
      result = await this.run(names, method, ctx);
    } catch (err) {
      failure = err;
    }
    const problems = await this.cleanUp(ctx);
    if (failure !== null) {
      const reason = describeAcmeError(failure);
      const extra = problems.length > 0 ? ` Clean-up also failed (remove by hand if they are still there): ${problems.join("; ")}` : "";
      throw new AcmeIssueError(`${reason}${extra}`);
    }
    return { ...result!, warnings: problems };
  }

  /** The address is checked the way the settings that name it are, and then the name it resolves to, before anything is sent. */
  private async checkDirectory(): Promise<void> {
    const url = this.options.directoryUrl;
    const problem = contactUrlProblem(url, { allowShortNames: true });
    if (problem) throw new AcmeIssueError(problem);
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") throw new AcmeIssueError("The certificate authority address must start with https://.");
    try {
      await (this.options.checkHost ?? ((host: string) => assertOutboundHost(host, { allowShortNames: true })))(parsed.hostname);
    } catch (err) {
      throw new AcmeIssueError(outboundBlockedMessage(err) ?? describeAcmeError(err));
    }
  }

  private async run(names: string[], method: LbCertMethod, ctx: Ctx): Promise<Omit<IssuedCertificate, "warnings">> {
    let accountKey = await this.options.accountKeys.load();
    if (!accountKey) {
      accountKey = await generateAccountKey();
      await this.options.accountKeys.save(accountKey);
    }
    const make = this.options.protocol ?? acmeProtocol;
    const acme = make(this.options.directoryUrl, accountKey);
    await acme.createAccount(this.options.email ? [`mailto:${this.options.email}`] : []);
    const { privateKeyPem, csr } = await acme.createCsr(names);
    const order: AcmeOrder = await acme.createOrder(names);
    const authorizations = await acme.authorizations(order);

    if (method === "http-01") await this.answerHttp(acme, authorizations, ctx);
    else await this.answerDns(acme, authorizations, ctx);

    await acme.orderValid(order);
    // The certificate is named by the order that finalize returns; the one from createOrder does not have it.
    const finalized = await acme.finalize(order, csr);
    const fullchainPem = await acme.certificate(finalized);
    const { notBefore, notAfter } = certificateValidity(fullchainPem);
    return { names, method, fullchainPem, privateKeyPem, notBefore, notAfter };
  }

  private async answerHttp(acme: AcmeProtocol, authorizations: AcmeAuthorization[], ctx: Ctx): Promise<void> {
    const pending: Pending[] = [];
    for (const authz of authorizations) {
      // A name validated recently is reused by the authority (an order for the same names, a renewal): nothing to answer.
      if (authz.status === "valid") continue;
      const domain = authz.identifier.value;
      const challenge = authz.challenges.find((c) => c.type === "http-01");
      if (!challenge) throw new AcmeIssueError(`${domain}: the certificate authority offered no HTTP-01 challenge.`);
      const keyAuthorization = await acme.keyAuthorization(challenge);
      ctx.tokens.push(challenge.token);
      await this.options.http.publish(challenge.token, keyAuthorization);
      await this.options.http.verify(domain, challenge.token, keyAuthorization);
      pending.push({ domain, challenge });
    }
    for (const p of pending) await this.complete(acme, p);
  }

  private async answerDns(acme: AcmeProtocol, authorizations: AcmeAuthorization[], ctx: Ctx): Promise<void> {
    const cloudflare = await this.options.cloudflare();
    ctx.cloudflare = cloudflare;
    const zones = new Map<string, { id: string; name: string }>();
    const items: DnsPending[] = [];
    for (const authz of authorizations) {
      // Reused authorizations (see answerHttp) need no TXT record. Asking for a new one would fail on a valid challenge.
      if (authz.status === "valid") continue;
      const domain = authz.identifier.value;
      const challenge = authz.challenges.find((c) => c.type === "dns-01");
      if (!challenge) throw new AcmeIssueError(`${domain}: the certificate authority offered no DNS-01 challenge.`);
      const base = domain.replace(/^\*\./, "");
      let zone = zones.get(base);
      if (!zone) {
        zone = await cloudflare.zoneFor(base);
        zones.set(base, zone);
      }
      // getChallengeKeyAuthorization already is base64url(SHA-256(...)): that is the TXT value itself. Hashing it again
      // was the first bug of the trial.
      const value = await acme.keyAuthorization(challenge);
      items.push({ domain, challenge, zoneName: zone.name, zoneId: zone.id, host: `${ACME_CHALLENGE_LABEL}.${base}`, value });
    }

    // Apex and wildcard share one TXT name, so the name carries every value at once.
    for (const item of items) {
      const record = await cloudflare.createRecord(item.zoneId, {
        type: "TXT",
        name: item.host,
        content: item.value,
        ttl: 60,
        comment: "Lampstand certificate check (temporary)",
      });
      ctx.records.push({ zoneId: item.zoneId, recordId: record.id, name: item.host });
    }

    const byHost = new Map<string, DnsPending[]>();
    for (const item of items) {
      const key = `${item.zoneName}|${item.host}`;
      byHost.set(key, [...(byHost.get(key) ?? []), item]);
    }
    for (const group of byHost.values()) {
      const { zoneName, host } = group[0]!;
      let lastError = "";
      const visible = await waitForTxtValues(this.txt, zoneName, host, group.map((g) => g.value), {
        ...this.wait,
        onError: (err) => {
          lastError = err instanceof Error ? err.message : String(err);
        },
        sleep: this.sleep,
      });
      if (!visible) {
        const seconds = Math.round(this.wait.timeoutMs / 1000);
        throw new AcmeIssueError(`The TXT record ${host} did not appear on the zone's name servers within ${seconds} seconds, so the authority was not asked.${lastError ? ` Last problem: ${lastError}.` : ""} The check asks the zone's own name servers directly (found through the DNS servers on the load balancer settings page), so this host needs outbound DNS (UDP and TCP 53) to the internet.`);
      }
    }
    for (const item of items) await this.complete(acme, item);
  }

  private async complete(acme: AcmeProtocol, p: Pending): Promise<void> {
    try {
      await acme.completeChallenge(p.challenge);
      await acme.challengeValid(p.challenge);
    } catch (err) {
      throw new AcmeIssueError(`${p.domain}: the certificate authority did not validate the ${p.challenge.type} challenge. ${describeAcmeError(err)}`);
    }
  }

  /** Removes what the issue put in place. Returns what could not be removed; never throws. */
  private async cleanUp(ctx: Ctx): Promise<string[]> {
    const problems: string[] = [];
    for (const token of ctx.tokens.reverse()) {
      try {
        await this.options.http.remove(token);
      } catch (err) {
        problems.push(`an HTTP-01 answer could not be removed (${describeAcmeError(err)})`);
      }
    }
    for (const record of ctx.records.reverse()) {
      if (!ctx.cloudflare) break;
      try {
        await ctx.cloudflare.deleteRecord(record.zoneId, record.recordId);
      } catch (err) {
        if (err instanceof CloudflareError && err.kind === "not-found") continue;
        problems.push(`the TXT record ${record.name} could not be removed (${describeAcmeError(err)})`);
      }
    }
    return problems;
  }
}
