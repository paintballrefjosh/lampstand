import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { analyseAdoption, type AdoptAnalysisInput, type AdoptNodeText } from "../src/load-balancers/adopt/adoption-analysis";

/**
 * Adoption analysis (docs/load-balancers.md, phase 5) against the trial's real configuration files. Pure: no node, no database.
 * The fixtures are the hand-written start configuration and the same file after the Data Plane API rewrote it.
 */

const FIXTURES = resolve(__dirname, "fixtures/load-balancers/config");
const fixture = (name: string): string => readFileSync(resolve(FIXTURES, name), "utf8");
const START = fixture("raw-start-shipped.cfg");
const REWRITTEN = fixture("raw-after-one-change.cfg");

const node = (nodeId: string, text: string): AdoptNodeText => ({ nodeId, name: nodeId, text });

function run(input: Partial<AdoptAnalysisInput> & { text?: string; others?: AdoptNodeText[] }) {
  const readable = [node("lb1", input.text ?? START), ...(input.others ?? [])];
  return analyseAdoption({
    readable: input.readable ?? readable,
    unreadable: input.unreadable ?? [],
    managedBackends: input.managedBackends ?? new Set(),
    managedRoutes: input.managedRoutes ?? new Set(),
  });
}

/** The start file with one part replaced, to test one rule at a time. */
function withConfig(replace: [string, string][], base = START): string {
  let out = base;
  for (const [from, to] of replace) {
    if (!out.includes(from)) throw new Error(`fixture text not found: ${from}`);
    out = out.replace(from, to);
  }
  return out;
}

const backendOf = (a: ReturnType<typeof run>, name: string) => a.adoptable.backends.find((b) => b.name === name)!;
const routeOf = (a: ReturnType<typeof run>, domain: string, pathPrefix = "") =>
  a.adoptable.routes.find((r) => r.domain === domain && r.pathPrefix === pathPrefix)!;

describe("adoption of the hand-written start configuration", () => {
  const a = run({});

  it("adopts the three backends with the settings they really have", () => {
    expect(a.adoptable.backends.map((b) => b.name).sort()).toEqual(["web_app1", "web_app2", "web_default"]);
    for (const b of a.adoptable.backends) expect(b.supported, `${b.name}: ${b.reason}`).toBe(true);
    expect(backendOf(a, "web_app1").backend).toEqual({
      name: "web_app1",
      balance: "roundrobin",
      healthCheck: { type: "tcp", path: "/", expectStatus: null, intervalSec: 2 },
      tls: { enabled: false, verify: true },
      servers: [{ name: "web1", address: "web1", port: 8080, weight: 1, backup: false }],
    });
  });

  it("reads the HTTP health check of web_default (option httpchk GET /)", () => {
    const b = backendOf(a, "web_default").backend!;
    expect(b.healthCheck).toEqual({ type: "http", path: "/", expectStatus: null, intervalSec: 2 });
    expect(b.servers.map((s) => s.name)).toEqual(["web1", "web2"]);
  });

  it("adopts the two host rules from the ACLs, on the HTTP frontend (https false)", () => {
    expect(routeOf(a, "app1.lbtrial.test")).toMatchObject({ backend: "web_app1", supported: true, managed: false, reason: null });
    expect(routeOf(a, "app2.lbtrial.test")).toMatchObject({ backend: "web_app2", supported: true });
    expect(a.routeDetails.get("app1.lbtrial.test ")).toEqual({
      domain: "app1.lbtrial.test",
      pathPrefix: "",
      backend: "web_app1",
      https: false,
      redirectHttp: false,
    });
  });

  it("does not list the default backend or the stats listen section as routes", () => {
    expect(a.adoptable.routes.map((r) => r.domain).sort()).toEqual(["app1.lbtrial.test", "app2.lbtrial.test"]);
    expect(a.adoptable.backends.some((b) => b.name === "stats")).toBe(false);
  });
});

describe("the same configuration after the Data Plane API rewrote it", () => {
  const a = run({ text: REWRITTEN });

  it("reads every backend, including the leftover trial backend, and the same routes", () => {
    expect(a.adoptable.backends.map((b) => b.name).sort()).toEqual(["trial_test", "web_app1", "web_app2", "web_default"]);
    for (const b of a.adoptable.backends) expect(b.supported, `${b.name}: ${b.reason}`).toBe(true);
    expect(routeOf(a, "app1.lbtrial.test").supported).toBe(true);
    expect(routeOf(a, "app2.lbtrial.test").supported).toBe(true);
  });
});

