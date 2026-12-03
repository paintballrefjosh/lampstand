# Load balancer trial harness (phase 0)

Throwaway test rig for `docs/load-balancers.md`. It answers the "to prove" items with real
HAProxy 3.2 nodes, the HAProxy Data Plane API, a Let's Encrypt test CA (Pebble) and a fake Cloudflare
API. Its findings are in `docs/load-balancers-trial.md`; the real responses it recorded are in
`apps/api/test/fixtures/load-balancers/` (see the README there).

Nothing here touches the live services on the host, the real HAProxy nodes, Cloudflare or Let's Encrypt.

## Requirements

- Docker with the compose plugin (project name is fixed: `lbtrial`).
- Network access to `github.com` (the Data Plane API .deb), `archive.ubuntu.com` (apt, through the
  `ubuntu:26.04` image) and `ghcr.io` (Pebble images).
- Free host ports on 127.0.0.1: 14000, 15000, 15551, 15552, 18081, 18082, 18441, 18442, 18787.

## Run

```sh
bash scripts/run-all.sh      # down (this project only), build, up, pin, capture all fixtures, package probe
bash scripts/down.sh         # remove this project's containers, network and volumes
```

`run-all.sh` takes several minutes. It leaves the stack running at the end so the results can be
inspected; `down.sh` removes it. Run output is in `run/` (gitignored), fixtures are written to
`apps/api/test/fixtures/load-balancers/`.

Single steps, after `docker compose -p lbtrial -f compose.yaml up -d`:

| Script | Does |
|---|---|
| `scripts/pin-certs.sh` | Fetches each node's Data Plane API certificate, checks it against the file in the container, writes `run/certs/` |
| `scripts/make-ca-bundle.sh` | `run/ca-bundle.pem` (Pebble root and node certificates) for the client container |
| `scripts/setup-nodes.sh` | The guide's step 4.1 on both nodes: HTTP-01 map, challenge rule ahead of the HTTPS redirect, HTTPS frontend |
| `scripts/capture.sh` | Every experiment in the plan, saving the responses as fixtures |
| `scripts/probe-package.sh` | Installs the .deb on throwaway Ubuntu 26.04 containers, in three routes |
| `scripts/lib.sh` | Shared helpers: `dpapi` (API call), `txn_begin`, `txn_commit` (waits for the reload), `fx` and `fxc` (save fixtures) |

## Layout

| Path | What |
|---|---|
| `compose.yaml` | The stack: two nodes (`lb1`, `lb2`, Ubuntu 26.04 + HAProxy 3.2 + Data Plane API 3.2.21 + keepalived), two backends, Pebble, its DNS (challtestsrv), the fake Cloudflare API, a client with acme-client |
| `images/node/` | Node image: `Dockerfile` (the .deb is downloaded and checked against a pinned SHA-256), `entrypoint.sh`, `haproxy.cfg` (hand-written starting configuration), `dataplaneapi.yml`, keepalived template and check script |
| `images/web/` | Backend: a 30-line Node server |
| `images/cloudflare/` | Fake Cloudflare API (Node, no dependencies). Writes TXT and A records into challtestsrv |
| `images/pebble/` | Pebble with `httpPort` 80 (where the nodes listen) |
| `images/client/` | `issue.mjs` (HTTP-01 and DNS-01 with acme-client 5.4.0), `package.json`, `package-lock.json` |
| `scripts/` | The steps above |

## Addresses and credentials (trial only)

Docker network `lbtrial_lbnet` 10.211.77.0/24: lb1 .11, lb2 .12, web1 .31, web2 .32, cloudflare .30,
pebble .20, challtestsrv .53 (DNS and management), client .40. Virtual IP used by keepalived: .100.

The Data Plane API user is `admin` with the password in `images/node/haproxy.cfg` (a SHA-512 crypt hash
in the userlist; the clear text is in `scripts/lib.sh` and is a trial value only). The Cloudflare token
is `trial-cf-token-not-a-secret`. Neither is a real credential.

## Limits of the trial

- No systemd in the containers: the unit file is verified with `systemd-analyze verify` in a probe
  container, but `systemctl reload` and the systemd reload strategy are not exercised.
- The Data Plane API runs as root, as the package's unit does. Running it as another user is not tested.
- The fake Cloudflare keeps its records in memory: a restart empties them.
- Node certificate pinning is trust on first use against the file in the container (`pin-certs.sh`).

## A second copy

Each copy has its own compose project, subnet, host ports and run folder, so two copies can run on the same host.
`scripts/env.sh` names one copy from these variables (sourced by `scripts/lib.sh`; with nothing set, the values are the trial's):

| Variable | Default | Meaning |
|---|---|---|
| `LBTRIAL_PROJECT` | `lbtrial` | compose project: containers `<project>-lb1-1` and so on, network `<project>_lbnet`, images `<project>-*` |
| `LBTRIAL_SUBNET_PREFIX` | `10.211.77` | first three octets of the /24 (nodes .11 and .12, VIP .100, DNS .53) |
| `LBTRIAL_DPAPI_VERSION`, `LBTRIAL_DPAPI_SHA256` | `3.2.21` and its checksum | Data Plane API release the nodes are built with (the SHA-256 of the `linux_amd64.deb`, from the release's `checksums.txt`) |
| `LBTRIAL_PORT_OFFSET` | `0` | added to every host port on 127.0.0.1 (14000, 15000, 18787, 15551, 15552, 18081, 18082, 18441, 18442) |
| `LBTRIAL_RUN_DIR` | `run/` (`run-<project>/` otherwise) | certificates, keys, logs of this copy |
| `LBTRIAL_FIXTURE_DIR` | the committed fixtures (`<run dir>/fixtures` for a second copy) | where `capture.sh` writes fixtures, so a second copy cannot overwrite the committed ones |

Example, a second copy beside the first:

```sh
export LBTRIAL_PROJECT=lbclient2 LBTRIAL_SUBNET_PREFIX=10.211.78 LBTRIAL_PORT_OFFSET=100
cd tests/loadbalancers && source scripts/env.sh
docker compose -p "$LBTRIAL_PROJECT" -f compose.yaml up -d
bash scripts/pin-certs.sh && bash scripts/make-ca-bundle.sh
```

The opt-in client test reads the copy from `LB_HARNESS_SUBNET` and `LB_HARNESS_RUN_DIR`:

```sh
LB_HARNESS=1 LB_HARNESS_SUBNET=10.211.78 LB_HARNESS_RUN_DIR=$PWD/run-lbclient2 \
  pnpm --filter @lampstand/api exec vitest run test/load-balancers-dataplane.harness.test.ts
```

Tear a copy down with `docker compose -p "$LBTRIAL_PROJECT" -f compose.yaml down -v --remove-orphans` (`scripts/down.sh`
does the same for the copy named in the environment). Only that project's containers, network and volumes are touched.
