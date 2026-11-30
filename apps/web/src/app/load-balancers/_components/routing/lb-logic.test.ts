import { describe, expect, it } from "vitest";
import type { LbPlan } from "@lampstand/shared";
import {
  apiMessage,
  applyBlockReason,
  applyOutcome,
  certCovers,
  certExpiryText,
  certsBusy,
  daysUntil,
  parseNames,
  replaceableProviders,
  wildcardWithHttp,
} from "./lb-logic";

const plan = (over: Partial<LbPlan> = {}): LbPlan => ({
  generatedAt: "2026-11-29T10:00:00Z",
  planId: "p1",
  nodes: [
    {
      nodeId: "n1",
      name: "lb1",
      reachable: true,
      error: null,
      changes: [{ action: "add", object: "backend web", before: null, after: "server web1" }],
      drift: [],
    },
  ],
  blockers: [],
  ...over,
});

describe("parseNames", () => {
  it("splits on spaces, commas and lines, lower-cases and drops duplicates", () => {
    expect(parseNames("App.Example.org, wiki.example.org\n\n app.example.org  *.Example.org")).toEqual([
      "app.example.org",
      "wiki.example.org",
      "*.example.org",
    ]);
  });
  it("returns nothing for blank text", () => {
    expect(parseNames("  \n ,")).toEqual([]);
  });
});

describe("wildcardWithHttp", () => {
  it("blocks a wildcard with HTTP validation only", () => {
    expect(wildcardWithHttp(["*.example.org"], "http-01")).toBe(true);
    expect(wildcardWithHttp(["*.example.org"], "dns-01")).toBe(false);
    expect(wildcardWithHttp(["app.example.org"], "http-01")).toBe(false);
  });
});

describe("certCovers", () => {
  it("matches the exact name and one label under a wildcard", () => {
    expect(certCovers(["app.example.org"], "app.example.org")).toBe(true);
    expect(certCovers(["*.example.org"], "app.example.org")).toBe(true);
    expect(certCovers(["*.example.org"], "example.org")).toBe(false);
    expect(certCovers(["*.example.org"], "a.b.example.org")).toBe(false);
    expect(certCovers(["app.example.org"], "wiki.example.org")).toBe(false);
  });
});

describe("applyBlockReason", () => {
  it("explains each reason the apply is off", () => {
    expect(applyBlockReason(plan(), false)).toMatch(/admin/);
    expect(applyBlockReason(null, true)).toMatch(/Review/);
    expect(applyBlockReason(plan({ blockers: ["name in use"] }), true)).toMatch(/blockers/);
    expect(applyBlockReason(plan({ nodes: [{ ...plan().nodes[0]!, reachable: false }] }), true)).toMatch(/could not be read/);
    expect(applyBlockReason(plan({ nodes: [{ ...plan().nodes[0]!, changes: [] }] }), true)).toMatch(/Nothing/);
  });
  it("allows the apply when the plan has changes and no blockers", () => {
    expect(applyBlockReason(plan(), true)).toBeNull();
  });
});

describe("applyOutcome", () => {
  it("reports reverted and revert_failed as different outcomes", () => {
    expect(applyOutcome({ status: "reverted" }).tone).toBe("warn");
    expect(applyOutcome({ status: "revert_failed" }).tone).toBe("bad");
    expect(applyOutcome({ status: "revert_failed" }).text).toMatch(/did not finish/);
    expect(applyOutcome({ status: "succeeded" }).tone).toBe("ok");
    expect(applyOutcome({ status: "running" }).tone).toBe("busy");
  });
});

describe("replaceableProviders", () => {
  it("returns only providers whose record already exists", () => {
    const results = [
      { provider: "cloudflare" as const, status: "exists" as const, existing: "203.0.113.5", message: null },
      { provider: "technitium" as const, status: "created" as const, existing: null, message: null },
    ];
    expect(replaceableProviders(results)).toEqual(["cloudflare"]);
  });
});

describe("certificate expiry", () => {
  const now = new Date("2026-11-29T00:00:00Z");
  it("counts whole days and says when it has expired", () => {
    expect(daysUntil("2026-12-29T00:00:00Z", now)).toBe(30);
    expect(certExpiryText({ status: "issued", notAfter: "2026-12-29T00:00:00Z" }, now)).toBe("30 days left");
    expect(certExpiryText({ status: "issued", notAfter: "2026-11-28T00:00:00Z" }, now)).toBe("Expired 1 day ago");
    expect(certExpiryText({ status: "pending", notAfter: null }, now)).toBe("Not issued yet");
    expect(daysUntil(null, now)).toBeNull();
  });
  it("keeps polling while a certificate is being issued", () => {
    expect(certsBusy([{ status: "issued" }, { status: "issuing" }])).toBe(true);
    expect(certsBusy([{ status: "issued" }, { status: "failed" }])).toBe(false);
  });
});

describe("apiMessage", () => {
  it("reads message, validation message arrays and error, with a fallback", () => {
    expect(apiMessage({ message: "No" }, 400)).toBe("No");
    expect(apiMessage({ message: ["a", "b"] }, 400)).toBe("a b");
    expect(apiMessage({ error: "Conflict" }, 409)).toBe("Conflict");
    expect(apiMessage(null, 500)).toBe("Request failed (HTTP 500)");
  });
});
