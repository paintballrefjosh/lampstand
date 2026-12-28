import { describe, expect, it } from "vitest";
import type { LbPlan } from "@lampstand/shared";
import {
  apiMessage,
  applyBlockReason,
  applyOutcome,
  backendHealth,
  certCovers,
  certExpiryText,
  certsBusy,
  daysUntil,
  nextStep,
  parseNames,
  replaceableProviders,
  serverStates,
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
      { provider: "cloudflare" as const, name: "app.example.org", status: "exists" as const, existing: "203.0.113.5", message: null },
      { provider: "technitium" as const, name: "app.example.org", status: "created" as const, existing: null, message: null },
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

describe("backendHealth", () => {
  const backend = { name: "web", healthCheck: { type: "tcp" as const, path: "/", intervalSec: 5, expectStatus: null } };
  const node = (name: string, status: string, servers: string[]) => ({
    name,
    status: {
      fetchedAt: "2026-12-01T00:00:00Z",
      frontends: [],
      backends: [{ name: "web", status, servers: servers.map((s, i) => ({ name: `web${i + 1}`, address: "10.0.0.1", port: 80, status: s })) }],
    },
  });

  it("is up when every node reports it up", () => {
    expect(backendHealth(backend, [node("lb1", "UP", ["up", "drain"]), node("lb2", "UP", ["up", "maint"])]).state).toBe("up");
  });

  it("is down when a server or the backend is down on any node", () => {
    expect(backendHealth(backend, [node("lb1", "UP", ["up", "up"]), node("lb2", "UP", ["up", "down"])])).toEqual({ state: "down", text: "web2 down on lb2" });
    expect(backendHealth(backend, [node("lb1", "DOWN", ["maint"])]).state).toBe("down");
  });

  it("is unknown when a node cannot be read or lacks the backend, or there are no nodes", () => {
    expect(backendHealth(backend, [node("lb1", "UP", ["up"]), { name: "lb2", status: null }]).state).toBe("unknown");
    expect(backendHealth({ ...backend, name: "other" }, [node("lb1", "UP", ["up"])]).state).toBe("unknown");
    expect(backendHealth(backend, []).state).toBe("unknown");
  });

  it("gives no mark without a health check", () => {
    expect(backendHealth({ ...backend, healthCheck: { ...backend.healthCheck, type: "none" } }, []).state).toBe("unchecked");
  });
});

describe("nextStep", () => {
  const base = { plan: null, pending: true, canChange: true, busy: false, applyFailed: false };
  const ready = plan({ blockers: [], nodes: [{ nodeId: "n1", name: "lb1", reachable: true, error: null, drift: [], changes: [{ action: "add", object: "backend web", before: null, after: null }] }] });

  it("points at review while changes wait, then at apply", () => {
    expect(nextStep(base)).toBe("review");
    expect(nextStep({ ...base, plan: ready })).toBe("apply");
    expect(nextStep({ ...base, plan: ready, applyFailed: true })).toBe("review");
  });

  it("points nowhere with nothing to do, a blocked plan, work in progress or no right to apply", () => {
    expect(nextStep({ ...base, pending: false })).toBeNull();
    expect(nextStep({ ...base, plan: { ...ready, blockers: ["no"] } })).toBeNull();
    expect(nextStep({ ...base, busy: true })).toBeNull();
    expect(nextStep({ ...base, canChange: false })).toBeNull();
  });
});

describe("serverStates", () => {
  const node = (name: string, status: string) => ({
    name,
    status: { fetchedAt: "", frontends: [], backends: [{ name: "web", status: "UP", servers: [{ name: "s1", address: "10.0.0.1", port: 80, status }] }] },
  });

  it("reads drain and maintenance, and anything else as ready", () => {
    const nodes = [node("a", "drain"), node("b", "maint"), node("c", "down"), { name: "d", status: null }];
    expect(serverStates("web", "s1", nodes).map((x) => x.state)).toEqual(["drain", "maint", "ready"]);
  });
});
