import { X509Certificate, createPrivateKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateDefaultCertPem } from "../src/load-balancers/routing/default-cert";
import { certificateCovers, desiredRoutes, endpointNotes, type CertificateRow, type EndpointRow } from "../src/load-balancers/routing/routing-desired";
import { planCluster } from "../src/load-balancers/routing/routing-planner";
import { OUR_CERT, OUR_MAP, canonRule, itemKey, storedCertName, type DesiredBackend, type DesiredRoute, type NodeSnapshot, type NodeTarget, type PlanInput, type PlanNodeInput } from "../src/load-balancers/routing/routing-model";
import type { DpBackend, DpHttpRule, DpServer, DpSwitchingRule } from "../src/load-balancers/dataplane/types";

/**
 * The planner against snapshots built by hand, the way a real trial node looks after its own starting configuration
 * (docs/load-balancers-trial.md, d: the brownfield case). Each target is also run against a simulated node: a second plan
 * from the result must be empty (an apply is idempotent). The live API is covered by load-balancers-routing.harness.test.ts.
 */

const CHALLENGE_TEST = "{ path_beg /.well-known/acme-challenge/ }";

/** The brownfield node: an existing frontend `http-in` on port 80 with unmanaged ACL routing and an unmanaged rule. */
function brownfield(): NodeSnapshot {
  const unmanagedRule: DpHttpRule = { type: "redirect", cond: "if", cond_test: "{ path_beg /legacy }", redir_type: "location", redir_value: "/new", redir_code: 302 };
  const unmanagedSwitch: DpSwitchingRule[] = [
    { cond: "if", cond_test: "host_app1", name: "web_app1" },
    { cond: "if", cond_test: "host_app2", name: "web_app2" },
  ];
  const server = (name: string, address: string): DpServer => ({ name, address, port: 8080, check: "enabled", weight: 1, backup: "disabled" });
  return {
    version: 5,
    frontends: [
      {
        name: "http-in",
        binds: [{ name: "http", address: "*", port: 80, ssl: false }],
        httpRules: [unmanagedRule],
        switchRules: unmanagedSwitch,
      },
    ],
    backends: [
      { name: "web_default", backend: { name: "web_default", balance: { algorithm: "roundrobin" } }, servers: [server("web1", "10.0.0.31"), server("web2", "10.0.0.32")] },
      { name: "web_app1", backend: { name: "web_app1", balance: { algorithm: "roundrobin" } }, servers: [server("web1", "10.0.0.31")] },
      { name: "web_app2", backend: { name: "web_app2", balance: { algorithm: "roundrobin" } }, servers: [server("web2", "10.0.0.32")] },
    ],
    maps: [],
    certs: [],
  };
}

const appBackend: DesiredBackend = {
  name: "app",
  balance: "roundrobin",
  healthCheck: { type: "tcp", path: "/", expectStatus: null, intervalSec: 5 },
  tls: { enabled: false, verify: true },
  servers: [{ name: "app1", address: "10.0.0.41", port: 8080, weight: 100, backup: false }],
};

function node(snapshot: NodeSnapshot | null, extra: Partial<PlanNodeInput> = {}): PlanNodeInput {
  return {
    id: "lb1",
    name: "lb1",
    reachable: snapshot !== null,
    error: snapshot === null ? "unreachable" : null,
    checkFailure: null,
    degraded: "",
    configVersion: snapshot?.version ?? null,
    snapshot,
    ...extra,
  };
}

function input(snapshot: NodeSnapshot, routes: DesiredRoute[], backends: DesiredBackend[] = [appBackend], applied: PlanInput["applied"] = null): PlanInput {
  return { backends, routes, applied, nodes: [node(snapshot)] };
}

const appRoute: DesiredRoute = { endpointId: "e1", domain: "app.example.org", pathPrefix: "", backend: "app", https: false, redirect: false, note: null };

/** The real node keeps httpchk_params only on a backend that also sets adv_check. */
function stored(body: DpBackend): DpBackend {
  if (body["adv_check"] === "httpchk") return body;
  const { httpchk_params: _dropped, ...rest } = body;
  return rest as DpBackend;
}

