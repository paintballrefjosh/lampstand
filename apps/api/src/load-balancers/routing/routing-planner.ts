import { trimTrailingSlashes } from "@lampstand/shared";
import type { DpBackend, DpBind, DpHttpRule, DpSwitchingRule } from "../dataplane/types";
import { LB_CERT_DIR, compareRoutes, routeCondition } from "../shared/node-layout";
import type { LbChange } from "@lampstand/shared";
import {
  EXPECTED_BINDS,
  OUR_CERT,
  OUR_FRONTENDS,
  OUR_MAP,
  actualItems,
  backendBody,
  canonBackend,
  canonRule,
  canonServer,
  canonSwitch,
  change,
  digest,
  httpFrontendRules,
  httpsFrontendRules,
  itemKey,
  routeKey,
  routesOverlap,
  serverBody,
  storedCertName,
  switchRulesFor,
  withoutIndex,
  type DesiredRoute,
  type NodePlan,
  type NodeSnapshot,
  type DesiredBackend,
  type NodeTarget,
  type PlanInput,
  type PlanNodeInput,
  type PlanOutput,
  resolveRoute,
  type SnapshotAcl,
  type SnapshotBackend,
  type SnapshotFrontend,
} from "./routing-model";

/**
 * The planner (docs/load-balancers.md, section 5 and phase 2): desired state plus what each node holds gives the changes an
 * apply would make, the drift of managed objects, and the blockers that refuse an apply. It never contacts a node and never
 * changes anything; the same input always gives the same plan (its planId is a digest of the input).
 *
 * Rules that keep unmanaged configuration intact:
 *  - An object is managed when the database has it (backends, servers, routes) or when the last apply recorded it
 *    (`applied`). Anything else on a node is left exactly as it is.
 *  - A frontend list (HTTP request rules, backend switching rules) is rebuilt as: the managed rules in Lampstand's order,
 *    then the unmanaged rules in the order the node has them. Managed rules go first, so the challenge answer and the
 *    redirects come before any rule of the operator's.
 *  - A managed route that overlaps an unmanaged route, or an unmanaged backend with a managed name, is a blocker.
 */

const HTTP_PORT = 80;
const HTTPS_PORT = 443;

interface NodeResult {
  target: NodeTarget;
  changes: LbChange[];
  drift: LbChange[];
  blockers: string[];
}

export function planCluster(input: PlanInput): PlanOutput {
  const routes = [...input.routes].sort(compareRoutes);
  const blockers: string[] = [];
  if (input.nodes.length === 0) blockers.push("The cluster has no nodes.");
  const nodes: NodePlan[] = [];
  const targets: NodeTarget[] = [];
  for (const node of input.nodes) {
    if (!node.reachable || node.snapshot === null) {
      const error = node.error ?? "The node could not be read.";
      nodes.push({ nodeId: node.id, name: node.name, reachable: false, error, changes: [], drift: [] });
      blockers.push(`${node.name}: ${error}`);
      continue;
    }
    if (node.checkFailure !== null) blockers.push(`${node.name}: it failed its check (${node.checkFailure})`);
    const result = planNode(node, node.snapshot, input, routes, input.applied?.[node.id] ?? {});
    for (const b of result.blockers) blockers.push(`${node.name}: ${b}`);
    const changes = node.degraded !== "" ? [change("change", "node", "degraded", "resynced before the apply"), ...result.changes] : result.changes;
    nodes.push({ nodeId: node.id, name: node.name, reachable: true, error: null, changes, drift: result.drift });
    targets.push(result.target);
  }
  return { planId: planIdOf(input, routes), blockers, nodes, targets };
}

/** A digest of everything the plan was made from: desired state, each node's version and content, and the applied items. */
function planIdOf(input: PlanInput, routes: readonly DesiredRoute[]): string {
  const nodes = input.nodes.map((n: PlanNodeInput) => ({
    id: n.id,
    reachable: n.reachable,
    error: n.error,
    checkFailure: n.checkFailure,
    degraded: n.degraded !== "",
    version: n.configVersion,
    snapshot: n.snapshot,
    applied: input.applied?.[n.id] ?? null,
  }));
  return digest(JSON.stringify({ backends: input.backends, routes, nodes }));
}