describe("what cannot be represented is unsupported, with the reason", () => {
  it("an unknown server option makes the backend unsupported", () => {
    const a = run({ text: withConfig([["server web1 web1:8080 check\n\nbackend web_app2", "server web1 web1:8080 check\n    option forwardfor\n\nbackend web_app2"]]) });
    expect(backendOf(a, "web_app1").supported).toBe(false);
    expect(backendOf(a, "web_app1").reason).toContain("option forwardfor");
  });

  it("the flags the Data Plane API writes for something off are not a reason", () => {
    const a = run({ text: withConfig([["server web1 web1:8080 check\n\nbackend web_app2", "server web1 web1:8080 check no-backup no-ssl\n\nbackend web_app2"]]) });
    expect(backendOf(a, "web_app1").supported, String(backendOf(a, "web_app1").reason)).toBe(true);
  });

  it("a route to an unsupported backend is unsupported too", () => {
    const a = run({ text: withConfig([["backend web_app1\n    balance roundrobin", "backend web_app1\n    balance roundrobin\n    option forwardfor"]]) });
    const r = routeOf(a, "app1.lbtrial.test");
    expect(r.supported).toBe(false);
    expect(r.reason).toContain("its backend web_app1 is not supported");
  });

  it("TLS to servers without a stated verify setting is unsupported", () => {
    const a = run({ text: withConfig([["server web1 web1:8080 check\n\nbackend web_app2", "server web1 web1:8080 check ssl\n\nbackend web_app2"]]) });
    expect(backendOf(a, "web_app1").reason).toContain("verify");
  });

  it("TLS with verify required and verify none are read as verify true and false", () => {
    const req = run({ text: withConfig([["server web1 web1:8080 check\n\nbackend web_app2", "server web1 web1:8080 check ssl verify required\n\nbackend web_app2"]]) });
    expect(backendOf(req, "web_app1").backend!.tls).toEqual({ enabled: true, verify: true });
    const none = run({ text: withConfig([["server web1 web1:8080 check\n\nbackend web_app2", "server web1 web1:8080 check ssl verify none\n\nbackend web_app2"]]) });
    expect(backendOf(none, "web_app1").backend!.tls).toEqual({ enabled: true, verify: false });
  });

  it("only some servers on TLS is unsupported", () => {
    const a = run({ text: withConfig([["server web1 web1:8080 check\n    server web2", "server web1 web1:8080 check ssl verify none\n    server web2"]]) });
    expect(backendOf(a, "web_default").reason).toContain("only some servers use TLS");
  });

  it("weight, backup, the check path and seconds intervals are read", () => {
    const a = run({
      text: withConfig([
        ["option httpchk GET /\n    server web1 web1:8080 check\n    server web2 web2:8080 check", "option httpchk GET /health\n    server web1 web1:8080 check inter 5s weight 10 backup\n    server web2 web2:8080 check inter 5000"],
      ]),
    });
    const b = backendOf(a, "web_default").backend!;
    expect(b.healthCheck).toEqual({ type: "http", path: "/health", expectStatus: null, intervalSec: 5 });
    expect(b.servers[0]).toEqual({ name: "web1", address: "web1", port: 8080, weight: 10, backup: true });
  });

  it("an expected HTTP status is unsupported until apply can write it", () => {
    const a = run({ text: withConfig([["option httpchk GET /\n", "option httpchk GET /\n    http-check expect status 204\n"]]) });
    expect(backendOf(a, "web_default").reason).toContain("not supported yet");
  });

  it("servers checked at different intervals are unsupported", () => {
    const a = run({ text: withConfig([["server web1 web1:8080 check\n    server web2 web2:8080 check", "server web1 web1:8080 check inter 2s\n    server web2 web2:8080 check inter 7s"]]) });
    expect(backendOf(a, "web_default").reason).toContain("different intervals");
  });

  it("a health check in the defaults section makes every backend unsupported", () => {
    const a = run({ text: withConfig([["defaults\n", "defaults\n    default-server inter 3s\n"]]) });
    expect(a.adoptable.backends.every((b) => !b.supported)).toBe(true);
    expect(backendOf(a, "web_app1").reason).toContain("defaults section");
  });

  it("a route that is not a host or path rule is listed as unsupported", () => {
    const a = run({ text: withConfig([["  use_backend web_app1 if host_app1", "  use_backend web_app1 unless host_app1"]]) });
    const unsupported = a.adoptable.routes.filter((r) => !r.supported);
    expect(unsupported).toHaveLength(1);
    expect(unsupported[0]!.backend).toBe("web_app1");
    expect(unsupported[0]!.reason).toContain("unless");
  });

  it("an ACL that is not hdr(host) -i is unsupported", () => {
    const a = run({ text: withConfig([["acl host_app1 hdr(host) -i app1.lbtrial.test", "acl host_app1 hdr(host),lower -m str app1.lbtrial.test"]]) });
    const row = a.adoptable.routes.find((r) => r.backend === "web_app1")!;
    expect(row.supported).toBe(false);
    expect(row.reason).toContain("ACLs");
  });

  it("a wildcard host written as an ACL is not taken", () => {
    const a = run({ text: withConfig([["acl host_app1 hdr(host) -i app1.lbtrial.test", "acl host_app1 hdr(host) -i *.lbtrial.test"]]) });
    expect(a.adoptable.routes.some((r) => r.supported && r.domain.includes("*"))).toBe(false);
  });

  it("two backends for one host on different frontends is unsupported", () => {
    const text = withConfig([
      ["  default_backend web_default", "  default_backend web_default\n\nfrontend https-in\n  bind *:443 ssl crt /etc/haproxy/ssl/\n  acl host_app1 hdr(host) -i app1.lbtrial.test\n  use_backend web_app2 if host_app1"],
    ]);
    const a = run({ text });
    const r = routeOf(a, "app1.lbtrial.test");
    expect(r.supported).toBe(false);
    expect(r.reason).toContain("different backends");
  });
});

