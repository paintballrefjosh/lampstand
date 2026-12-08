# Load balancers (HAProxy)

Status: **built, tested against throwaway HAProxy nodes only** (plan written 2026-11-29; phase 0 trial and the build
2026-11-30, see [load-balancers-trial.md](load-balancers-trial.md)). Not yet tried against real nodes, a real keepalived
pair on a LAN, Cloudflare or Let's Encrypt. Not supported: a health check with an expected status. Where an older section below says *to prove*, section 11 gives the
answer and wins.

## 1. Goal

Manage a pair (or more) of HAProxy servers from Lampstand: add a domain or path, point it at a backend, and optionally
turn on HTTPS with a certificate that is issued, copied to every node and renewed automatically.

Lampstand itself will later sit behind these nodes, so a bad change must never remove the means to undo it.

## 2. Decisions

| Topic | Decision |
|---|---|
| Place | Its own module, `loadbalancers`, pages under `/load-balancers`, listed in the IT menu |
| Access | Only the `admin` group by default. `user` reads, `moderator` drains and enables servers, `admin` changes configuration, certificates, nodes and credentials |
| Talking to nodes | HAProxy Data Plane API over TLS. No SSH or file editing in normal use |
| Other systems | Cloudflare API (public DNS), Technitium API (internal DNS), ACME (certificates) |
| keepalived | Installed and configured by the operator (3.1); Lampstand does not change it |
| Certificates | An ACME client inside the API. No certbot, no HAProxy built-in ACME |
| Validation | HTTP-01 or DNS-01, chosen per certificate |
| DNS records | Optional per endpoint, chosen by the person |
| Existing config | Start clean works first; unmanaged objects are never changed; adoption comes later |
| Traffic | HTTP and HTTPS only |

Why not certbot or built-in ACME: certificates must be issued once and copied to all nodes, with renewal, alerts and
backups in one place. Certbot keeps its state on one host's disk; HAProxy's ACME runs on each node separately.

## 3. The nodes

Today: two nodes, Ubuntu 26.04.1, HAProxy 3.2.25 (LTS), keepalived configured.

### 3.1 Manual setup: the guide page

The only manual work, done once per node, in order. The **Guide** page (`/load-balancers/guide`, linked from the module, the add-node form and any failed
node check) carries the same commands. The commands are kept in one file, `apps/web/src/app/load-balancers/guide/commands.ts`, and this section is generated
from it: change them there and here together.

**Status: not yet tested on a real server.** Every block was run in throwaway Ubuntu 26.04 containers without systemd (`ubuntu:26.04`, HAProxy 3.2.25,
Data Plane API 3.2.21, keepalived 2.3.4); the failover test ran in two containers on a private Docker network with `NET_ADMIN`. Each step says what was
checked. The systemctl lines, VRRP on a real switch, the firewall on a real network and every upgrade have not been run.

Before starting: two or more Ubuntu 26.04 servers with fixed addresses and `sudo`; one unused address on the same network for the virtual IP; the address
or addresses Lampstand connects from. Examples below use `192.0.2.11` (node 1), `192.0.2.12` (node 2), `192.0.2.10` (virtual IP), `192.0.2.50`
(a Lampstand host) and `eth0`: change them.

**1. Install HAProxy** (3.2 or newer; Ubuntu 26.04 ships 3.2.25). Checked in a container.

```sh
sudo apt update
sudo apt install -y haproxy
haproxy -v
# the run directory /run/haproxy (the admin and master sockets live there); tmpfiles also creates it at every boot
sudo systemd-tmpfiles --create /usr/lib/tmpfiles.d/haproxy.conf
```

**2. Install the HAProxy Data Plane API** (3.2.21). Install HAProxy first: the package depends on it. Steps 2a to 2h are done on every node.

**2a. Download, check and install.** The install happens only if the package's SHA-256 matches the release's `checksums.txt`. The expected value for 3.2.21
is `bc53be970565567d195444f0d118d1d906a622b4890ada3a57148e6338690c25`. Checked in a container, with the download from GitHub.