/** What an apply does to a node, for the simulated node (no reload). */
function applyTarget(snap: NodeSnapshot, t: NodeTarget): NodeSnapshot {
  const maps = t.mapMissing ? [...snap.maps, OUR_MAP] : [...snap.maps];
  const certs = t.certMissing ? [...snap.certs, OUR_CERT] : [...snap.certs];
  const frontends = snap.frontends.map((f) => ({ ...f, binds: [...f.binds], httpRules: [...f.httpRules], switchRules: [...f.switchRules] }));
  for (const f of t.frontends) frontends.push({ name: f.name, binds: f.binds, httpRules: [], switchRules: [] });
  let backends = snap.backends.map((b) => ({ name: b.name, backend: b.backend, servers: [...b.servers] }));
  for (const b of t.backends) {
    if (b.action === "create" && b.body) backends.push({ name: b.name, backend: stored(b.body), servers: [] });
    if (b.action === "replace" && b.body) backends = backends.map((x) => (x.name === b.name ? { ...x, backend: stored(b.body!) } : x));
    if (b.action === "delete") backends = backends.filter((x) => x.name !== b.name);
  }
  for (const s of t.servers) {
    const be = backends.find((x) => x.name === s.backend)!;
    if (s.action === "delete") be.servers = be.servers.filter((x) => x.name !== s.name);
    else {
      be.servers = be.servers.filter((x) => x.name !== s.name).concat(s.body!);
    }
  }
  for (const r of t.httpRules) frontends.find((f) => f.name === r.frontend)!.httpRules = r.rules;
  for (const r of t.switchRules) frontends.find((f) => f.name === r.frontend)!.switchRules = r.rules;
  return { version: snap.version + 1, frontends, backends, maps, certs };
}

describe("planner: brownfield first apply", () => {
  it("adds managed rules to the existing port-80 frontend and keeps its unmanaged rules in order", () => {
    const plan = planCluster(input(brownfield(), [appRoute]));
    expect(plan.blockers).toEqual([]);
    const target = plan.targets[0]!;
    // Storage and the HTTPS frontend are created; the HTTP frontend is the existing http-in, never a new one.
    expect(target.mapMissing).toBe(true);
    expect(target.certMissing).toBe(true);
    expect(target.frontends.map((f) => f.name)).toEqual(["lampstand_https"]);
    const http = target.httpRules.find((r) => r.frontend === "http-in")!;
    const types = http.rules.map((r) => r.type);
    // Challenge answers first, then the forwarded headers, then the operator's own redirect, kept as it was.
    expect(http.rules[0]!.cond_test).toContain(CHALLENGE_TEST);
    expect(http.rules[1]!.return_status_code).toBe(404);
    expect(types.slice(-1)).toEqual(["redirect"]);
    expect(http.rules[http.rules.length - 1]).toEqual({ type: "redirect", cond: "if", cond_test: "{ path_beg /legacy }", redir_type: "location", redir_value: "/new", redir_code: 302 });
    const switches = target.switchRules.find((r) => r.frontend === "http-in")!.rules;
    expect(switches[0]).toEqual({ cond: "if", cond_test: "{ hdr(host),field(1,:),lower -m str app.example.org }", name: "app" });
    expect(switches.slice(1).map((r) => r.name)).toEqual(["web_app1", "web_app2"]);
    expect(plan.nodes[0]!.changes.map((c) => c.object)).toEqual(expect.arrayContaining(["map lampstand_acme.map", "frontend lampstand_https", "backend app"]));
  });

  it("is idempotent: a second plan on the simulated result has no changes and no drift", () => {
    const first = planCluster(input(brownfield(), [appRoute]));
    const target = first.targets[0]!;
    const after = applyTarget(brownfield(), target);
    const applied = { lb1: target.items };
    const second = planCluster({ backends: [appBackend], routes: [appRoute], applied, nodes: [node(after)] });
    expect(second.blockers).toEqual([]);
    expect(second.nodes[0]!.changes).toEqual([]);
    expect(second.nodes[0]!.drift).toEqual([]);
    expect(second.targets[0]!.httpRules).toEqual([]);
    expect(second.targets[0]!.switchRules).toEqual([]);
    expect(second.targets[0]!.backends).toEqual([]);
    expect(second.targets[0]!.mapMissing).toBe(false);
    expect(second.targets[0]!.certMissing).toBe(false);
  });

  it("delete removes only the managed route, backend and servers; unmanaged rules and backends stay", () => {
    const first = planCluster(input(brownfield(), [appRoute]));
    const after = applyTarget(brownfield(), first.targets[0]!);
    const applied = { lb1: first.targets[0]!.items };
    const removed = planCluster({ backends: [], routes: [], applied, nodes: [node(after)] });
    expect(removed.blockers).toEqual([]);
    const target = removed.targets[0]!;
    const final = applyTarget(after, target);
    expect(final.backends.map((b) => b.name)).toEqual(["web_default", "web_app1", "web_app2"]);
    const http = final.frontends.find((f) => f.name === "http-in")!;
    expect(http.switchRules.map((r) => r.name)).toEqual(["web_app1", "web_app2"]);
    expect(http.httpRules.some((r) => r.cond_test === "{ path_beg /legacy }")).toBe(true);
    // And the removal is itself idempotent.
    const again = planCluster({ backends: [], routes: [], applied: {}, nodes: [node(final)] });
    expect(again.nodes[0]!.changes.filter((c) => c.object.startsWith("backend") || c.object.startsWith("route"))).toEqual([]);
  });
});

