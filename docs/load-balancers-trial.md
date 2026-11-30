# Load balancers: phase 0 trial results

Status: **trial done** (2026-11-30). Plan: [load-balancers.md](load-balancers.md). Harness: `tests/loadbalancers/`
(re-runnable: `bash scripts/run-all.sh`, then `bash scripts/down.sh`). Real responses: `apps/api/test/fixtures/load-balancers/`
(see its README). Nothing here touched the real nodes, Cloudflare or Let's Encrypt.

**Versions tested:** Ubuntu 26.04.1 containers (images `ubuntu:26.04`; the docker host is Ubuntu 24.04), HAProxy 3.2.25
(apt), HAProxy Data Plane API **3.2.21** (`.deb`, SHA-256 checked against the release's `checksums.txt`; published
2026-11-27, two days before the trial, and the newest 3.2 release), keepalived 2.3.4, Pebble (latest image), challtestsrv
(latest image), acme-client 5.4.0.

Verdicts: **PROVEN** = run, output captured. **NOT PROVEN** = not run, or run with a caveat stated. **DISPROVEN** = run,
and the assumption was wrong.

## Summary

| Q | Question | Verdict |
|---|---|---|
| a | .deb installs with dpkg on 26.04; config, user, systemd unit | PROVEN, with an install-order trap (below) |
| b | Invalid config or failed reload: what survives | PROVEN, but the API's own state diverges after a failed reload: the most important finding |
| c | Transactions: create, edit, commit, abort, conflicts | PROVEN, with one hazard (a rejected operation does not stop the commit) |
| d | Rewriting `haproxy.cfg` | PROVEN: the file is normalised, comments partly lost, warnings added |
| e | HTTP-01 answered by the node from a map | PROVEN, with rule order and a 404 rule needed; runtime entries survive a reload only if synced to the file |
| f | DNS-01 and HTTP-01 with acme-client against Pebble | PROVEN; acme-client usable, maintenance risk noted |
| g | Certificate storage, replace, delete, SNI per node | PROVEN (replace is live, add and delete need a reload) |
| h | Drain, maint, ready; stats; versions | PROVEN |
| i | keepalived failover | PROVEN in containers (not on a real LAN) |

---

## a. Package install, configuration, user, unit

**PROVEN.** Fixture: `package/install-on-ubuntu-26.04.txt`.

- `dpkg -i dataplaneapi_3.2.21_linux_amd64.deb` **before** HAProxy is installed fails with
  `dependency problems ... leaving unconfigured` and leaves dpkg half-configured. After that, `apt-get install haproxy`
  fails with exit 100 (`Unmet dependencies`) until `apt-get install -f` is run. **Install HAProxy first.**
- Order that works: `apt-get install -y haproxy`, then `dpkg -i <deb>` (exit 0; postinst prints `systemctl: not found`
  inside a container, harmless). Also works: `apt-get install -y ./<deb>` (apt pulls HAProxy itself).
- The package creates **no user**; its unit (`/etc/systemd/system/dataplaneapi.service`) has no `User=`, so it runs as
  **root**. Our tests ran it as root. Running it as a dedicated user is **NOT PROVEN** (see Limits).
- `systemd-analyze verify /etc/systemd/system/dataplaneapi.service` exits 0 on Ubuntu 26.04 (packaged unit, unchanged).
- Configuration that works: `tests/loadbalancers/images/node/dataplaneapi.yml` (HTTPS only; `tls_port` 5555; userlist
  `dataplaneapi`; `ssl_certs_dir`, `maps_dir`, `transaction` dirs; `update_map_files: true`; master-worker;
  `status_cmd` as a bare path; `reload_strategy: custom`). The package's own file is in `package/files/`.
- haproxy.cfg lines needed (from `images/node/haproxy.cfg`):
  ```
  global
      master-worker
      stats socket /run/haproxy/admin.sock mode 660 group haproxy level admin expose-fd listeners
  userlist dataplaneapi
      user admin password $6$<salt>$<hash>      # openssl passwd -6 -salt <salt> '<password>'
  ```
  The API also needs the master CLI socket, which the trial started with `-S /run/haproxy/master.sock` on the
  command line (`haproxy -W -db -f ... -S /run/haproxy/master.sock -p /run/haproxy.pid`). Under systemd the HAProxy unit
  must do the same: **NOT PROVEN** under systemd (containers only).
- Systemd unit for the API: the packaged one, as is (verified above). Enable with `systemctl enable --now dataplaneapi`.
- The API's own HTTPS certificate is self-signed in the trial; the guide must make the operator pin its fingerprint.
- Plain HTTP refused: our config has `scheme: [https]` only. We did not probe port 5555 with plain HTTP separately.