```sh
V=3.2.21
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/dataplaneapi_${V}_linux_amd64.deb"
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/checksums.txt"
grep " dataplaneapi_${V}_linux_amd64.deb" checksums.txt | sha256sum -c - && sudo apt install -y ./dataplaneapi_${V}_linux_amd64.deb
dataplaneapi --version
```

*Wrong order.* If `dpkg -i` ran before HAProxy was installed, the package is left unconfigured and `apt install haproxy` fails with "Unmet dependencies".
Recovery, checked in a container:

```sh
sudo apt install -f
haproxy -v
```

**2b. The API's TLS certificate.** Self-signed; Lampstand pins the SHA-256 fingerprint printed by the last line, and the operator compares it in step 6.
Checked in a container: the fingerprint from the TLS handshake matched the file.

```sh
NODE_ADDR=192.0.2.11                 # this node's own address, not the virtual IP
sudo mkdir -p /etc/dataplaneapi/tls
sudo openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
  -subj "/CN=$(hostname)" -addext "subjectAltName=DNS:$(hostname),IP:$NODE_ADDR" \
  -keyout /etc/dataplaneapi/tls/server.key -out /etc/dataplaneapi/tls/server.pem
sudo chmod 600 /etc/dataplaneapi/tls/server.key
openssl x509 -in /etc/dataplaneapi/tls/server.pem -noout -fingerprint -sha256 | cut -d= -f2
```

**2c. The API password and the haproxy.cfg lines.** The password is random and printed once: type it into Lampstand. Only its hash is written to the
file. The commands *add* `master-worker` to the `global` section and a `userlist dataplaneapi` with the user `admin` (the original is copied to
`haproxy.cfg.orig`). Checked in a container: the hash works with the API's basic authentication.

```sh
PW=$(openssl rand -hex 24)
echo "$PW"                                  # enter this in Lampstand as the node's password, and keep it
HASH=$(printf '%s' "$PW" | openssl passwd -6 -stdin)
sudo cp -a /etc/haproxy/haproxy.cfg /etc/haproxy/haproxy.cfg.orig
grep -q '^    master-worker$' /etc/haproxy/haproxy.cfg || sudo sed -i '/^global$/a\    master-worker' /etc/haproxy/haproxy.cfg
sudo tee -a /etc/haproxy/haproxy.cfg >/dev/null <<EOF

userlist dataplaneapi
    user admin password $HASH
EOF
unset PW HASH
sudo haproxy -c -f /etc/haproxy/haproxy.cfg
```

**2d. The master socket.** The API uses `/run/haproxy/master.sock`. Ubuntu's HAProxy unit passes `-S /run/haproxy-master.sock` through `EXTRAOPTS`, and
the last line of `/etc/default/haproxy` overrides it. Do not add a second `-S`. Not yet tested on a real server: the unit reading that file under systemd.

```sh
echo 'EXTRAOPTS="-S /run/haproxy/master.sock"' | sudo tee -a /etc/default/haproxy >/dev/null
```

**2e. Storage folders and a default certificate.** The HTTPS bind needs at least one PEM in `/etc/haproxy/ssl`. Checked in a container.

```sh
sudo mkdir -p /etc/haproxy/maps /etc/haproxy/ssl /etc/haproxy/general /etc/haproxy/spoe /etc/haproxy/dataplane \
  /var/lib/dataplaneapi/transactions /var/lib/dataplaneapi/backups
sudo sh -c 'umask 077; cd /root && openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=lampstand-default" -keyout default.key -out default.crt && cat default.crt default.key > /etc/haproxy/ssl/default.pem && rm -f default.key default.crt'
```

**2f. The Data Plane API configuration.** Replaces the package's default file: HTTPS only, port 5555. The API runs as root, as the packaged unit runs it;
another user is not tested. Checked in a container (the same file).