describe("planner: HTTP health check", () => {
  it("sends a check the node keeps, so the plan after the apply is empty", () => {
    const backend: DesiredBackend = { ...appBackend, healthCheck: { type: "http", path: "/health", expectStatus: null, intervalSec: 5 } };
    const first = planCluster(input(brownfield(), [appRoute], [backend]));
    expect(first.targets[0]!.backends[0]!.body).toMatchObject({ adv_check: "httpchk", httpchk_params: { method: "GET", uri: "/health", version: "HTTP/1.0" } });
    const after = applyTarget(brownfield(), first.targets[0]!);
    const second = planCluster(input(after, [appRoute], [backend], { lb1: first.targets[0]!.items }));
    expect(second.targets[0]!.backends).toEqual([]);
  });
});

describe("planner: blockers", () => {
  it("refuses a managed backend whose name an unmanaged backend already holds", () => {
    const snap = brownfield();
    const plan = planCluster(input(snap, [{ ...appRoute, backend: "web_app1" }], [{ ...appBackend, name: "web_app1" }]));
    expect(plan.blockers.join(" ")).toMatch(/backend web_app1 already exists on this node with other settings and is not managed/);
  });

  it("refuses a managed route that overlaps an unmanaged route", () => {
    const snap = brownfield();
    snap.frontends[0]!.switchRules = [{ cond: "if", cond_test: "{ hdr(host),field(1,:),lower -m end .example.org }", name: "web_default" }];
    const plan = planCluster(input(snap, [appRoute]));
    expect(plan.blockers.join(" ")).toMatch(/app\.example\.org overlaps the existing route \*\.example\.org/);
  });

  it("refuses when two frontends bind port 80", () => {
    const snap = brownfield();
    snap.frontends.push({ name: "second", binds: [{ name: "http", address: "*", port: 80 }], httpRules: [], switchRules: [] });
    const plan = planCluster(input(snap, [appRoute]));
    expect(plan.blockers.join(" ")).toMatch(/port 80 is bound by more than one frontend/);
  });

  it("reports an unreachable node and gives it no target", () => {
    const plan = planCluster({ backends: [appBackend], routes: [appRoute], applied: null, nodes: [node(null, { error: "timeout" })] });
    expect(plan.blockers).toEqual(["lb1: timeout"]);
    expect(plan.targets).toEqual([]);
    expect(plan.nodes[0]!.reachable).toBe(false);
  });

  it("refuses when the last check failed", () => {
    const plan = planCluster({ backends: [appBackend], routes: [appRoute], applied: null, nodes: [node(brownfield(), { checkFailure: "wrong password" })] });
    expect(plan.blockers.join(" ")).toMatch(/failed its check \(wrong password\)/);
  });

  it("refuses a frontend that binds 443 without TLS", () => {
    const snap = brownfield();
    snap.frontends[0]!.binds.push({ name: "tls", address: "*", port: 443, ssl: false });
    const plan = planCluster(input(snap, [appRoute]));
    expect(plan.blockers.join(" ")).toMatch(/port 443 is bound by frontend http-in without TLS/);
  });
});

