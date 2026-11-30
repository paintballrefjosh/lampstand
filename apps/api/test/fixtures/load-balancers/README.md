# Load balancer fixtures (phase 0 trial)

Real responses from the HAProxy Data Plane API 3.2.21 on HAProxy 3.2.25 (Ubuntu 26.04 containers), the
fake Cloudflare API, Pebble and acme-client, recorded by `tests/loadbalancers/scripts/run-all.sh`
(last full run 2026-11-30). Read them with `docs/load-balancers-trial.md`, which gives the answer to each
question. Regenerate with:

```sh
cd tests/loadbalancers && bash scripts/run-all.sh && bash scripts/down.sh
```

Format: most `.json` and `.txt` files are the request line (a `#` comment with the method, path, node and
time), the request body when there was one, then the response body and the final `HTTP <code>` line from
the trial's `dpapi` helper. Files named `*-201`, `*-202` and so on are named for the status they got.
`.txt` files written with `curl -i` keep the response headers (`reload-id`, `configuration-version`).

The trial's credentials (`admin` / `trial-api-pass-2026`, the Cloudflare token and the userlist hash) are test
values, not secrets, and they appear in the raw configuration files on purpose.

| Folder | What it shows |
|---|---|
| `info/` | `GET /v3/info` (API version), `/v3/health`, runtime info (HAProxy version), configuration version, `operations-v3.2.21.txt` (every method and path in the 3.2.21 specification) |
| `errors/` | Wrong password (401 `unauthorized`), no credentials (401) |
| `config/` | The hand-written start configuration (`raw-start-shipped.cfg`), the same file after one change (`raw-after-one-change.cfg`), the diff between them, the state after the failed reload (API vs file vs running backends, backups), and the resync through `POST /configuration/raw` |
| `txn/` | Transactions: create (201), operations (202, 422), commit (202, 400 validation, 406 outdated), reads (200, 404), abort (204), a stale create (409), a partially rejected list PUT, the commit that fails at reload |
| `reloads/` | A reload record: one succeeded, the bind-conflict failure, and the list |
| `maps/` | Storage map (create by multipart, PUT as text), runtime map entries (create 201, duplicate 409, PUT by key 200, missing key 404, delete by key 204), the survival note (runtime entry synced to the file, then a reload) |
| `acme/` | Challenge responses (through the rules) before and after the redirect, `acme-client` logs for HTTP-01, DNS-01, wildcard + apex, and the refused wildcard over HTTP-01 |
| `certs/` | Storage certificate create (201), replace (200, live), runtime live update (200), delete (202), the storage and runtime lists, and SNI results per node |
| `cloudflare/` | Token verify, zone lookup, DNS record create, update, delete, the record list after the runs, and a wrong token (403, code 10000) |
| `servers/` | Runtime server state: drain, maint, ready (200), server listing, `show servers state` from the socket |
| `stats/` | `GET /stats` (list) and `GET /stats/native` |
| `keepalived/` | The keepalived configuration and check script, and the failover timeline (VIP moves in about 12 s after HAProxy is frozen; back in about 7 s after it resumes) |
| `package/` | `install-on-ubuntu-26.04.txt`: the .deb install on four routes in throwaway Ubuntu 26.04 containers, `systemd-analyze verify` of the packaged unit, and the package's own files |