```sh
sudo tee /etc/dataplaneapi/dataplaneapi.yml >/dev/null <<'EOF'
# HAProxy Data Plane API. HTTPS only: there is no plain HTTP listener.
# Basic auth comes from the userlist "dataplaneapi" in /etc/haproxy/haproxy.cfg.
dataplaneapi:
  host: 0.0.0.0
  scheme:
    - https
  tls:
    tls_host: 0.0.0.0
    tls_port: 5555
    tls_certificate: /etc/dataplaneapi/tls/server.pem
    tls_key: /etc/dataplaneapi/tls/server.key
  userlist:
    userlist: dataplaneapi
  resources:
    maps_dir: /etc/haproxy/maps
    ssl_certs_dir: /etc/haproxy/ssl
    general_storage_dir: /etc/haproxy/general
    spoe_dir: /etc/haproxy/spoe
    dataplane_storage_dir: /etc/haproxy/dataplane
    # Runtime map entries are copied into their map files every 5 seconds, so they survive a reload.
    update_map_files: true
    update_map_files_period: 5
  transaction:
    transaction_dir: /var/lib/dataplaneapi/transactions
    backups_dir: /var/lib/dataplaneapi/backups
    backups_number: 10
    max_open_transactions: 20
haproxy:
  config_file: /etc/haproxy/haproxy.cfg
  haproxy_bin: /usr/sbin/haproxy
  # The API talks to HAProxy through the master socket (set in /etc/default/haproxy).
  master_worker_mode: true
  master_runtime: /run/haproxy/master.sock
  reload:
    reload_strategy: custom
    # Not used in master-worker mode (tested): the API reloads through the master socket.
    reload_cmd: "kill -s USR2 $(cat /run/haproxy.pid)"
    restart_cmd: "kill -s USR2 $(cat /run/haproxy.pid)"
    # GET /v3/health runs this script (no shell). It must exit 0 while HAProxy answers.
    status_cmd: /usr/local/bin/chk_haproxy.sh
    reload_delay: 1
    reload_retention: 1
log_targets:
  - log_to: stdout
    log_level: info
    log_types:
      - access
      - app
EOF
```

**2g. The health and VRRP check script.** Asks worker 1 through the master socket (`@1 show info`: a plain `show info` on the master is refused). Exit 0
while HAProxy serves. Checked in a container: 0 while running, 1 after SIGTERM to HAProxy.

```sh
sudo tee /usr/local/bin/chk_haproxy.sh >/dev/null <<'EOF'
#!/bin/sh
# Exit 0 while worker 1 answers, asked through the master socket (a plain command on the master is refused).
printf '@1 show info\n' | socat -t 2 - UNIX-CONNECT:/run/haproxy/master.sock 2>/dev/null | grep -q '^Version:'
EOF
sudo chmod 0755 /usr/local/bin/chk_haproxy.sh
sudo apt install -y socat
```

**2h. Start and test.** The check script prints nothing itself, so its line prints OK or FAILED; do not continue past FAILED. Checked in a container with the processes started by hand. Not yet tested on a real server: the `systemctl` lines.

```sh
sudo systemctl restart haproxy
# the check script prints nothing itself: this line reports its result
sudo /usr/local/bin/chk_haproxy.sh && echo "OK: HAProxy answers on its master socket" || echo "FAILED: no answer on the master socket (see step 2d)"
sudo systemctl enable --now dataplaneapi
curl -sS -u admin --cacert /etc/dataplaneapi/tls/server.pem https://$NODE_ADDR:5555/v3/info
curl -sS -u admin --cacert /etc/dataplaneapi/tls/server.pem https://$NODE_ADDR:5555/v3/health
# the fingerprint Lampstand asks you to compare (the same value as step 2c)
openssl x509 -in /etc/dataplaneapi/tls/server.pem -noout -fingerprint -sha256 | cut -d= -f2
```

**3. Firewall.** Data Plane API (5555) only from the Lampstand hosts; 80 and 443 from the clients (and the internet for public sites and HTTP validation);
VRRP (IP protocol 112) between the nodes. Checked: the rule syntax with a ufw dry run in a container. Not yet tested on a real network. Plain HTTP
to port 5555 is answered with an error, not served.