describe("planner: drift and applied state", () => {
  it("reports a managed server edited on the node, and does not change it silently", () => {
    const first = planCluster(input(brownfield(), [appRoute]));
    const after = applyTarget(brownfield(), first.targets[0]!);
    const server = after.backends.find((b) => b.name === "app")!.servers[0]!;
    server.address = "10.9.9.9";
    const plan = planCluster({ backends: [appBackend], routes: [appRoute], applied: { lb1: first.targets[0]!.items }, nodes: [node(after)] });
    expect(plan.nodes[0]!.drift.map((d) => d.object)).toEqual(["server app/app1"]);
    expect(plan.nodes[0]!.changes.map((c) => c.object)).toEqual(["server app/app1"]);
  });

  it("reports a managed route the node no longer holds", () => {
    const first = planCluster(input(brownfield(), [appRoute]));
    const after = applyTarget(brownfield(), first.targets[0]!);
    after.frontends[0]!.switchRules = after.frontends[0]!.switchRules.filter((r) => r.name !== "app");
    const plan = planCluster({ backends: [appBackend], routes: [appRoute], applied: { lb1: first.targets[0]!.items }, nodes: [node(after)] });
    expect(plan.nodes[0]!.drift.map((d) => d.object)).toContain("route http-in app.example.org|");
  });
});

