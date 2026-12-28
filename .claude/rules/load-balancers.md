---
paths:
  - "apps/api/src/load-balancers/**"
  - "apps/web/src/app/load-balancers/**"
  - "apps/web/src/app/api/load-balancers/**"
  - "packages/shared/src/schemas/load-balancer*.ts"
  - "apps/api/src/db/schema/load-balancers.ts"
  - "apps/api/src/mcp/bridge/catalog/loadbalancers.tools.ts"
  - "apps/api/test/load-balancers*"
  - "apps/api/test/fixtures/load-balancers/**"
  - "tests/loadbalancers/**"
  - "tests/e2e/tests/load-balancers.spec.ts"
  - "docs/load-balancers*.md"
---

# Load balancers (HAProxy)

Binding rules for this area, as binding as [CLAUDE.md](../../CLAUDE.md). Keep this current, and keep `paths` above covering the area's files.
Design, the operator's manual steps and trial results: [docs/load-balancers.md](../../docs/load-balancers.md) (section 11 wins
over older text) and [docs/load-balancers-trial.md](../../docs/load-balancers-trial.md).

## Shape

- Module `loadbalancers`: `loadbalancers:read:any`, `:operate` (drain/enable), `:admin`. Only the `admin` group holds it by default.
- Nodes are managed through the HAProxy Data Plane API (3.2 or newer, checked when a node is added) over TLS with a pinned
  certificate. Changing a node's address, user name or fingerprint requires the password again.
- Lampstand is meant to sit behind these nodes: nothing may remove the operator's means to undo a change.

## Rules

- **Two Data Plane API series are tested, 3.2 and 3.4**, and they answer differently: the raw configuration is a JSON string in
  3.2 and `text/plain` in 3.4, and 3.4 sends `null` for some empty lists. Read lists through the client's `list()`. Run the
  harness against both (`LBTRIAL_DPAPI_VERSION`, tests/loadbalancers/README.md).

- **An object is managed only when it has a database row.** Everything else on a node is kept as it is, in its order.
- **Do not assume Lampstand's frontend names.** A node already in use keeps its own frontend on port 80 or 443 and the managed
  rules are added to it: find a frontend by its bind (`chooseFrontend`, the challenge publisher).
- An existing port 443 frontend that does not load `/etc/haproxy/ssl/` blocks a plan that has HTTPS routes.
- **Forwarded headers go to managed routes only** (2026-12-28: on every request they broke the operator's own sites; Home
  Assistant answers 400 to an unexpected `X-Forwarded-For`). Nothing the module adds to a shared frontend may change what an
  unmanaged site receives.
- **A backend gets `X-Forwarded-Proto` once** (production 2026-12-28: our `set-header` ahead of the operator's `add-header` sent it
  twice). Managed rules go first, except a `set-header` that follows the last unmanaged `add-header` of its header
  (`mergeHttpRules`); the managed `X-Forwarded-For` is left out where an unmanaged rule without a condition already sends it.
  A backend's own `option forwardfor` still adds a second `X-Forwarded-For`.
- An endpoint has a `domain` and `aliases`; `desiredRoutes` makes one route per name, so the planner knows nothing of
  aliases. Only `domain` + path has a unique index; `checkNames` holds it for every name.
- A route is exactly the form `routeCondition` writes (`shared/node-layout.ts`); adoption reads only what it can express and
  says why for the rest. A health check with an expected status is not supported.
- **The node drops fields it does not accept, without an error** (`httpchk_params` without `adv_check`). The health check is
  HTTP/1.0 because no Host header is sent. A new field needs a check against a real node, and the test's simulated node
  (`stored` in `load-balancers-routing-planner.test.ts`) taught the same behavior.
- Every change to a node happens under the cluster lease (`shared/cluster-lease.ts`).
- An accepted commit (202) is not a successful reload: wait for the reload. A failed reload leaves the API's view different
  from the running configuration, so the node is marked `degraded` and resynced first. A revert posts the saved raw
  configuration. A refused operation does not cancel its transaction: delete it.
- A certificate counts as deployed when every node has it; HTTPS and the redirect stay off until then. Replacing a
  certificate is live, adding or deleting one needs a reload. Use the `storage_name` the node returns.
- **A commit's reload may not be listed** (the list keeps one success, and a reload can join a queued one: production 2026-12-02).
  The client takes the commit's `reload-id` header, then any entry that is new or changed, then a changed HAProxy process
  (`runtime/info` pid or uptime); only when all fail is the node degraded. A certificate node marked "not deployed" is
  corrected by what the node serves (`CertificateDeployer.rescue`): an apply re-checks the cluster's certificates after it
  resyncs, and `POST certificates/:id/recheck` does it on demand without asking the authority.
- HTTP-01 answers come from a runtime map on every node; no wildcards, public names only. DNS-01 is Cloudflare.
- The Data Plane API runs as root and rewrites `haproxy.cfg` (comments are lost). The guide page says so, and that its port
  must be firewalled. When the manual steps change, update the guide page (`app/load-balancers/guide`) and the docs.

## Tests

- Unit: `apps/api/test/load-balancers-*.test.ts`. Against real HAProxy nodes: the `*.harness.test.ts` files with
  `LB_HARNESS=1` and the rig in `tests/loadbalancers/` (HAProxy 3.2, Pebble, a fake Cloudflare). Each file's header or
  runner script names its settings. Browser: `tests/e2e/tests/load-balancers.spec.ts`.
- **Run the harness against a node that keeps its own frontends.** A harness that first removes them hides faults.
- Tests never contact the operator's nodes, Cloudflare or Let's Encrypt.