```sh
sudo ufw allow 22/tcp                                  # SSH: use your own port
sudo ufw allow from 192.0.2.50 to any port 5555 proto tcp  # a Lampstand host (repeat for each)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow from 192.0.2.12 proto vrrp                  # the other node (repeat for each peer)
sudo ufw enable
sudo ufw status verbose
```

**4. Install keepalived.** Checked in a container: both files pass `keepalived -t`, and the check script they call (2g) was tested. Not yet tested on a real
server: the systemd service and VRRP across a real switch.

```sh
sudo apt install -y keepalived socat
```

On the MASTER node:

```sh
sudo tee /etc/keepalived/keepalived.conf >/dev/null <<'EOF'
global_defs {
    router_id LAMPSTAND_LB
    enable_script_security
    script_user root
}

vrrp_script chk_haproxy {
    script "/usr/local/bin/chk_haproxy.sh"
    interval 2
    fall 2
    rise 2
    weight -60
}

vrrp_instance VI_1 {
    state MASTER
    interface eth0                 # the interface with the node's address (ip -brief address)
    virtual_router_id 51           # must match on every node of the cluster
    priority 150                   # the BACKUP has a lower number
    advert_int 1
    authentication {
        auth_type PASS
        auth_pass CHANGEME         # 8 characters at most; the same on every node; replace it
    }
    virtual_ipaddress {
        192.0.2.10/24              # the cluster's virtual IP
    }
    track_script {
        chk_haproxy
    }
}
EOF
sudo keepalived -t -f /etc/keepalived/keepalived.conf && echo "configuration ok"
```

On each BACKUP node (same router ID, virtual router ID, password and virtual IP; lower priority):

```sh
sudo tee /etc/keepalived/keepalived.conf >/dev/null <<'EOF'
global_defs {
    router_id LAMPSTAND_LB
    enable_script_security
    script_user root
}

vrrp_script chk_haproxy {
    script "/usr/local/bin/chk_haproxy.sh"
    interval 2
    fall 2
    rise 2
    weight -60
}

vrrp_instance VI_1 {
    state BACKUP
    interface eth0                 # the interface with the node's address (ip -brief address)
    virtual_router_id 51           # must match on every node of the cluster
    priority 100                   # lower than the MASTER's 150
    advert_int 1
    authentication {
        auth_type PASS
        auth_pass CHANGEME         # the same as on the MASTER
    }
    virtual_ipaddress {
        192.0.2.10/24              # the same virtual IP as on the MASTER
    }
    track_script {
        chk_haproxy
    }
}
EOF
sudo keepalived -t -f /etc/keepalived/keepalived.conf && echo "configuration ok"
```

Start keepalived on every node and see which holds the virtual IP. The `sysctl` line is needed only if frontends bind the virtual IP on a node that does
not hold it (not tested).

```sh
# only if frontends bind the virtual IP on a node that does not hold it:
echo 'net.ipv4.ip_nonlocal_bind = 1' | sudo tee /etc/sysctl.d/90-lampstand-vrrp.conf && sudo sysctl --system
sudo systemctl enable --now keepalived
ip -brief address show dev eth0      # the virtual IP appears on the MASTER only
```

**5. Failover test.** Checked in containers on a private network with the check script: the virtual IP moved about 7 s after HAProxy was stopped, came back
about 3 s after it started, and moved about 11 s after HAProxy was frozen with SIGSTOP. Not yet tested on a real server.

```sh
# on the MASTER: stop HAProxy
sudo systemctl stop haproxy
# on the BACKUP: the virtual IP appears (about 7 seconds in the containers)
ip -brief address show dev eth0
# on the MASTER: start HAProxy again; the virtual IP moves back (about 3 seconds in the containers)
sudo systemctl start haproxy
```

**6. Add the cluster in Lampstand.** Create the cluster with its virtual IP, then add each node by its own address (never the virtual IP) with the user
`admin` and the password from 2c. "Fetch certificate" shows the SHA-256; compare it with the last line of 2b and tick it before saving. Not yet tested
on a real server.

**Checks when a node is added (and daily).** A failing node cannot be changed; the checks run again before every apply.