## b. Invalid configuration, failed reload

**Most important.** Fixtures: `txn/12` to `txn/15`, `txn/40` to `txn/44`, `reloads/2026-11-30-3-bind-conflict.json`,
`config/*-after-failed-reload*`.

**B1. Invalid configuration (HAProxy validation fails): PROVEN, nothing changes.**

- A rule pointing at a missing backend is accepted when added (`202`), and the commit answers **`400`**:
  `{"code":400,"message":"validation error: exit status 1: ... unable to find required use_backend: 'does_not_exist'"}`.
- The transaction then shows `"status":"failed"` (kept, `GET` returns 200). Version unchanged, file unchanged, no reload.

**B2. Reload fails (bind conflict; validation passes): PROVEN, and the API diverges.**

Setup: a socat process held port 9999 on the node; the commit added a frontend bound to `*:9999`.

- Commit answers **`202`** `{"status":"success"}`. The commit only means "written and reload started". The reload result is
  in `GET /reloads/{id}`: `"status":"failed"`, with `[ALERT] ... cannot bind socket (Address already in use)`
  and `Failed to load worker ... exited with code 1`.
- **On disk: restored.** The file had no `trial_9999` after the failure (`file-trial_9999-count-after-failed-reload.txt`: 0), and
  `backups/haproxy.cfg.lkg` held the last good copy (byte-identical to the file before the change: checked by `diff` in exploration).
- **Running process: kept.** The old worker serves the old configuration; `show backend` on the socket does not list the
  failed frontend (`config/running-backends-after-failed-reload.txt`).
- **The API's structured state: NOT restored (DISPROVEN "the API is consistent after a failed reload").**
  `GET configuration/frontends` lists `trial_9999` and `GET configuration/version` returns the incremented number.
  `GET configuration/raw` returns the file (no `trial_9999`). Two views disagree. The version counter moved on
  (`config/version-after-failed-reload.json`).
