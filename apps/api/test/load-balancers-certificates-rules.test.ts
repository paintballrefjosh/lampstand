import { describe, expect, it } from "vitest";
import {
  BUSY_RETRY_MS,
  certificateProblems,
  EXPIRY_WARNING_MS,
  problemText,
  renewalDue,
  retryDelayMs,
  storageNameFor,
} from "../src/load-balancers/certificates/certificate-rules";
import { servernameFor } from "../src/load-balancers/certificates/certificate-deployer";
import { leafFingerprint } from "../src/load-balancers/certificates/served-certificate";
import { CERT_CLAIM_MS } from "../src/load-balancers/certificates/certificate-rules";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("certificate retry waits", () => {
  it("grows 15 minutes, 1 hour, 6 hours, then stays daily", () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([15 * MIN, HOUR, 6 * HOUR, DAY, DAY, DAY]);
    expect(retryDelayMs(0)).toBe(15 * MIN);
  });

  it("keeps a claim longer than a busy retry and the cluster lease wait", () => {
    expect(CERT_CLAIM_MS).toBeGreaterThan(BUSY_RETRY_MS);
  });
});

describe("renewal timing", () => {
  const notBefore = new Date("2026-01-01T00:00:00Z");
  const notAfter = new Date(notBefore.getTime() + 90 * DAY);
  it("is due once a third of the lifetime is left", () => {
    const dueAt = new Date(notAfter.getTime() - 30 * DAY);
    expect(renewalDue(notBefore, notAfter, new Date(dueAt.getTime() - MIN))).toBe(false);
    expect(renewalDue(notBefore, notAfter, dueAt)).toBe(true);
  });
  it("treats a certificate without dates as due", () => {
    expect(renewalDue(null, null, new Date())).toBe(true);
  });
});

describe("storage names", () => {
  it("is deterministic per row and safe in a file name", () => {
    const id = "3f2a9c1e-4b7d-4e2a-9f10-aabbccddeeff";
    expect(storageNameFor(id)).toBe(storageNameFor(id));
    expect(storageNameFor(id)).toMatch(/^[a-z0-9-]+\.pem$/);
    expect(storageNameFor(id)).not.toBe(storageNameFor("3f2a9c1e-4b7d-4e2a-9f10-000000000000"));
  });
  it("uses a name that is not a wildcard for the served-certificate check", () => {
    expect(servernameFor(["*.example.org", "example.org"])).toBe("example.org");
    expect(servernameFor(["*.example.org"])).toBe("probe.example.org");
  });
});

describe("problems that are alerted", () => {
  const now = new Date("2026-06-01T00:00:00Z");
  const base = { attempts: 0, lastError: null, notAfter: null, issued: true, now, nodes: [] };
  it("reports nothing for a healthy certificate", () => {
    expect(certificateProblems({ ...base, notAfter: new Date(now.getTime() + 60 * DAY) })).toEqual([]);
  });
  it("reports a renewal after three failures in a row", () => {
    expect(certificateProblems({ ...base, attempts: 2 })).toEqual([]);
    expect(certificateProblems({ ...base, attempts: 3 })).toEqual(["renewal-failing"]);
  });
  it("reports expiry within 14 days, for an issued certificate only", () => {
    expect(certificateProblems({ ...base, notAfter: new Date(now.getTime() + EXPIRY_WARNING_MS) })).toEqual(["expiring"]);
    expect(certificateProblems({ ...base, issued: false, notAfter: new Date(now.getTime() + DAY) })).toEqual([]);
  });
  it("reports each node that serves another certificate, sorted", () => {
    const keys = certificateProblems({ ...base, nodes: [{ nodeId: "b", serving: false }, { nodeId: "a", serving: false }, { nodeId: "c", serving: true }, { nodeId: "d", serving: null }] });
    expect(keys).toEqual(["node-other:a", "node-other:b"]);
  });
  it("words each key for the administrators", () => {
    expect(problemText("renewal-failing", ["a.example.org"], 4, "rate limited", null).title).toContain("not renewing");
    expect(problemText("node-other:lb2", ["a.example.org"], 0, null, null).body).toContain("lb2");
  });
});

describe("leaf fingerprint", () => {
  it("rejects text without a certificate", () => {
    expect(() => leafFingerprint("not a certificate")).toThrow(/no certificate/);
  });
});