| Check | Result |
|---|---|
| Connection | Fail: the node cannot be reached |
| Certificate | Fail: the TLS certificate is not the pinned one |
| Credentials | Fail: user name or password refused (401 or 403) |
| HAProxy version | Fail below 3.2, with the version found; warn above the newest tested series (HAProxy 3.2, Data Plane API 3.4): it works but is not tested |
| Data Plane API | Fail: missing, below 3.2, or not answering as expected |
| Runtime socket | Fail: HAProxy does not answer through the master socket |
| Certificate and map storage | Fail: the folders in 2e are not usable; the message names `maps_dir` or `ssl_certs_dir` |
| Versions across the cluster | Warn: nodes run different versions |
| Reload | Warn: the last reload failed; the next change resyncs the node first |

A failing node cannot be changed. The same checks run again before every apply.

**Troubleshooting (seen in the containers).** "cannot bind UNIX socket /run/haproxy/master.sock" means the run directory is missing: run the first line
of step 1. A 401 means the password typed in Lampstand does not match the hash: set a new one in 2c and restart HAProxy.

**After the first change Lampstand makes.** The API rewrites `haproxy.cfg` in its own format: comments above sections are lost, defaults become a named
section, and hand edits are not kept in their form. Keep copies first (observed in the trial; not yet tested on a real server):

```sh
sudo cp -a /etc/haproxy/haproxy.cfg /root/haproxy.cfg.before-lampstand
sudo cp -a /etc/dataplaneapi/dataplaneapi.yml /root/dataplaneapi.yml.before-lampstand
```

**Upgrading.** The Data Plane API has no automatic updates. One node at a time, standby first, and not while Lampstand applies a change to that node.
Not yet tested on a real server (only the 3.2.21 install was run). apt asks about `/etc/dataplaneapi/dataplaneapi.yml`, which is a conffile: answer N.

```sh
V=3.2.x                                    # the newest 3.2 release: see the releases page
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/dataplaneapi_${V}_linux_amd64.deb"
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/checksums.txt"
grep " dataplaneapi_${V}_linux_amd64.deb" checksums.txt | sha256sum -c - && sudo apt install -y ./dataplaneapi_${V}_linux_amd64.deb
# apt asks about /etc/dataplaneapi/dataplaneapi.yml: answer N to keep your file
sudo systemctl restart dataplaneapi
```

For HAProxy, use Ubuntu's own 3.2 updates (apt), one node at a time. Not yet tested on a real server.


### 3.2 Checks when a node is added (and daily)

| Check | Result |
|---|---|
| HAProxy older than 3.2 | **Fail**: "HAProxy 3.2 or newer is required; this node runs X" |
| HAProxy newer than the newest tested series | Warn: works, not tested |
| Data Plane API missing, or older than 3.2 | **Fail**, with the version needed |
| Credentials, or the TLS certificate does not match the pinned one | **Fail** |
| Runtime socket or certificate and map storage unavailable | **Fail**, naming the missing setting |
| Nodes in one cluster on different versions | Warn |

A failing node cannot be changed. The same checks run again before every apply.

## 4. Objects