describe("planner: HTTPS and redirects", () => {
  const https = (cert: CertificateRow[]): DesiredRoute[] =>
    desiredRoutes([{ id: "e1", domain: "app.example.org", pathPrefix: "", backendName: "app", https: true, redirectHttp: true, certificateId: "c1" } satisfies EndpointRow], cert);

  it("routes over HTTPS and redirects only when the certificate is issued and on every node", () => {
    const routes = https([{ id: "c1", names: ["app.example.org"], status: "issued", deployedEverywhere: true }]);
    expect(routes[0]!.https && routes[0]!.redirect).toBe(true);
    const plan = planCluster(input(brownfield(), routes));
    const target = plan.targets[0]!;
    const redirect = target.httpRules.find((r) => r.frontend === "http-in")!.rules.find((r) => r.type === "redirect" && / -m str app\.example\.org /.test(String(r.cond_test)))!;
    expect(redirect.cond_test).toBe("{ hdr(host),field(1,:),lower -m str app.example.org } !{ path_beg /.well-known/acme-challenge/ }");
    const httpsRoutes = target.switchRules.find((r) => r.frontend === "lampstand_https");
    expect(httpsRoutes?.rules[0]?.name).toBe("app");
  });

  it("stays HTTP-only with a note when the certificate is not issued or not deployed everywhere", () => {
    const pending = https([{ id: "c1", names: ["app.example.org"], status: "pending", deployedEverywhere: false }]);
    expect(pending[0]!.https).toBe(false);
    expect(pending[0]!.redirect).toBe(false);
    expect(pending[0]!.note).toBe("HTTPS is off: the certificate is pending; HTTP is not redirected to HTTPS until HTTPS is on");
    const notEverywhere = https([{ id: "c1", names: ["app.example.org"], status: "issued", deployedEverywhere: false }]);
    expect(notEverywhere[0]!.note).toMatch(/not on every node yet/);
    const plan = planCluster(input(brownfield(), pending));
    expect(plan.targets[0]!.switchRules.find((r) => r.frontend === "lampstand_https")).toBeUndefined();
  });

  it("blocks an HTTPS frontend that loads certificates from another folder", () => {
    const routes = https([{ id: "c1", names: ["app.example.org"], status: "issued", deployedEverywhere: true }]);
    const withTls = (folder: string): NodeSnapshot => {
      const snap = brownfield();
      snap.frontends.push({ name: "https-in", binds: [{ name: "tls", address: "*", port: 443, ssl: true, ssl_certificate: folder }], httpRules: [], switchRules: [] });
      return snap;
    };
    expect(planCluster(input(withTls("/etc/haproxy/certs/site.pem"), routes)).blockers.join()).toMatch(/does not load certificates from \/etc\/haproxy\/ssl\//);
    expect(planCluster(input(withTls("/etc/haproxy/ssl"), routes)).blockers).toEqual([]);
    // Nothing needs a certificate: the node's own HTTPS setup is left alone.
    expect(planCluster(input(withTls("/etc/haproxy/certs/site.pem"), [appRoute])).blockers).toEqual([]);
  });

  it("covers a name with an exact or single-label wildcard only", () => {
    expect(certificateCovers(["*.example.org"], "app.example.org")).toBe(true);
    expect(certificateCovers(["*.example.org"], "a.b.example.org")).toBe(false);
    expect(certificateCovers(["*.example.org"], "example.org")).toBe(false);
    expect(certificateCovers(["*.example.org"], "*.example.org")).toBe(true);
    expect(certificateCovers(["*.example.org", "app.example.org"], "app.example.org")).toBe(true);
  });
});

describe("default certificate and stored names", () => {
  it("generates a certificate whose key matches and whose name is the default", () => {
    const pem = generateDefaultCertPem(new Date("2026-11-30T00:00:00Z"));
    const cert = new X509Certificate(pem);
    expect(cert.subject).toContain("CN=lampstand-default");
    expect(cert.checkPrivateKey(loadKey(pem))).toBe(true);
    expect(new Date(cert.validTo).getUTCFullYear()).toBeGreaterThan(2030);
    expect(pem.indexOf("BEGIN CERTIFICATE")).toBeLessThan(pem.indexOf("PRIVATE KEY"));
  });

  it("names a stored certificate as the API does", () => {
    expect(storedCertName("000-lampstand-default.pem")).toBe("000-lampstand-default.pem");
    expect(storedCertName("http01.lbtrial.test.pem")).toBe("http01_lbtrial_test.pem");
  });
});

function loadKey(pem: string) {
  // The key is the PKCS8 block after the certificate: X509Certificate.checkPrivateKey needs a KeyObject.
  return createPrivateKey(pem.slice(pem.indexOf("-----BEGIN PRIVATE KEY-----")));
}

describe("planner: adoption of hand-written rules and backends", () => {
  /** The trial's starting configuration with the named-ACL rules and the backends as the rows describe them. */
  function handWritten(): NodeSnapshot {
    const snap = brownfield();
    snap.frontends[0]!.acls = [
      { name: "host_app1", criteria: "hdr(host) -i app1.example.org" },
      { name: "host_app2", criteria: "hdr(host) -i app2.example.org" },
    ];
    snap.backends[1] = { name: "web_app1", backend: { name: "web_app1", balance: { algorithm: "roundrobin" } }, servers: [{ name: "web1", address: "web1", port: 8080, check: "enabled" }] };
    return snap;
  }
  const adoptApp1: DesiredBackend = { ...appBackend, name: "web_app1", servers: [{ name: "web1", address: "web1", port: 8080, weight: 1, backup: false }] };
  const routeApp1: DesiredRoute = { endpointId: "e1", domain: "app1.example.org", pathPrefix: "", backend: "web_app1", https: false, redirect: false, note: null };

  it("adopts a named-ACL rule and a backend that equal the rows: the rule is a change, the backend is not", () => {
    const plan = planCluster({ backends: [adoptApp1], routes: [routeApp1], applied: null, nodes: [node(handWritten())] });
    expect(plan.blockers).toEqual([]);
    const objects = plan.nodes[0]!.changes.map((c) => c.object);
    expect(objects).toContain("route app1.example.org on http-in");
    expect(objects.some((o) => o.includes("backend web_app1") || o.includes("server web_app1"))).toBe(false);
    const rules = plan.targets[0]!.switchRules.find((r) => r.frontend === "http-in")!.rules;
    expect(rules[0]).toEqual({ cond: "if", cond_test: "{ hdr(host),field(1,:),lower -m str app1.example.org }", name: "web_app1" });
    expect(rules.some((r) => r.cond_test === "host_app1")).toBe(false);
  });

  it("is idempotent after adoption: the adopted state plans as no change", () => {
    const first = planCluster({ backends: [adoptApp1], routes: [routeApp1], applied: null, nodes: [node(handWritten())] });
    const after = applyTarget(handWritten(), first.targets[0]!);
    const second = planCluster({ backends: [adoptApp1], routes: [routeApp1], applied: { lb1: first.targets[0]!.items }, nodes: [node(after)] });
    expect(second.blockers).toEqual([]);
    expect(second.nodes[0]!.changes).toEqual([]);
    expect(second.nodes[0]!.drift).toEqual([]);
  });

  it("an adopted route with a different backend is a blocker, never a silent takeover", () => {
    const other: DesiredRoute = { ...routeApp1, backend: "app" };
    const plan = planCluster({ backends: [appBackend], routes: [other], applied: null, nodes: [node(handWritten())] });
    expect(plan.blockers.join(" ")).toMatch(/app1\.example\.org already exists on frontend http-in for backend web_app1, not app/);
  });

  it("an unmanaged backend whose servers differ is a blocker", () => {
    const snap = handWritten();
    snap.backends[1]!.servers = [{ name: "web1", address: "10.0.0.99", port: 8080, check: "enabled" }];
    const plan = planCluster({ backends: [adoptApp1], routes: [routeApp1], applied: null, nodes: [node(snap)] });
    expect(plan.blockers.join(" ")).toMatch(/backend web_app1 already exists on this node with other settings/);
  });
});

describe("planner: forwarded headers the operator already sends", () => {
  const ownProto: DpHttpRule = { type: "add-header", cond: "if", cond_test: "{ ssl_fc }", hdr_name: "X-Forwarded-Proto", hdr_format: "https" };
  const ownFor: DpHttpRule = { type: "add-header", hdr_name: "x-forwarded-for", hdr_format: "%[src]" };
  const deny: DpHttpRule = { type: "deny", cond: "if", cond_test: "abuser" };

  const tlsRoute: DesiredRoute = { ...appRoute, https: true };
  const withHttps = (rules: DpHttpRule[]): NodeSnapshot => {
    const snap = brownfield();
    snap.frontends.push({ name: "https-in", binds: [{ name: "tls", address: "*", port: 443, ssl: true, ssl_certificate: "/etc/haproxy/ssl/" }], httpRules: rules, switchRules: [] });
    return snap;
  };
  const named = (rules: DpHttpRule[]) => rules.map((r) => `${r.type} ${String(r.hdr_name ?? "")}`.trim());
  const httpsOf = (t: NodeTarget) => t.httpRules.find((r) => r.frontend === "https-in")!.rules;

  it("sets X-Forwarded-Proto after the operator's add-header, so the backend gets it once", () => {
    const plan = planCluster(input(withHttps([ownProto, deny]), [tlsRoute]));
    expect(named(httpsOf(plan.targets[0]!))).toEqual(["add-header X-Forwarded-For", "add-header X-Forwarded-Proto", "set-header X-Forwarded-Proto", "deny"]);
  });

  it("moves a rule an earlier apply put in front, and is then idempotent", () => {
    const before = planCluster(input(withHttps([]), [tlsRoute]));
    const ours = httpsOf(before.targets[0]!);
    const node1 = withHttps([...ours, ownProto, deny]);
    const moved = planCluster(input(node1, [tlsRoute], [appBackend], { lb1: before.targets[0]!.items }));
    expect(moved.nodes[0]!.changes.map((c) => c.object)).toContain("rule order on https-in");
    const after = applyTarget(node1, moved.targets[0]!);
    const again = planCluster(input(after, [tlsRoute], [appBackend], { lb1: moved.targets[0]!.items }));
    expect(again.targets[0]!.httpRules).toEqual([]);
    expect(again.nodes[0]!.drift).toEqual([]);
  });

  it("adds no X-Forwarded-For where the operator sends it on every request, and removes the one it added before", () => {
    const before = planCluster(input(withHttps([]), [tlsRoute]));
    const node1 = withHttps([...httpsOf(before.targets[0]!), ownFor]);
    const plan = planCluster(input(node1, [tlsRoute], [appBackend], { lb1: before.targets[0]!.items }));
    expect(named(httpsOf(plan.targets[0]!))).toEqual(["set-header X-Forwarded-Proto", "add-header x-forwarded-for"]);
    const again = planCluster(input(applyTarget(node1, plan.targets[0]!), [tlsRoute], [appBackend], { lb1: plan.targets[0]!.items }));
    expect(again.targets[0]!.httpRules).toEqual([]);
    expect(again.nodes[0]!.drift).toEqual([]);
  });

  it("keeps X-Forwarded-For when the operator's own rule has a condition", () => {
    const plan = planCluster(input(withHttps([{ ...ownFor, cond: "if", cond_test: "{ path_beg /api }" }]), [tlsRoute]));
    expect(named(httpsOf(plan.targets[0]!))).toContain("add-header X-Forwarded-For");
  });

  it("adds the headers for managed routes only, once for a route inside another", () => {
    const routes: DesiredRoute[] = [tlsRoute, { ...tlsRoute, endpointId: "e2", pathPrefix: "/api" }];
    const rules = httpsOf(planCluster(input(withHttps([]), routes)).targets[0]!);
    expect(rules.map((r) => r.cond_test)).toEqual(Array(2).fill("{ hdr(host),field(1,:),lower -m str app.example.org }"));
  });

  it("replaces the rules that applied to every request", () => {
    const old: DpHttpRule[] = [
      { type: "set-header", cond: "if", cond_test: "{ always_true }", hdr_name: "X-Forwarded-Proto", hdr_format: "https" },
      { type: "add-header", cond: "if", cond_test: "{ always_true }", hdr_name: "X-Forwarded-For", hdr_format: "%[src]" },
    ];
    const applied = { lb1: Object.fromEntries(old.map((r) => [itemKey.httpRule("https-in", canonRule(r)), "1"])) };
    const rules = httpsOf(planCluster(input(withHttps([...old, ownProto, deny]), [tlsRoute], [appBackend], applied)).targets[0]!);
    expect(rules.some((r) => r.cond_test === "{ always_true }")).toBe(false);
    expect(named(rules)).toEqual(["add-header X-Forwarded-For", "add-header X-Forwarded-Proto", "set-header X-Forwarded-Proto", "deny"]);
  });
});

describe("planner: an adopted backend without a balance line", () => {
  it("matches its row, which says roundrobin", () => {
    const snap = brownfield();
    snap.backends.push({ name: "app", backend: { name: "app" }, servers: [{ name: "app1", address: "10.0.0.41", port: 8080, check: "enabled", weight: 100 }] });
    const plan = planCluster(input(snap, []));
    expect(plan.blockers).toEqual([]);
    expect(plan.targets[0]!.backends).toEqual([]);
  });
});

describe("an endpoint with further names", () => {
  const row: EndpointRow = { id: "e1", domain: "example.org", aliases: ["www.example.org"], pathPrefix: "", backendName: "app", https: true, redirectHttp: true, certificateId: "c1" };
  const cert = (names: string[]): CertificateRow => ({ id: "c1", names, status: "issued", deployedEverywhere: true });

  it("has one route per name", () => {
    const routes = desiredRoutes([row], [cert(["example.org", "www.example.org"])]);
    expect(routes.map((r) => [r.domain, r.backend, r.https, r.redirect])).toEqual([
      ["example.org", "app", true, true],
      ["www.example.org", "app", true, true],
    ]);
    expect(endpointNotes(routes).get("e1")).toBeNull();
  });

  it("says which name its certificate leaves out, and keeps HTTPS for the others", () => {
    const routes = desiredRoutes([row], [cert(["example.org"])]);
    expect(routes.map((r) => r.https)).toEqual([true, false]);
    expect(endpointNotes(routes).get("e1")).toMatch(/^www\.example\.org: HTTPS is off/);
  });
});