- **Consequence, observed:** the next transaction is built on the phantom state. In the exploration, a benign backend change
  after the failure committed (`202`), its reload **failed again** (the bind was still in the API's model), and the file was
  rolled back to the last good copy again. Only a resync cleared it.
- **Recovery that worked (PROVEN):** `GET configuration/raw` (the file's text) then `POST configuration/raw?version=<current>`
  with `Content-Type: text/plain` and that text: `202`, `configuration-version` +1, `reload-id` returned, reload `succeeded`,
  and the structured GETs match the file again (`config/raw-resync-post.txt`, final frontends list `['http-in']`).
- **Second failure:** in the exploration, after a second failed reload, the **runtime socket `/run/haproxy/admin.sock` refused
  connections** ("Connection refused") until a successful reload. The master socket (`/run/haproxy/master.sock`, `@1 show backend`)
  kept answering. The single-failure run kept the socket (`running-backends-after-failed-reload.txt`). The double-failure
  case is **not captured as a fixture**; it is reported from the exploration.
- The API's `GET /reloads` list keeps the failed entries and only the newest successful one: after many successes, the list
  held two entries (a failed one and the latest success). Lampstand must keep its own record of reload ids and outcomes.
- Empty commits (no operation) still increment the version and reload (observed in exploration).

## c. Transactions

Fixtures: `txn/01` to `txn/33`, `txn/22b`, `txn/40` to `txn/44`.

- Create: `POST /transactions?version=N` -> `201` `{"_version":N,"id":"...","status":"in_progress"}`.
- Edit: operations with `?transaction_id=<id>`: `POST`/`PUT` -> `202` (empty body). Missing required field -> `422`
  (`{"code":602,"message":"name in body is required"}`).
- Commit: `PUT /transactions/<id>` -> `202` `{"status":"success"}`; a committed transaction then `GET`s as `404`.
- Stale create: `POST /transactions?version=1` -> `409` `{"code":409,"message":"version mismatch: version in configuration file is 3, given version is 1"}`.
- Two open on the same version: commit A -> `202`; commit B -> `406` `"outdated and cannot be committed"`; `GET` B gives
  `"status":"outdated"`.
- Abort: `DELETE /transactions/<id>` -> `204`; `GET` afterwards -> `404`.
- Failed and outdated transactions stay in `GET /transactions` until deleted (Lampstand must delete them).
- **Hazard (PROVEN): a rejected operation does not stop the commit.** `PUT .../http_request_rules` with a list where one element
  is invalid returns `400`, but the valid elements stay in the transaction and the commit applies them (`txn/30`, `txn/32`,
  `txn/33`). The list is replaced, so the challenge rule disappeared from the node. Lampstand must `DELETE` the transaction on
  any non-2xx operation answer and never commit after one.

## d. Rewriting `haproxy.cfg`

Fixtures: `config/raw-start-shipped.cfg`, `config/raw-after-one-change.cfg`, `config/diff-start-vs-after-one-change.diff`.

One change: a backend `trial_test` with one server, added in a transaction. Result, from the diff:

- Header added: `# _md5hash=...`, `# _version=N`, `# Dataplaneapi managed File`, `# changing file directly can cause a conflict`.
- Full-line comments **above** sections are dropped (`# Read by the Data Plane API ...`, `# Stats page ...`, and the file's own
  top comment block). Comments on the **same line** are kept but moved to the end of the line (`log stdout ... # log to stdout`).
  A comment inside a section stays where it was (`# Host-based routing ...`).
- Directives are normalised: `maxconn    2000` -> `maxconn 2000`, `timeout client  30s` -> `timeout client 30s`, indentation
  becomes two spaces, the `global` lines are reordered (`master-worker` first).
- Anonymous `defaults` becomes a named section `defaults unnamed_defaults_1`, and every proxy gets `from unnamed_defaults_1`.
  `listen stats` becomes `listen stats from unnamed_defaults_1`.
- The new backend is inserted in a different order from where it was written.
- HAProxy then logs `WARNING ... defaults section 'unnamed_defaults_1' ... is explicitly referenced by another proxy and
  implicitly used here` on every reload (`reloads/2026-11-30-0.json`). The rewrite is valid but noisy.
- Unusual directives survived (`tune.ssl.default-dh-param`, `ssl-default-bind-options`, `ssl-default-bind-ciphers`, the
  `userlist` password hash and the stats `auth` line).

Consequence for the plan: the file is API-owned after the first change. Hand edits are not preserved in their form, and the
drift check must compare parsed content, not text.

## e. HTTP-01 answered by the node

Fixtures: `acme/challenge-*.txt`, `maps/*`, `maps/survival-note.txt`, `acme/http01-issue.log`.

**Map storage (PROVEN):**
- Create a storage map: `POST /storage/maps`, **multipart** (`file_upload=@file`, `storage_name=acme.map`, `description=...`) -> `201`.
  A JSON body gives `400` ("request Content-Type isn't multipart/form-data"). The file must exist before a rule uses it:
  otherwise the rule fails validation (`failed to open pattern file`).
- Replace the file content: `PUT /storage/maps/acme.map`, **`text/plain`** body -> `202` with a `reload-id` (a reload happens).
- Runtime entries (immediate, no reload): `POST /runtime/maps/acme.map/entries` `{"key","value"}` -> `201`; the same key again
  -> `409` ("already exists"); `GET /runtime/maps/acme.map/entries` lists `{"id","key","value"}`.
  Per-key calls use the **key** in the path, not the `id` (the `id` form returned `404`/`Key not found`):
  `GET|PUT /runtime/maps/acme.map/entries/<key>` -> `200`, `DELETE .../entries/<key>` -> `204`; `PUT` of a missing key -> `404`.
- The map is named by its storage name (`acme.map`). Using the numeric map id (`2`) returns `400 Unknown map identifier`.

**The rule (PROVEN; the one that works):**
```
http-request return status 200 content-type text/plain lf-string %[path,field(4,/),map_str(/etc/haproxy/maps/acme.map)] if { path_beg /.well-known/acme-challenge/ } { path,field(4,/),map_str(/etc/haproxy/maps/acme.map),length gt 0 }
http-request return status 404 content-type text/plain string notfound if { path_beg /.well-known/acme-challenge/ }
```
- `length gt 0` is needed: without it, an unknown token returns `200` with an empty body (seen in exploration).
- The API body that makes this: `{"type":"return","cond":"if","cond_test":"{ path_beg /.well-known/acme-challenge/ } { path,field(4,/),map_str(/etc/haproxy/maps/acme.map),length gt 0 }","return_status_code":200,"return_content_type":"text/plain","return_content_format":"lf-string","return_content":"%[path,field(4,/),map_str(/etc/haproxy/maps/acme.map)]"}`.
  Multi-word `return_content` must be quoted (the API rejects it otherwise with `multi-word values must be quoted`).

**Order (PROVEN):** the challenge rule must come before an HTTPS redirect, or the redirect must exclude the challenge path:
- Unguarded `redirect scheme https` ahead of the challenge: the challenge answers `301` to `https://...` (`acme/challenge-behind-unguarded-redirect.txt`).
- `redirect scheme https code 301 unless { path_beg /.well-known/acme-challenge/ }` placed last, or first with the `unless`
  guard: the challenge answers `200` and plain requests are redirected. We use the guarded form after the challenge rules.

**Survival across a reload (PROVEN, with a condition):**
- A runtime-only entry is **lost** on reload (seen in exploration, before `update_map_files` was on). The final run therefore adds
  its token only after the rule commits (`acme/challenge-after-setup-order.txt`).
- With `update_map_files: true` and `update_map_files_period: 5` in `dataplaneapi.resources`, the API copies runtime entries into
  the map file. In the final run it appeared in the file after about 15 s (`maps/survival-note.txt`, log "map file ... synced
  with runtime entries" at 15-second intervals). A reload taken after the sync keeps the entry (`200`). A reload **before** the
  sync loses it. Lampstand must wait for the file to contain the token (or write the file itself) before a reload that must not lose it.
- Deleting the entry: `DELETE` by key -> `204`; the challenge then answers `404 notfound` (`acme/challenge-after-delete-404.txt`).

**Node check (PROVEN):** the same token answers on both nodes' own addresses (`acme/http01-issue.log`: "lb1 answers", "lb2 answers").

## f. ACME against Pebble with acme-client

Fixtures: `acme/*.log`, `cloudflare/*`. Code: `tests/loadbalancers/images/client/issue.mjs`.

- **HTTP-01 (PROVEN):** the client writes the token to the map on every node, checks each node answers on its own address with
  the right `Host`, then completes the challenge. Pebble validates against the address DNS returns (an A record created through the
  fake Cloudflare API pointing at lb1; Pebble connects on port 80). Certificate issued (2-certificate chain).
- **DNS-01 (PROVEN):** TXT at `_acme-challenge.<zone>` created through the fake Cloudflare API; visible on the zone's
  name server (challtestsrv) before validation; record deleted afterwards (`cloudflare/dns-records-after-runs.txt`: empty).
  **Pitfall we hit:** the value for dns-01 is what `acme-client`'s `getChallengeKeyAuthorization()` already returns
  (`base64url(SHA-256(token.thumbprint))`). Hashing it again gives "Correct value not found for DNS challenge".
- **Wildcard + apex in one order (PROVEN):** both names use the same TXT name, so two TXT values are present at once.
  challtestsrv keeps both (`set-txt` **appends**; we verified two values from two calls). The fake Cloudflare clears and rewrites the
  name's values on each change because of this.
- **Wildcard over HTTP-01 (PROVEN refused):** `no http-01 challenge offered (wildcards need dns01)` (`acme/http01-wildcard-refused.log`).
- **acme-client 5.4.0 assessment:** MIT; published 2024-07-16; last commit 2024-07-17 (repo not archived); 19 open issues, the newest
  opened 2026-06-30 with no maintainer reply seen; dependencies `@peculiar/x509`, `asn1js`, `axios ^1.7.2`, `debug`, `node-forge`.
  The lockfile resolves `axios` 1.21.1 (published 2026-11-09, no advisories in the npm bulk endpoint), `node-forge` 1.4.4.
  **Recommendation:** use it for phase 3, pinned, with the lockfile in the repo; plan a replacement decision (own minimal RFC 8555
  client, or a maintained alternative) before Lampstand ships issuance. `@root/acme` was checked and is older (last release 2020).
- Let's Encrypt staging and production: **not contacted** (by rule).

## g. Certificate storage

Fixtures: `certs/*`, `certs/sni-checks-final.txt`.

- **Create (`POST /storage/ssl_certificates`, multipart `file_upload` + `storage_name`) -> `201`.** The API stores the file under
  a **name it derives from the domain** (asked `http01.lbtrial.test.pem`, stored and returned as `http01_lbtrial_test.pem`).
  Use the returned `storage_name` and `file`. The file is **not served until a reload**: SNI still answered the old certificate
  right after the POST, and the new one after the reload (`certs/lb1-01-*`, `certs/sni-checks`; "SNI now (no reload)" line in the
  exploration log).
- **Replace (`PUT /storage/ssl_certificates/<name>`, `text/plain` body = fullchain + key PEM) -> `200`, no `reload-id`.** The file
  changed and SNI served the new certificate immediately, with no reload (`certs/lb1-02-*`). This is the renewal path.
  (The multipart `POST` and `PUT` forms are not interchangeable: `PUT` with multipart gives `415`.)
- **Live runtime update (`PUT /runtime/ssl_certs/<url-encoded path>`, multipart `file_upload`) -> `200`**, no reload (`certs/*-03-*`).
- **Delete (`DELETE /storage/ssl_certificates/<name>`) -> `202` with a `reload-id`.** The file is removed at once; the running process
  still serves the deleted certificate until the reload.
- **Verifying per node:** `openssl s_client -connect <node>:443 -servername <name>` and compare the serial with the stored file
  (`openssl x509 -serial`). Done for both nodes at the end (`certs/sni-checks-final.txt`).
- **Directory bind default (observed in exploration, not a fixture):** with `bind *:443 ssl crt /etc/haproxy/ssl/`, a name that matches
  no certificate receives the first file in the directory (alphabetical). After the upload of `http01_...` the unknown name got the
  `http01` certificate. Use a crt-list with an explicit default before relying on this (**NOT PROVEN** for crt-list).
- The HTTPS bind needs at least one PEM in the directory (we always had the trial default). Not tested without one.
- Keys are never returned by the API (`GET` returns metadata only: `domains`, `issuers`, `not_after`, `serial`, `sha256_finger_print`).

## h. Runtime server state, stats, versions

Fixtures: `servers/*`, `stats/*`, `info/*`, `info/health.json`.

- Drain, maint, ready: `PUT /runtime/backends/web_default/servers/web2` with `{"name":"web2","admin_state":"drain"|"maint"|"ready"}` -> `200`.
  `maint` gives `operational_state":"down"`; `ready` gives `up` again.
- Read: `GET /runtime/backends/web_default/servers` -> `[{"id","name","address","port","admin_state","operational_state"}]`;
  single server: `GET .../servers/web2`. Socket view: `show servers state web_default` (`servers/show-servers-state-web_default.txt`).
- Stats: `GET /stats/native` -> `{"runtimeAPI":"/run/haproxy/master.sock@1","stats":[{"name":..., "stats":{...}}]}`.
  `GET /stats` returns only a link list.
- HAProxy version: `GET /runtime/info` -> `info.version` (`"3.2.25-0ubuntu0.26.04.2"`). API version: `GET /v3/info` ->
  `api.version` (`"v3.2.21 b1330f53"`). **Both need authentication**: without credentials `/v3/info` gives `401` (`errors/no-auth-401.txt`).
- Health: `GET /v3/health` -> `{"haproxy":"up"}` when `status_cmd` is a bare path to a script that exits 0
  (`/usr/local/bin/chk_haproxy.sh`). With an inline `kill -0 $(cat /run/haproxy.pid)` the API answered `{"haproxy":"down"}` even
  though the process was up (exploration): `status_cmd` is run without a shell.

## i. keepalived failover

Fixture: `keepalived/failover-timeline.txt`, config and check script in `keepalived/keepalived-and-check.txt`.

**PROVEN in containers** (two `NET_ADMIN` containers on a Docker bridge; VRRP multicast worked on the bridge).
- MASTER (priority 150) lb1, BACKUP (100) lb2, VIP 10.211.77.100 on eth0, `vrrp_script` checking
  `socat` against `/run/haproxy/admin.sock` every 2 s, `fall 2`, `weight -60`.
- All HAProxy processes frozen with `SIGSTOP` on lb1: the check failed, lb1 dropped to priority 90, lb2 took the VIP after about 12 s
  (2 failed checks plus the socat timeout). A client request to the VIP was answered by lb2 (`HTTP 301`, the redirect).
- Processes resumed with `SIGCONT`: lb1 took the VIP back after about 7 s (preemption, the default).
- Not tested: a real LAN, VRRP over a switch with multicast filtering, the node being powered off, split brain, or the admin socket
  dying in the way exploration showed after a double failed reload. **That last case matters:** a check on `admin.sock`
  would take a healthy node out of service. Before the guide ships, the check should use the master socket
  (`printf 'show info\n' | socat - UNIX-CONNECT:/run/haproxy/master.sock`). The master socket answered in every exploration case, but
  that check script was **not run** as the keepalived check.

---

## API reference we will use

All paths below are under `https://<node>:5555/v3` and need HTTP basic auth. Responses were captured in the trial (fixture file
in brackets). `?transaction_id=<id>` is required for every configuration change.

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/info` | - | `200` `{"api":{"version":"v3.2.21 b1330f53",...}}` [info/info.json] |
| GET | `/health` | - | `200` `{"haproxy":"up"}` [info/health.json] |
| GET | `/services/haproxy/runtime/info` | - | `200` `{"info":{"version":"3.2.25-...",...}}` [info/haproxy-runtime-info.json] |
| GET | `/services/haproxy/configuration/version` | - | `200` `5` (integer) |
| GET | `/services/haproxy/configuration/raw` | - | `200` JSON string: the file's text |
| POST | `/services/haproxy/configuration/raw?version=N` | `text/plain` file text | `202`, headers `configuration-version`, `reload-id` [config/raw-resync-post.txt] |
| GET | `/services/haproxy/configuration/frontends` / `backends` | - | `200` list [config/*.json] |
| POST | `/services/haproxy/configuration/frontends?transaction_id=T` | `{"name","default_backend"}` | `202` |
| POST | `/services/haproxy/configuration/frontends/{f}/binds?transaction_id=T` | `{"name","address":"*","port":443,"ssl":true,"ssl_certificate":"/etc/haproxy/ssl/"}` | `202` |
| POST | `/services/haproxy/configuration/backends?transaction_id=T` | `{"name","balance":{"algorithm":"roundrobin"}}` | `202` |
| POST | `/services/haproxy/configuration/backends/{b}/servers?transaction_id=T` | `{"name","address","port","check":"enabled"}` | `202` |
| PUT | `/services/haproxy/configuration/backends/{b}?transaction_id=T` | full backend object | `202` |
| POST | `/services/haproxy/configuration/frontends/{f}/http_request_rules/{i}?transaction_id=T` | rule object (see e) | `202`; `400` if invalid |
| PUT | `/services/haproxy/configuration/frontends/{f}/http_request_rules?transaction_id=T` | array of rules (**replaces the list**) | `202`; `400` on a bad element, valid part stays |
| POST | `/services/haproxy/configuration/frontends/{f}/backend_switching_rules/{i}?transaction_id=T` | `{"cond","cond_test","name"}` | `202`; `422` `code 602` without `name` |
| POST | `/services/haproxy/transactions?version=N` | - | `201` `{"_version":N,"id","status":"in_progress"}`; `409` on a stale N |
| GET | `/services/haproxy/transactions/{id}` | - | `200` `{"id","status"}` (`in_progress`, `failed`, `outdated`); `404` after commit or abort |
| PUT | `/services/haproxy/transactions/{id}` | - | `202` `{"status":"success"}`; `400` validation; `406` outdated |
| DELETE | `/services/haproxy/transactions/{id}` | - | `204` (abort) |
| GET | `/services/haproxy/transactions` | - | `200` list (failed and outdated stay until deleted) |
| GET | `/services/haproxy/reloads` | - | `200` `[{"id","reload_timestamp","response","status"}]` (keeps failures and the newest success) |
| GET | `/services/haproxy/reloads/{id}` | - | `200` `{"id","status":"succeeded"|"failed"|"in_progress","response"}` |
| GET | `/services/haproxy/storage/maps` | - | `200` `[{"storage_name","file","description"}]` |
| POST | `/services/haproxy/storage/maps` | multipart `file_upload`, `storage_name`, `description` | `201` |
| PUT | `/services/haproxy/storage/maps/{name}` | `text/plain` file text | `202` + `reload-id` [maps/storage-put-text-plain.txt] |
| GET | `/services/haproxy/runtime/maps` | - | `200` list (`id`, `storage_name`, `file`) |
| POST | `/services/haproxy/runtime/maps/{name}/entries` | `{"key","value"}` | `201`; `409` if the key exists |
| GET | `/services/haproxy/runtime/maps/{name}/entries` | - | `200` `[{"id","key","value"}]` |
| GET / PUT / DELETE | `/services/haproxy/runtime/maps/{name}/entries/{key}` | `{"key","value"}` for PUT | `200` / `200` / `204`; `404` if missing |
| GET | `/services/haproxy/storage/ssl_certificates` | - | `200` list |
| POST | `/services/haproxy/storage/ssl_certificates` | multipart `file_upload`, `storage_name` | `201` metadata; **returned name may differ** |
| PUT | `/services/haproxy/storage/ssl_certificates/{name}` | `text/plain` PEM (fullchain + key) | `200`, live, no reload |
| DELETE | `/services/haproxy/storage/ssl_certificates/{name}` | - | `202` + `reload-id` |
| GET | `/services/haproxy/runtime/ssl_certs` | - | `200` list (`storage_name` is the full path) |
| PUT | `/services/haproxy/runtime/ssl_certs/{url-encoded path}` | multipart `file_upload` | `200`, live |
| GET | `/services/haproxy/runtime/backends/{b}/servers` | - | `200` `[{"id","name","address","port","admin_state","operational_state"}]` |
| PUT | `/services/haproxy/runtime/backends/{b}/servers/{s}` | `{"name","admin_state":"drain"|"maint"|"ready"}` | `200` |
| GET | `/services/haproxy/stats/native` | - | `200` `{"runtimeAPI","stats":[...]}` |

Not used in the plan but present: `/services/haproxy/runtime/acls`, `crt_stores`, `ssl_crt_lists`, and an ACME feature
(`acme_certificate_status` in the schema). Not evaluated; the plan does not use HAProxy's built-in ACME.

## What must change in the plan

1. **Apply (section 5):** a commit's `202` is not success. After every commit, read `GET /reloads/{id}` (the id is not in the
   commit answer; find it as the newest reload after the commit) and treat `failed` as a node that needs repair.
2. **A failed reload leaves the API's model wrong (b).** Mark the node **degraded** and do not build a transaction on it until
   `GET configuration/raw` has been resynced through `POST configuration/raw?version=N` and a reload succeeds. Compare structured
   reads only after that. Keep Lampstand's own record of every reload and its outcome: the API drops most reload entries.
3. **Abort on any error inside a transaction (c).** Any non-2xx answer to an operation means `DELETE` the transaction. Never
   commit a transaction that had an error.
4. **Replace the whole list only deliberately:** `PUT .../http_request_rules` replaces all rules; the drift and apply code must send
   the complete desired list.
5. **Setup (4.1) order:** create the map storage file, then the challenge rules. The rules fail validation without the file.
   Include the 404 rule and the `length gt 0` guard. The HTTPS redirect is guarded with `unless { path_beg /.well-known/acme-challenge/ }`.
6. **Runtime map entries (e):** the guide's node config must set `update_map_files: true`. Before any reload that must keep
   HTTP-01 tokens, wait until the file holds them (about 15 s observed). Otherwise write the file yourself.
7. **Certificates (g):** use the returned `storage_name`, not the requested one. Renewal of an existing name is a `PUT` (live,
   no reload); a new name or a delete needs a reload. Do not rely on a directory bind's default certificate: use a crt-list
   with an explicit default (**not yet tested**).
8. **Health and keepalived checks (h, i):** `status_cmd` is a bare path, no shell. The keepalived check must not depend on the
   runtime socket alone: use the master socket (see i).
9. **Reload command:** `reload_cmd` is **not executed** in master-worker mode (observed: a marker file was not written). The
   reload goes through the API's own mechanism. The guide must not rely on `reload_cmd` to change anything.
10. **Install order (a):** the guide installs HAProxy first, then the `.deb` (`dpkg -i` or `apt-get install ./deb`). Document
    `apt-get install -f` as the recovery if dpkg was run first.
11. **Authentication (a, h):** `/v3/info` also needs credentials. The "version check" in 3.2 uses the auth the node was added with.
12. **Rewritten configuration (d):** the API owns the file after the first change. Comments are not kept in their place, and
    HAProxy logs `defaults unnamed_defaults_1` warnings on each reload. Lampstand must compare parsed content for drift, not text,
    and must not rely on hand-written comments surviving.
13. **Process model (a):** the API runs as root (the package's unit has no `User=`). The plan's "its own user" needs a
    decision and tests before the guide says so (see Limits).
14. **ACME library (f):** decide before phase 3 (see f). The trial used acme-client 5.4.0, pinned.

## Verified setup commands for the user guide

Each step was run in the trial containers; the containers used the same files (`tests/loadbalancers/images/node/`, `scripts/`).
Lines marked UNTESTED were not run in this form.

```sh
# 1. HAProxy (Ubuntu 26.04: 3.2.25)
sudo apt-get update && sudo apt-get install -y haproxy
haproxy -v | head -1

# 2. Data Plane API 3.2.21: fetch, verify, install after HAProxy
V=3.2.21
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/dataplaneapi_${V}_linux_amd64.deb"
echo "bc53be970565567d195444f0d118d1d906a622b4890ada3a57148e6338690c25  dataplaneapi_${V}_linux_amd64.deb" | sha256sum -c -
sudo dpkg -i "dataplaneapi_${V}_linux_amd64.deb"        # or: sudo apt-get install -y ./dataplaneapi_${V}_linux_amd64.deb
dataplaneapi --version

# 3. API certificate (self-signed for the trial; the guide must show the fingerprint and let the operator pin it)
sudo mkdir -p /etc/dataplaneapi/tls && sudo openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -days 3650 -subj "/CN=$(hostname)" -addext "subjectAltName=DNS:$(hostname),IP:<node address>" \
  -keyout /etc/dataplaneapi/tls/server.key -out /etc/dataplaneapi/tls/server.pem
sudo chmod 600 /etc/dataplaneapi/tls/server.key

# 4. Password hash for the userlist (the clear password is generated by Lampstand and never shown again)
openssl passwd -6 -salt "<random 8 chars>" '<password>'

# 5. Files: haproxy.cfg (global master-worker + stats socket + userlist dataplaneapi, as in section a),
#    /etc/dataplaneapi/dataplaneapi.yml (images/node/dataplaneapi.yml), the storage directories
sudo mkdir -p /etc/haproxy/maps /etc/haproxy/ssl /etc/haproxy/general /etc/haproxy/spoe /etc/haproxy/dataplane \
  /var/lib/dataplaneapi/transactions /var/lib/dataplaneapi/backups
# a default PEM in /etc/haproxy/ssl is needed for the HTTPS directory bind (trial: self-signed "trial-default.pem")

# 6. UNTESTED under systemd. The API needs the master socket. The ExecStart the containers used:
#    /usr/sbin/haproxy -W -db -f /etc/haproxy/haproxy.cfg -S /run/haproxy/master.sock -p /run/haproxy.pid

# 7. API under systemd: the packaged unit (verified with systemd-analyze verify)
sudo systemctl enable --now dataplaneapi

# 8. Health check script (keepalived and the health endpoint use it; status_cmd is this bare path)
sudo tee /usr/local/bin/chk_haproxy.sh >/dev/null <<'EOF'      # UNTESTED as typed; the same script is in images/node/chk_haproxy.sh
#!/bin/sh
echo "show info" | socat -t 2 stdio UNIX-CONNECT:/run/haproxy/admin.sock 2>/dev/null | grep -q '^Version:'
EOF
sudo chmod 0755 /usr/local/bin/chk_haproxy.sh
sudo apt-get install -y socat    # the check needs socat (the guide adds it)
# In dataplaneapi.yml: haproxy.reload.status_cmd: /usr/local/bin/chk_haproxy.sh
# (Recommended change after the double-failure finding in b/i: use /run/haproxy/master.sock in this script.)

# 9. Map and certificate storage through the API (what Lampstand will send)
curl -sS --cacert <node cert> -u admin:<pass> -X POST -F 'file_upload=@acme.map' -F 'storage_name=acme.map' \
  https://<node>:5555/v3/services/haproxy/storage/maps

# 10. keepalived (verified in containers; the rendered file is in keepalived/keepalived-and-check.txt)
sudo apt-get install -y keepalived
# /etc/keepalived/keepalived.conf: vrrp_script chk_haproxy -> /usr/local/bin/chk_haproxy.sh (interval 2, fall 2, rise 2, weight -60);
# vrrp_instance VI_1: state MASTER|BACKUP, interface, virtual_router_id, priority (150 / 100), advert_int 1, auth PASS, the VIP, track_script
sudo systemctl enable --now keepalived
ip -br addr show dev <iface>     # the VIP appears on the master only
```

## Limits and what is NOT proven

- **systemd:** not run (no systemd in the containers). The packaged API unit verifies; `systemctl reload`, the systemd reload
  strategy and a HAProxy unit with `-S` are not exercised.
- **Non-root API:** not run. The package runs as root. Making it run as another user needs the reload and master socket to
  be reachable by that user (signals to a root master, or a sudo rule). Untested.
- **Reload command:** `reload_cmd` (custom) was not executed in master-worker mode; other modes not tested.
- **Double failed reload and the admin socket:** observed once in exploration (not a fixture). Not re-run in the final harness.
- **Real network:** keepalived on a LAN with switches; Docker bridge only.
- **Cloudflare:** the fake API implements only what the trial calls, in memory. Real Cloudflare rate limits, error codes and
  `zone` permissions are not tested. No real Cloudflare account was contacted (rule).
- **Let's Encrypt:** Pebble only. Staging and production not contacted (rule). Rate limits not tested.
- **Certificates from a directory bind:** the default-certificate behaviour was observed once, not in the final fixtures.
  crt-list not tested.
- **Package:** version 3.2.21 is two days old at the time of the trial. Newer 3.2 releases are not covered.
- **Concurrency:** one client at a time. Two Lampstand instances or a Lampstand plus a human editing the node are not tested.
- **Plain HTTP on the API port:** not probed separately (the config is HTTPS only).

## Harness facts

- `tests/loadbalancers/compose.yaml` (project `lbtrial`, network 10.211.77.0/24, ports on 127.0.0.1 only: 14000, 15000, 15551, 15552,
  18081, 18082, 18441, 18442, 18787).
- The trial's containers, network and volumes are removed with `scripts/down.sh` (project `lbtrial` only). Nothing else on the
  host was changed; the repo was not committed or pushed (new files only under `tests/loadbalancers/`, `apps/api/test/fixtures/load-balancers/`, `docs/load-balancers-trial.md`).
- Test secrets in the harness (userlist, Cloudflare token) are trial-only values and are in the fixtures on purpose.