| Object | Content |
|---|---|
| Cluster | Name, nodes, virtual IP, public address or host name, apply order |
| Node | API address (the node's own address, never the virtual IP), credentials, pinned certificate, versions, last check |
| Backend | Servers (address, port, weight, backup), balancing, health check, TLS to the servers and whether to verify it |
| Endpoint | Domain, optional path prefix, backend, HTTPS on/off, redirect HTTP to HTTPS, optional DNS records |
| Certificate | Names, validation method, DNS provider, expiry, renewal state, state on each node |

### 4.1 What cluster setup adds to the nodes

Only what is missing, shown as a diff first:

- An HTTP frontend with the ACME challenge rule ahead of any redirect
- An HTTPS frontend reading certificates from a managed list
- A map from host name (and path) to backend
- The forwarded headers backends need

## 5. Applying a change

1. Save the desired state in Lampstand.
2. Show the difference for each node.
3. Take a cluster-wide lease, so only one apply runs.
4. Standby node: open a transaction against the current configuration version, commit (validate and reload), check
   health.
5. Active node: the same.
6. If a node fails, put the nodes already changed back to their previous configuration and report it.

- *To prove:* a failed reload leaves or restores the last good configuration. If it does not, Lampstand needs its own
  revert, and a node-side fallback must be designed before phase 2.
- A valid but wrong routing change passes validation. Lampstand therefore reaches nodes directly, and its own port
  must stay reachable on the LAN.
- **Drift**: a job compares each node with the desired state. A hand edit to a managed object is reported, never
  overwritten without being shown. Nodes differing from each other is reported too.
- The API rewrites `haproxy.cfg` in its own format (*to prove:* what happens to comments and unusual directives).
- Which node is active: from the existing keepalived service check if one is linked, otherwise the order set on the
  cluster.

## 6. Certificates

One ACME account per installation, with a choice of Let's Encrypt production or staging (a custom directory address
for tests).

| | HTTP-01 | DNS-01 |
|---|---|---|
| Needs | Public DNS pointing at the cluster; port 80 open from the internet | A Cloudflare API token for the zone |
| Wildcards | No | Yes |
| Internal-only names | No | Yes, under a public domain held in Cloudflare |
| Before the site is live | Only once DNS points here | Yes |

### 6.1 HTTP-01

Selecting HTTP-01 shows a warning: it cannot issue wildcard certificates or certificates for internal-only names, and it
needs public DNS pointing at the cluster with port 80 open. The warning does not block the choice. A request containing a
wildcard name cannot be saved with HTTP-01, since no authority would issue it.

The nodes answer the challenge themselves; they do not forward it to Lampstand.

1. Setup (4.1) adds a rule that answers `/.well-known/acme-challenge/<token>` from a map.
2. Lampstand writes the token to the map on **every** node, so it does not matter which one holds the virtual IP.
3. It checks each node answers on its own address, then asks the authority to validate.
4. It removes the entry.

No configuration reload is needed (*to prove:* the rule syntax, and that entries survive a reload during validation).

### 6.2 DNS-01

Lampstand creates the `_acme-challenge` TXT record through Cloudflare, waits until the zone's own name servers return
it, asks for validation, then deletes only the record it created. "The zone's own name servers" are found through the DNS servers set on `/load-balancers/settings` (default 1.1.1.1, 8.8.8.8, 9.9.9.9, tried in order; the system resolver only if none answers, or if the list is empty), so by default never through the network's own DNS, so a split-horizon DNS server that is authoritative for the name needs no conditional forwarder. The API host needs outbound DNS (UDP and TCP 53) to the internet; a failed check names the last problem it saw. The token needs Zone Read and DNS Edit, limited to
the zones used. Other DNS providers can be added behind the same interface; only Cloudflare is planned.

### 6.3 Turning on HTTPS for an endpoint

Issue, deploy to all nodes, then route over HTTPS and add the redirect. If any step fails the endpoint stays on HTTP
and says why. An existing certificate that covers the name is offered instead of issuing a new one.

### 6.4 Renewal and alerts

- A cluster job renews when a third of the lifetime remains, or earlier if the authority's renewal information asks.
- Failures retry with growing delays, within the authority's rate limits.
- Alerts: a renewal that keeps failing, a certificate close to expiry, a node serving a different certificate from the
  stored one (checked by connecting to each node with the domain name). They respect maintenance mode.
- Private keys are stored encrypted and never returned by any route.

## 7. DNS records (optional)

Creating an endpoint offers, each unticked:

- **Public record** in Cloudflare, pointing at the cluster's public address
- **Internal record** in Technitium, pointing at the virtual IP

An existing record is shown and needs confirmation to replace. Deleting an endpoint offers to remove only the records
Lampstand created. Choosing HTTP-01 without a public record that points at the cluster gives a warning before issuance.

## 8. Rules from CLAUDE.md that apply