describe("routes in the canonical form and an HTTPS frontend", () => {
  it("a route written in Lampstand's own condition form is supported, with a path prefix", () => {
    const text = withConfig([
      ["  use_backend web_app1 if host_app1", "  use_backend web_app1 if { hdr(host),field(1,:),lower -m str api.lbtrial.test } { path_beg /v1 }"],
    ]);
    const a = run({ text });
    expect(routeOf(a, "api.lbtrial.test", "/v1")).toMatchObject({ backend: "web_app1", supported: true });
  });

  it("an ACL that names a path prefix is read as the route's prefix", () => {
    const text = withConfig([
      ["  use_backend web_app1 if host_app1", "  acl under_v2 path_beg /v2\n  use_backend web_app1 if host_app1 under_v2"],
    ]);
    const a = run({ text });
    expect(routeOf(a, "app1.lbtrial.test", "/v2")).toMatchObject({ supported: true, backend: "web_app1" });
    expect(a.routeDetails.get("app1.lbtrial.test /v2")?.pathPrefix).toBe("/v2");
  });

  it("a route in an HTTPS frontend is https, and redirectHttp when the HTTP frontend redirects", () => {
    const text = withConfig([
      ["  bind *:80\n", "  bind *:80\n  http-request redirect scheme https unless { ssl_fc }\n"],
      ["  default_backend web_default", "  default_backend web_default\n\nfrontend https-in\n  bind *:443 ssl crt /etc/haproxy/ssl/\n  acl host_app1 hdr(host) -i app1.lbtrial.test\n  use_backend web_app1 if host_app1"],
    ]);
    const a = run({ text });
    expect(a.routeDetails.get("app1.lbtrial.test ")).toEqual({
      domain: "app1.lbtrial.test",
      pathPrefix: "",
      backend: "web_app1",
      https: true,
      redirectHttp: true,
    });
  });

  it("a frontend that mixes HTTP and HTTPS binds makes its routes unsupported", () => {
    const text = withConfig([["  bind *:80\n", "  bind *:80\n  bind *:443 ssl crt /etc/haproxy/ssl/\n"]]);
    const a = run({ text });
    const row = routeOf(a, "app1.lbtrial.test");
    expect(row.supported).toBe(false);
    expect(row.reason).toContain("mixes HTTP and HTTPS");
  });
});

describe("nodes that differ or cannot be read", () => {
  it("a backend that differs between the nodes is unsupported, and so are its routes", () => {
    const other = START.replace(
      "backend web_app2\n    balance roundrobin\n    server web2 web2:8080 check",
      "backend web_app2\n    balance roundrobin\n    server web9 web9:8080 check",
    );
    const a = run({ text: START, others: [node("lb2", other)] });
    expect(backendOf(a, "web_app2").supported).toBe(false);
    expect(backendOf(a, "web_app2").reason).toContain("differs between the nodes");
    expect(backendOf(a, "web_app1").supported).toBe(true);
    expect(routeOf(a, "app2.lbtrial.test").supported).toBe(false);
    expect(routeOf(a, "app2.lbtrial.test").reason).toContain("web_app2");
  });

  it("a reordered global section is not a difference (order-free sections are compared as sets)", () => {
    const reordered = START.replace("    master-worker\n    stats socket", "    stats socket").replace("    maxconn    2000\n", "    master-worker\n    maxconn    2000\n");
    const a = run({ text: START, others: [node("lb2", reordered)] });
    expect(a.adoptable.backends.every((b) => b.supported)).toBe(true);
  });

  it("a reordered backend is a difference: backend sections are compared in file order", () => {
    const reordered = START.replace("    balance roundrobin\n    option httpchk GET /\n", "    option httpchk GET /\n    balance roundrobin\n");
    const a = run({ text: START, others: [node("lb2", reordered)] });
    expect(backendOf(a, "web_default").supported).toBe(false);
    expect(backendOf(a, "web_default").reason).toContain("differs between the nodes");
  });

  it("a node that cannot be read makes every object unsupported", () => {
    const a = run({
      readable: [node("lb1", START)],
      unreadable: [{ nodeId: "lb2", name: "lb2", message: "timed out" }],
    });
    expect(a.adoptable.backends.every((b) => !b.supported && (b.reason ?? "").includes("could not be read"))).toBe(true);
    expect(a.adoptable.routes.every((r) => !r.supported)).toBe(true);
  });

  it("marks what Lampstand already manages", () => {
    const a = run({ managedBackends: new Set(["web_app1"]), managedRoutes: new Set(["app2.lbtrial.test "]) });
    expect(backendOf(a, "web_app1").managed).toBe(true);
    expect(backendOf(a, "web_app2").managed).toBe(false);
    expect(routeOf(a, "app2.lbtrial.test").managed).toBe(true);
  });
});