/** The applied items that start with a prefix, with the prefix removed. */
function appliedSuffixes(applied: Record<string, string>, prefix: string): Set<string> {
  return new Set(Object.keys(applied).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
}

function planNode(node: PlanNodeInput, snap: NodeSnapshot, input: PlanInput, routes: readonly DesiredRoute[], applied: Record<string, string>): NodeResult {
  const blockers: string[] = [];
  const changes: LbChange[] = [];
  const items: Record<string, string> = {};
  const target: NodeTarget = {
    nodeId: node.id,
    name: node.name,
    mapMissing: !snap.maps.includes(OUR_MAP),
    certMissing: !snap.certs.some((c) => c === OUR_CERT || c === storedCertName(OUR_CERT)),
    frontends: [],
    backends: [],
    servers: [],
    httpRules: [],
    switchRules: [],
    items,
  };

  // 1. Storage. The ACME map comes first (the challenge rules read it), then the default certificate (the HTTPS bind needs one).
  items[itemKey.map(OUR_MAP)] = "1";
  items[itemKey.cert(OUR_CERT)] = "1";
  if (target.mapMissing) changes.push(change("add", `map ${OUR_MAP}`, null, "HTTP-01 token map"));
  if (target.certMissing) changes.push(change("add", `certificate ${OUR_CERT}`, null, "self-signed default"));

  // 2. Frontends: the one that binds :80 and the one that binds :443. One is created only when no frontend binds its port.
  const httpFe = chooseFrontend(snap, HTTP_PORT, false, blockers, target, changes);
  const httpsFe = chooseFrontend(snap, HTTPS_PORT, true, blockers, target, changes);
  if (httpFe === httpsFe) {
    blockers.push(`frontend ${httpFe} serves both port ${HTTP_PORT} and port ${HTTPS_PORT}; Lampstand needs a frontend for each`);
  }

  // 3. Request rules and switching rules, one complete list per frontend.
  const frontendOf = (name: string): SnapshotFrontend | undefined => snap.frontends.find((f) => f.name === name);
  const httpRoutes = routes;
  const httpsRoutes = routes.filter((r) => r.https);
  const httpRules = withoutOwnForwardedFor(httpFrontendRules(httpRoutes), frontendOf(httpFe)?.httpRules ?? [], appliedSuffixes(applied, itemKey.httpRule(httpFe, "")));
  const httpsRules = withoutOwnForwardedFor(httpsFrontendRules(httpsRoutes), frontendOf(httpsFe)?.httpRules ?? [], appliedSuffixes(applied, itemKey.httpRule(httpsFe, "")));
  for (const r of httpRules) items[itemKey.httpRule(httpFe, canonRule(r))] = "1";
  for (const r of httpsRules) items[itemKey.httpRule(httpsFe, canonRule(r))] = "1";
  for (const r of httpRoutes) items[itemKey.route(httpFe, routeKey(r))] = r.backend;
  for (const r of httpsRoutes) items[itemKey.route(httpsFe, routeKey(r))] = r.backend;

  const requestLists: [string, typeof httpRules][] = [
    [httpFe, httpRules],
    [httpsFe, httpsRules],
  ];
  const httpsBinds = (frontendOf(httpsFe)?.binds ?? []).filter((b) => Number(b.port) === 443 && b.ssl);
  if (httpsRoutes.length > 0 && httpsBinds.length > 0 && !httpsBinds.some((b) => sameFolder(b.ssl_certificate, LB_CERT_DIR))) {
    blockers.push(`frontend ${httpsFe} does not load certificates from ${LB_CERT_DIR} on port 443, so the certificates Lampstand uploads would not be served; point its bind at that folder first`);
  }
  if (httpFe !== httpsFe) {
    for (const [frontend, desired] of requestLists) {
      const rules = planHttpList(frontend, desired, frontendOf(frontend)?.httpRules ?? [], applied, changes);
      if (rules !== null) target.httpRules.push({ frontend, rules });
    }
    const switchHttp = planSwitchList(httpFe, switchRulesFor(httpRoutes), httpRoutes, frontendOf(httpFe)?.switchRules ?? [], applied, frontendOf(httpFe)?.acls ?? [], changes, blockers);
    if (switchHttp !== null) target.switchRules.push({ frontend: httpFe, rules: switchHttp });
    const switchHttps = planSwitchList(httpsFe, switchRulesFor(httpsRoutes), httpsRoutes, frontendOf(httpsFe)?.switchRules ?? [], applied, frontendOf(httpsFe)?.acls ?? [], changes, blockers);
    if (switchHttps !== null) target.switchRules.push({ frontend: httpsFe, rules: switchHttps });
  }

  // 4. Backends and their servers.
  planBackends(input, snap, applied, target, items, changes, blockers);

  // 5. Drift: what the last apply put here and the node no longer holds (a hand edit, or a loss after a restart).
  const actual = actualItems(snap);
  const drift: LbChange[] = [];
  for (const [key, value] of Object.entries(applied)) {
    if (actual[key] === value) continue;
    drift.push(change("change", key, value, actual[key] ?? null));
  }
  return { target, changes, drift, blockers };
}

function sameFolder(a: unknown, b: string): boolean {
  return typeof a === "string" && trimTrailingSlashes(a) === trimTrailingSlashes(b);
}

/** The frontend that binds the port: an existing one (its rules are added to it), else the one Lampstand creates. */
function chooseFrontend(snap: NodeSnapshot, port: number, tls: boolean, blockers: string[], target: NodeTarget, changes: LbChange[]): string {
  const ours = tls ? OUR_FRONTENDS.https : OUR_FRONTENDS.http;
  const bound = snap.frontends.filter((f) => f.binds.some((b) => Number(b.port) === port));
  if (bound.length > 1) {
    blockers.push(`port ${port} is bound by more than one frontend (${bound.map((f) => f.name).join(", ")}), so Lampstand cannot choose one`);
    return bound[0]!.name;
  }
  if (bound.length === 1) {
    const frontend = bound[0]!;
    if (tls && !frontend.binds.some((b) => Number(b.port) === port && b.ssl)) {
      blockers.push(`port ${port} is bound by frontend ${frontend.name} without TLS`);
    }
    return frontend.name;
  }
  if (snap.frontends.some((f) => f.name === ours)) {
    blockers.push(`frontend ${ours} exists without a port ${port} bind; Lampstand will not change it`);
    return ours;
  }
  const expected = tls ? EXPECTED_BINDS.https : EXPECTED_BINDS.http;
  target.frontends.push({ name: ours, binds: expected.map((b) => ({ ...b })) as DpBind[] });
  changes.push(change("add", `frontend ${ours}`, null, `binds port ${port}`));
  return ours;
}

const FORWARDED_FOR = "x-forwarded-for";

const headerOf = (r: DpHttpRule): string => String(r.hdr_name ?? "").toLowerCase();

/**
 * A frontend that already sends X-Forwarded-For on every request (a rule of the operator's own, without a condition) does not
 * get the managed one: the backend would be told the client's address twice. A rule with a condition leaves requests out, so
 * it does not count.
 */
function withoutOwnForwardedFor(desired: DpHttpRule[], current: DpHttpRule[], applied: ReadonlySet<string>): DpHttpRule[] {
  const ours = new Set(desired.map(canonRule));
  const theirs = current.some(
    (r) => !ours.has(canonRule(r)) && !applied.has(canonRule(r)) && (r.type === "add-header" || r.type === "set-header") && headerOf(r) === FORWARDED_FOR && !r.cond_test,
  );
  return theirs ? desired.filter((r) => headerOf(r) !== FORWARDED_FOR) : desired;
}

/**
 * The managed rules ahead of the unmanaged ones, except that a managed `set-header` goes right after the last unmanaged
 * `add-header` of the same header: there it replaces what that rule added, where in front of it the backend would get the
 * header twice (and some applications read "https, https" as not secure). A later `set-header` of the operator's still wins.
 */
function mergeHttpRules(desired: DpHttpRule[], unmanaged: DpHttpRule[]): DpHttpRule[] {
  const front: DpHttpRule[] = [];
  const after = new Map<number, DpHttpRule[]>();
  for (const rule of desired) {
    let last = -1;
    if (rule.type === "set-header") {
      unmanaged.forEach((u, i) => {
        if (u.type === "add-header" && headerOf(u) === headerOf(rule)) last = i;
      });
    }
    if (last < 0) front.push(rule);
    else after.set(last, [...(after.get(last) ?? []), rule]);
  }
  return [...front, ...unmanaged.flatMap((u, i) => [u, ...(after.get(i) ?? [])])];
}

/**
 * One HTTP request rule list: the managed rules (desired, and any the last apply recorded and no longer wants) and the
 * unmanaged rules in the node's order (`mergeHttpRules`). Returns the list to send, or null when the node already has it.
 */
function planHttpList(frontend: string, desired: DpHttpRule[], current: DpHttpRule[], applied: Record<string, string>, changes: LbChange[]): DpHttpRule[] | null {
  const desiredTexts = new Set(desired.map(canonRule));
  const appliedTexts = appliedSuffixes(applied, itemKey.httpRule(frontend, ""));
  const managed = new Set([...desiredTexts, ...appliedTexts]);
  const unmanaged = current.filter((r) => !managed.has(canonRule(r))).map(withoutIndex);
  const target = mergeHttpRules(desired, unmanaged);
  if (current.map(canonRule).join("\n") === target.map(canonRule).join("\n")) return null;

  const have = new Set(current.map(canonRule));
  let edits = 0;
  for (const r of desired) {
    if (!have.has(canonRule(r))) {
      changes.push(change("add", `rule on ${frontend}`, null, canonRule(r)));
      edits++;
    }
  }
  for (const r of current) {
    const text = canonRule(r);
    if (appliedTexts.has(text) && !desiredTexts.has(text)) {
      changes.push(change("remove", `rule on ${frontend}`, text, null));
      edits++;
    }
  }
  if (edits === 0) changes.push(change("change", `rule order on ${frontend}`, null, null));
  return target;
}

/**
 * One backend switching rule list. A rule whose route the last apply recorded is managed. A rule on the same route as a
 * desired row, pointing at the same backend, is adopted: it is replaced by the canonical rule and shown as a change. On a
 * different backend it is a blocker. Any other parseable route that overlaps a desired one is a blocker; unparseable rules
 * are unmanaged and never judged.
 */
function planSwitchList(
  frontend: string,
  desired: DpSwitchingRule[],
  desiredRoutes: readonly DesiredRoute[],
  current: DpSwitchingRule[],
  applied: Record<string, string>,
  acls: readonly SnapshotAcl[],
  changes: LbChange[],
  blockers: string[],
): DpSwitchingRule[] | null {
  const appliedKeys = appliedSuffixes(applied, itemKey.route(frontend, ""));
  const desiredByKey = new Map(desiredRoutes.map((d) => [routeKey(d), d]));
  const unmanaged: DpSwitchingRule[] = [];
  const managedByKey = new Map<string, DpSwitchingRule>();
  const adopted = new Map<string, DpSwitchingRule>();
  for (const r of current) {
    const parsed = resolveRoute(r, acls);
    if (parsed) {
      const key = routeKey(parsed);
      if (appliedKeys.has(key)) {
        managedByKey.set(key, r);
        continue;
      }
      const want = desiredByKey.get(key);
      if (want) {
        if (String(r.name) === want.backend) {
          adopted.set(key, r);
          continue;
        }
        blockers.push(
          `route ${want.domain}${want.pathPrefix} already exists on frontend ${frontend} for backend ${String(r.name)}, not ${want.backend}; change that one first`,
        );
      }
      for (const d of desiredRoutes) {
        if (routeKey(d) !== key && routesOverlap(d, parsed)) {
          blockers.push(
            `route ${d.domain}${d.pathPrefix} overlaps the existing route ${parsed.domain}${parsed.pathPrefix} on frontend ${frontend} (backend ${String(r.name)}); change that one first`,
          );
        }
      }
    }
    unmanaged.push(withoutIndex(r));
  }
  const target = [...desired.map(withoutIndex), ...unmanaged];
  if (current.map(canonSwitch).join("\n") === target.map(canonSwitch).join("\n")) return null;

  let edits = 0;
  const desiredKeys = new Set<string>();
  for (const d of desiredRoutes) {
    const key = routeKey(d);
    desiredKeys.add(key);
    const label = `route ${d.domain}${d.pathPrefix} on ${frontend}`;
    const adoptedRule = adopted.get(key);
    if (adoptedRule) {
      const canonical = canonSwitch({ cond_test: routeCondition(d), name: d.backend });
      if (canonSwitch(adoptedRule) !== canonical) {
        changes.push(change("change", label, `existing rule for backend ${String(adoptedRule.name)}`, `canonical rule for ${d.backend}`));
        edits++;
      }
      continue;
    }
    const existing = managedByKey.get(key);
    if (!existing) {
      changes.push(change("add", label, null, d.backend));
      edits++;
    } else if (String(existing.name) !== d.backend) {
      changes.push(change("change", label, String(existing.name), d.backend));
      edits++;
    }
  }
  for (const [key, r] of managedByKey) {
    if (desiredKeys.has(key)) continue;
    changes.push(change("remove", `route ${key.replaceAll("|", "")} on ${frontend}`, String(r.name), null));
    edits++;
  }
  if (edits === 0) changes.push(change("change", `routing order on ${frontend}`, null, null));
  return target;
}

/** The node's backend and servers equal the row's (an adopted backend). */
function sameBackend(existing: SnapshotBackend, body: DpBackend, b: DesiredBackend): boolean {
  if (canonBackend(existing.backend) !== canonBackend(body)) return false;
  if (existing.servers.length !== b.servers.length) return false;
  return b.servers.every((s) => {
    const cur = existing.servers.find((x) => x.name === s.name);
    return cur !== undefined && canonServer(cur) === canonServer(serverBody(s, b));
  });
}

function planBackends(input: PlanInput, snap: NodeSnapshot, applied: Record<string, string>, target: NodeTarget, items: Record<string, string>, changes: LbChange[], blockers: string[]): void {
  const current = new Map(snap.backends.map((b) => [b.name, b]));
  const desiredNames = new Set(input.backends.map((b) => b.name));
  for (const b of input.backends) {
    const body = backendBody(b);
    items[itemKey.backend(b.name)] = canonBackend(body);
    for (const s of b.servers) items[itemKey.server(b.name, s.name)] = canonServer(serverBody(s, b));
    const existing = current.get(b.name);
    const managed = applied[itemKey.backend(b.name)] !== undefined;
    if (existing && !managed) {
      // Adopted: the node already has the backend as the row says. Nothing to change, nothing to block.
      if (sameBackend(existing, body, b)) continue;
      blockers.push(`backend ${b.name} already exists on this node with other settings and is not managed by Lampstand; rename or remove it first`);
      continue;
    }
    if (!existing) {
      target.backends.push({ name: b.name, action: "create", body });
      changes.push(change("add", `backend ${b.name}`, null, `${b.servers.length} server(s), balance ${b.balance}`));
      for (const s of b.servers) {
        target.servers.push({ backend: b.name, name: s.name, action: "create", body: serverBody(s, b) });
        changes.push(change("add", `server ${b.name}/${s.name}`, null, `${s.address}:${s.port}`));
      }
      continue;
    }
    if (canonBackend(existing.backend) !== canonBackend(body)) {
      target.backends.push({ name: b.name, action: "replace", body });
      changes.push(change("change", `backend ${b.name}`, canonBackend(existing.backend), canonBackend(body)));
    }
    const curServers = new Map(existing.servers.map((s) => [s.name, s]));
    for (const s of b.servers) {
      const sBody = serverBody(s, b);
      const cur = curServers.get(s.name);
      if (!cur) {
        target.servers.push({ backend: b.name, name: s.name, action: "create", body: sBody });
        changes.push(change("add", `server ${b.name}/${s.name}`, null, `${s.address}:${s.port}`));
      } else if (canonServer(cur) !== canonServer(sBody)) {
        target.servers.push({ backend: b.name, name: s.name, action: "replace", body: sBody });
        changes.push(change("change", `server ${b.name}/${s.name}`, canonServer(cur), canonServer(sBody)));
      }
    }
    for (const cur of existing.servers) {
      if (b.servers.some((s) => s.name === cur.name)) continue;
      target.servers.push({ backend: b.name, name: cur.name, action: "delete", body: null });
      changes.push(change("remove", `server ${b.name}/${cur.name}`, canonServer(cur), null));
    }
  }
  // Managed backends no longer desired: removed with their servers, which are not listed on their own.
  for (const key of Object.keys(applied)) {
    if (!key.startsWith("backend ")) continue;
    const name = key.slice("backend ".length);
    if (desiredNames.has(name) || !current.has(name)) continue;
    target.backends.push({ name, action: "delete", body: null });
    changes.push(change("remove", `backend ${name}`, applied[key] ?? null, null));
  }
}