- Layout wrapped in `RequireModule`; new module in `modules.ts`, with the admin group only
- Settings (ACME account, Cloudflare token) on `/load-balancers/settings`; secrets `enc:v1:`, answered `[saved]`
- Node addresses go through `net/outbound.ts`, with a case in `validateSettingValue` for typed settings
- Routes that change a node are `@OperationalOnly()`; routes that set credentials are `@SessionOnly()`; every route is an
  MCP tool or named in `route-rules.ts`
- Renewal, drift and checks use `ClusterJobs`; applies and issuance are claimed before they start
- Additive migrations; every table in `backup/table-registry.ts`; apply history gets a retention window
- New activity kinds in `visibleTo`; changes audited; Security overview check for unverified TLS to a node or backend
- Accessibility sweep; a new `.claude/rules/load-balancers.md` listed in CLAUDE.md

## 9. Phases

| Phase | Content | Done when |
|---|---|---|
| 0. Trial | Throwaway harness: two HAProxy 3.2 containers with the Data Plane API, a test certificate authority (Pebble) and a fake Cloudflare; the guide's steps (3.1) run on clean Ubuntu 26.04 machines, keepalived included | Every *to prove* item is answered, the guide's commands are verified and this document updated |
| 1. Read-only | Module, clusters, nodes, guide page, version checks, status, configuration view, differences between nodes | Both real nodes can be added and read |
| 2. Routing | Setup (4.1), backends, endpoints over HTTP, diff, apply, revert, drift | A failed apply in the harness leaves both nodes as before |
| 3. Certificates | ACME with both methods, deploy, HTTPS on endpoints, renewal, alerts | Issue and renew pass against Pebble, then Let's Encrypt staging |
| 4. Extras | DNS records with endpoints, drain and enable, MCP read tools, search | |
| 5. Adoption | Import existing objects and choose which to manage | |

Tests never change the real nodes. Reading them (phase 1) and the first real apply are done only when asked.

Before Lampstand moves behind the cluster: check sign-in from both host names, live updates (WebSocket), and that the
direct LAN address still works.

## 10. Open points

- ACME library or our own client (decide in phase 0)
- Whether more than one Cloudflare account is needed (assumed: one token)
- Whether backends served over TLS use an internal certificate authority that must be uploaded

## 11. Trial results that change the design

1. **A commit's success is not a successful reload.** Every commit is followed by reading the reload's result.
2. **After a failed reload** HAProxy keeps running the last good configuration and the file is restored, but the Data
   Plane API's structured view stays at the failed version. The node is marked **degraded**; before any further change
   Lampstand reads the raw file, posts it back at the current version and waits for a successful reload.
3. **Revert** uses the same raw post, with the configuration saved before the apply.
4. **A rejected operation does not cancel a transaction.** Any error deletes the transaction; it is never committed.
5. **The API rewrites the file:** comments above sections are lost and defaults become a named section. Drift is judged
   on parsed content, never on text.
6. **HTTP-01 works** from a map on the node. Order: create the map file, then the challenge rules (including a 404 rule),
   and exclude the challenge path from any HTTPS redirect. Runtime map entries survive a reload only once synced to the
   file (`update_map_files: true`), so no reload may happen on the cluster during validation.
7. **Certificates:** use the name the API returns. Replacing one is live; adding or deleting needs a reload. The HTTPS
   bind uses a certificate directory, which needs a default certificate (crt-list is untested).
8. **keepalived and health checks** should ask HAProxy's master socket: the runtime socket can stop answering after
   repeated failed reloads. That check script has not been run yet.
9. **The Data Plane API runs as root** (as packaged). Running it as its own user is untested, so the firewall rule and
   a strong password are essential.
10. Install HAProxy **before** the Data Plane API package. Tested versions: HAProxy 3.2.25, Data Plane API 3.2.21 and
    3.4.8. 3.4 answers `GET configuration/raw` with `text/plain` (3.2: a JSON string) and `null` for some empty lists (a frontend with no rules); the client
    accepts both.
11. `acme-client` 5.4.0 works against the test authority but has had no release since 2024-07: usable pinned, to be
    reviewed.
