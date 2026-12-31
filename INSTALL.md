# Install & operate

## Prerequisites

- **Docker** with the Compose plugin v2.20 or newer (`docker compose version`)
- **git** and **make**
- A free **host port 8100** (configurable via `EXTERNAL_PORT` in `.env`)
- Optionally, a Google and/or Microsoft (Entra) OAuth app for single sign-on — you can
  also run with local accounts only and add OAuth later. It's all configured in the
  browser at `/admin/settings`, not in files.

Want the shortest path instead? Run the [guided installer](#guided-installer) (`./install.sh`), or see [QUICKSTART.md](./QUICKSTART.md).

You do **not** need Node.js or pnpm on the host. Every dev/admin command has a
docker-only equivalent — see [the dockerized commands section](#dockerized-commands-no-node-on-host).

## Guided installer

`./install.sh` is the easiest way to get running. It asks a few questions (multiple choice, or
a value with a sensible default), checks the machine, writes `.env`, then builds and starts
everything, migrates the database and creates the default groups and the `admin` account.
It covers every [deployment shape](#deployment-shapes-single-node-and-multi-node): one server
or several, the bundled database or your own, the bundled object store or your own.

```bash
git clone https://github.com/paintballrefjosh/lampstand lampstand
cd lampstand
./install.sh
```

**Versions.** Every node must run the same code, and the installer checks it:

- At the start it fetches and, if this checkout is behind its upstream, offers to update it (`git pull`,
  fast-forward only, then it restarts itself). It will not touch a checkout with uncommitted changes or commits
  of its own: it says so and carries on.
- An SSH install copies the first machine's files, so every machine runs exactly its version (the build ids are
  compared before anything is built). A `--join` on a machine whose checkout differs offers to check out the
  first node's exact commit (`git fetch`, then fast-forward or check out that commit; never discarding
  uncommitted changes) and carries on with the updated installer. If the first node is at a commit that was
  never pushed, it says so: push it, or use the SSH install.
- If the code changed between two runs (you updated, then ran `./install.sh` again), the steps that depend on
  it (packages, the copies on the other machines, builds, migrations) are redone, and the packages are always
  made fresh: an older package would carry an older commit.

**Requirements.** It checks that `make`, `git`, `tar`, Docker (Compose 2.20 or newer) and permission to use Docker
are there, on this machine and, for an SSH install, on every other machine. For anything missing it explains what
to do and, **only if you agree**, can do it:

- `make`, `git` and `tar` are installed with the machine's package manager (apt, dnf, yum, zypper, apk or
  pacman), using `sudo` (or as root). If `sudo` needs a password, you are asked for it on your terminal (over SSH
  too); with no terminal it needs root or passwordless sudo, and says so instead of hanging.
- Docker: asked separately, **default no**. Yes runs Docker's official script (`curl -fsSL https://get.docker.com
  | sh`) and adds the user to the `docker` group. On this machine you then log out and back in (or `newgrp docker`)
  and run `./install.sh` again; over SSH it reconnects by itself so the new group applies.
- A user that is installed but not in the `docker` group is offered the same group change. A stopped Docker
  service or a Compose older than 2.20 is explained, not changed.

`./install.sh --check-requirements` does only this check and stops. (The Docker script path was not run in
testing: only the package installs and the group/sudo handling were.)

What it asks, in order:

| Section | Questions |
|---|---|
| How | One server, or several behind a load balancer. For several: is this the first machine, or are you adding one (`--join`)? |
| Database | Bundled CockroachDB, or your own YugabyteDB/CockroachDB: host(s), port, name, user, password, encryption (verified, not verified, or none; or paste a URL). For a database cluster you list **every node** (comma separated); the app then connects to whichever answers and fails over by itself, with no load balancer in between. It offers to test the login on each host with a small `postgres` container and tells you which engine answered. |
| File storage | Bundled Garage, or your own S3-compatible store: endpoint, bucket, keys, region, addressing style. On a network file system (NFS/SMB) it asks for a local folder for Garage's metadata, which must be on local disk. |
| Network | The port to serve on; whether to use strict mode for client addresses (recommended, the default: only proxies you name are believed, so a made-up `X-Forwarded-For` cannot step around the sign-in limits); and (several servers, or behind a proxy) your load balancer's addresses for `TRUSTED_PROXIES`, which strict mode requires. With nothing in front of the server, strict mode needs no list. |
| Stack (one server) | The production stack (three database containers when the database is bundled) or the standard one (one). It suggests the standard one below 6 GB of memory. |
| Nodes (several servers) | How many, each node's name and address, a witness if there are two, how much disk each offers for uploads. |
| Upgrades | Whether a site admin may [upgrade from the web interface](#upgrading-from-the-web-interface) (default no). Asked only in a git clone with an `origin` remote. |
| Secrets | Generated for you (`AUTH_SECRET`, the search key). If you are restoring a backup or moving servers it asks for the `AUTH_SECRET` you already have. An existing `.env`'s secrets are kept. |

It then shows a review, and only after you confirm does it write anything. The existing `.env`, if
there is one and it changes, is copied to `.env.bak-<time>` first.

**Several servers.** Run the installer on the first machine; it can install all the others itself.
After the nodes' names and addresses it asks **how the other machines should be installed**:

*Automatically over SSH (the default).* It asks for the install folder on the other machines, an
optional SSH key file, the SSH user and port (once for all, or per machine) and the host to connect to
(it suggests each node's address). It then, for every other machine at once:

1. connects (if a machine wants a **password**, or to trust its host key, **ssh asks you itself**, once per
   machine, at that point: the installer never sees or stores a password; without a terminal, set up keys);
2. checks Docker (Compose 2.20+), `git`, `make` and `tar` are there and the SSH user can use Docker;
3. copies this checkout (with `.git`, so every node computes the same build id; it checks that they match) and
   that node's package, which holds its `.env` and certificates;
4. runs `./install.sh --join` there, which builds and starts that node's database and object store;

then forms the database cluster and the object store here (reading each node's object store id back
itself), migrates and seeds, starts this node, tells the others to start their applications, and **deletes the
packages from every machine**. Each remote machine's output is kept in `.install-remote-<name>.log`. The only
things the other machines need beforehand are SSH access, Docker and the packages above; nothing is installed
for you. Docker's data for a node lives inside its install folder.

*Manually.* The first machine writes a package per other node to
`data/cluster-packages/lampstand-node-<name>.tar.gz` (each holds that node's `.env`, with the secrets, and its
certificates). Copy each to its machine over a channel you trust and, there, with the repository at **the same
commit**, run `./install.sh --join lampstand-node-<name>.tar.gz`. It builds, starts the node's database and object
store and prints the node's object-store id (also in `data/node-id.txt`), then waits. Back on the first
machine it waits until the other nodes' ports answer, forms the database cluster and the object store (asking
you to paste each node's id), migrates, seeds, starts its application and tells you when to press Enter on the
others, which then start theirs. Delete the packages afterwards.

In both cases, finish by adding every node to your load balancer (health check `GET /healthz`). The closing
summary lists the rest: keep `data/cluster-certs/ca.key` safe and off the nodes, firewall the cluster ports,
run NTP.

If you choose to **answer the questions again** (or say no at the review, or pick "enter the details again" after a
failed database test), your earlier answers are the defaults: press Enter to keep each one (a saved password too).

Closing the installer part way is fine: run the same command again and finished steps are skipped
(progress is in `.install-state`, the answers in `.install-answers`, mode 600, and everything it ran
is logged to `.install.log`). `--fresh` forgets the progress.

**Options.**

| | |
|---|---|
| `--join <package>` | Add this machine to a cluster the first machine set up |
| `--answers FILE` | Take answers from `FILE` (`KEY=value` lines) instead of asking; whatever is missing is still asked, and with no terminal a missing answer is an error. Unattended installs and the tests use this |
| `--dry-run` | Ask and validate, write `.env` (and, for a cluster, a preview of each node's `.env` in `data/cluster-packages/preview-*.env`), start nothing and touch no docker |
| `--fresh` | Forget the progress of an earlier run |
| `--check-requirements` | Check (and, if you agree, install) make, git, tar and Docker, then stop |

**Answer keys** (for `--answers`; values are the menu's value, `yes`/`no`, or text):
`SETUP` (`single`|`cluster`), `CLUSTER_ROLE` (`first`|`join`), `DB_MODE` (`bundled`|`external`),
`DB_INPUT` (`parts`|`url`), `DB_ENGINE`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`,
`DB_SSL` (`verify-full`|`no-verify`|`disable`), `DB_SSL_FALLBACK`, `DATABASE_URL`, `DB_TEST`, `S3_MODE`, `GARAGE_META_DIR`, `S3_ENDPOINT`,
`S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_PATH_STYLE`, `EXTERNAL_PORT`, `PROXY_STRICT`, `BEHIND_LB`,
`TRUSTED_PROXIES`, `STACK` (`production`|`standard`), `NODES`, `WITNESS`, `NODE_<n>_ID`, `NODE_<n>_ADDR`
(`host`, or `host:dbport:rpcport` when several nodes share one machine), `NODE_<n>_ROLE`
(`full`|`data`), `CLUSTER_S3_CAPACITY`, `REUSE_SECRET`, `AUTH_SECRET`, `MEILI_MASTER_KEY`, `PEERID_<n>`
(each other node's object-store id), `REMOTE_MODE` (`ssh`|`manual`), `REMOTE_DIR`, `SSH_KEY`, `SSH_USER`,
`SSH_PORT`, `SSH_SAME`, `NODE_<n>_SSH_HOST` / `_SSH_USER` / `_SSH_PORT` / `_SSH_DIR`, `REMOTE_GARAGE_META_DIR`,
`SSH_EXTRA_OPTS` (extra `ssh -o` options), `NODE_<n>_ANS_<KEY>` (an answer for the `--join` run on node *n*),
`AUTO_INSTALL_DEPS` / `AUTO_INSTALL_DOCKER` / `AUTO_DOCKER_GROUP` (yes/no: install missing requirements),
`UPDATE_SELF` (pull a newer version first), `JOIN_UPDATE` (match the first node's commit), `JOIN_COMMIT_OK`, `CONFIRM`,
`NOWAIT` (do not pause for the other machines), and `ENV_<NAME>` to write any `<NAME>=value` to `.env`.

**What it does not do.** It does not set up your HTTPS load balancer, firewall, DNS or NTP; it does
not create the database or the bucket for an external store (it checks the database login, not the
bucket); and it never changes anything outside this folder except an optional local folder for
Garage's metadata. The settings that live in the database (SMTP, sign-in providers, site name) are
configured in the browser afterwards at `/admin/settings`. The manual steps below are what it runs, if
you want to do them yourself or understand a step.

## Quick start (dev)

```bash
git clone https://github.com/paintballrefjosh/lampstand lampstand
cd lampstand
make up                        # auto-generates .env, creates ./data/ bind mounts, starts stack
make migrate                   # applies SQL migrations to the database
make seed                      # seeds default groups + per-module access and the bootstrap admin
make logs                      # tail everything
```

Then open <http://localhost:8100> and sign in with:

| Username | Password |
|---|---|
| `admin` | `admin` |

You will be required to set a new password on first login, and until you do, that sign-in can
reach nothing but the change-password page: the API refuses every other request, reads
included, so the default `admin` / `admin` cannot be used to browse the instance before a real
password is set. After that, runtime configuration
(Google OAuth, SMTP, site name, etc.) lives in the database — edit it at `/admin/settings`,
no file editing needed.

If you ever need the default back (lost password, fresh start): `make reset-admin`. This is
an **explicit** opt-in — `make regression` and the automated tests never touch the admin
user. They use a dedicated `regression-test@local` user that's reset by
`make reset-test-user` (run automatically as the first step of `make regression`).

The dev stack includes:
- Single-node CockroachDB on internal `:26257`, unless you use an external database (see below). Its admin UI runs in insecure mode with no login, so it's published on the host's loopback only, at <http://localhost:8180> (`COCKROACH_UI_PORT`). From another machine, tunnel to it: `ssh -L 8180:localhost:8180 <server>`, then open <http://localhost:8180>. Its logs go to `./data/cockroach-logs`; if `./data` is on NFS, set `COCKROACH_LOG_DIR` to a local-disk path, because an NFS write stall makes Cockroach kill itself.
- Email: no bundled mail sink — configure a real SMTP server in `/admin/settings` (leave `smtp.host` blank to disable email). For local testing, point it at a throwaway SMTP catcher of your choice or your real mail server.
- Garage (S3-compatible object store) on internal `:3900`, with no host port. A one-shot `garage-init` creates its layout, access key and bucket. See [Choosing the object store](#choosing-the-object-store)
- Meilisearch on internal `:7700` (throwaway dev master key, no host port)
- A `monitor` probe worker running the uptime checks

## Choosing a database

The app talks to its database over the PostgreSQL wire protocol and runs on
**CockroachDB** or **YugabyteDB (YSQL)**. Pick one of three setups with `DB_MODE` in `.env`:

| Setup | `.env` | Notes |
|---|---|---|
| Bundled CockroachDB (default) | `DB_MODE=bundled` | Runs inside the stack: one node in dev, three in prod. Nothing else to set. |
| External YugabyteDB | `DB_MODE=external`<br>`DATABASE_URL=postgresql://user:pass@yb-host:5433/lampstand` | YSQL listens on port 5433. Tested on 2024.2 LTS and 2026.1. For a cluster, list every node: see below. |
| External CockroachDB | `DB_MODE=external`<br>`DATABASE_URL=postgresql://user:pass@crdb-host:26257/lampstand?sslmode=verify-full` | Your own cluster, licensed as you see fit. |

You never say which engine an external database is: the app detects it from
`SELECT version()` and adapts. The engine and version show on the Monitoring page's
service health. For an external database:

- **Which schema: always `public`** (plus a `drizzle` schema for the migration journal). Every connection the app
  opens pins `search_path` to `public`, so a schema called like the login or the database (`lampstand_app`, say, which a
  database tool or a DBA may have created) can never capture the tables. Without that pin PostgreSQL's default
  (`"$user", public`) sends unqualified tables to a schema named after the login, and the migrations' own references
  to `"public"."users"` then fail with `relation "public.users" does not exist`. A stray schema of that name is
  harmless now; drop it if it holds tables from an earlier attempt.
- **Create the database first** (`CREATE DATABASE lampstand;`). Migrations create the
  tables but not the database. **The login the dashboard uses must be allowed to create tables in it**: make it
  the owner (`CREATE DATABASE lampstand OWNER lampstand;`), or grant it rights
  (`GRANT ALL ON DATABASE lampstand TO lampstand;` and, connected to that database, `GRANT ALL ON SCHEMA public TO lampstand;`).
  On PostgreSQL 15+ (and YugabyteDB releases based on it) a login that merely connects may not create tables in
  `public`, and the migration stops at its first statement with `permission denied for schema public`. The guided
  installer's connection test checks this and prints these commands.
- **The containers must be able to reach it.** `localhost` inside a container is the
  container itself, so use a hostname or IP that resolves from the Docker network.
- **A migration that stops halfway on YugabyteDB can be re-run.** YugabyteDB applies DDL statement by statement,
  so a migration that fails partway (a network drop, a node restart) leaves its earlier statements applied. The
  migration records where it was, and the next `./install.sh` (or `make migrate`) resumes and skips what is already
  there. The installer retries a migration only while the database cannot be reached, never on any other error,
  and shows the first failure (the migration also prints its failing statement). A database left half-migrated
  by an older version has no such record: on a new install, `DROP DATABASE` and `CREATE DATABASE` it and re-run.
  YugabyteDB can also refuse a table when a small node would exceed its tablet limit ("requested number of tablet
  replicas ... would exceed the allowed limit"): give the nodes more memory, or drop unused databases.
- **YugabyteDB 2024.2 (PG 11 based)** needs the `pgcrypto` extension for
  `gen_random_uuid()`. `make migrate` enables it if the user is allowed to; otherwise
  have the DBA run `CREATE EXTENSION IF NOT EXISTS pgcrypto;` once. Newer YugabyteDB
  releases have it built in.
- **TLS: this app does not read `sslmode` the way `psql` does.** `require`, `prefer` and `verify-ca` all mean
  `verify-full` here: the certificate must be trusted and name the host. So a database with a **self-signed
  certificate or a private CA** fails with `SELF_SIGNED_CERT_IN_CHAIN` (or `DEPTH_ZERO_SELF_SIGNED_CERT`) even though
  `psql ... sslmode=require` connects. Your choices: `sslmode=verify-full` (the safe one, for a certificate from a CA
  the containers trust), **`sslmode=no-verify`** (encrypted, but the certificate is not checked, so an impostor would
  not be noticed: for a self-signed or private-CA database on a network you control), or `sslmode=disable`. The
  guided installer asks which, tests the connection exactly the way the app will, and offers `no-verify` when a
  certificate is untrusted. Put the options in the URL:
  `postgresql://user:pass@db.example.org:26257/lampstand?sslmode=verify-full&sslrootcert=/certs/ca.crt`
  (`sslcert` and `sslkey` for client certificates). Mount the certificate files into the
  `api`, `web` and `monitor` containers. Use `sslmode=verify-full` and name the server by
  **host name**, not IP address, so the certificate can be matched to it: this driver treats
  `require` and `verify-ca` as `verify-full` too, and a server certificate that does not name
  the host you connected to is refused. `sslmode=disable` is for a database on a trusted
  network only.
- **A database that is a cluster: list every node in the URL.** Put all the hosts in the one
  `DATABASE_URL`, comma separated, the same syntax `psql` accepts:
  `postgresql://user:pass@yb1:5433,yb2:5433,yb3:5433/lampstand?sslmode=verify-full`. Each new connection
  goes to the host with the fewest connections from that process, so the load spreads over the nodes;
  a host that refuses or does not answer is left out for 5 seconds (doubling to 60 on repeated
  failures) and the attempt is retried on another; a process that starts while one node is down
  still starts. **No load balancer, proxy or virtual IP is needed in between**, and it works the
  same for YugabyteDB and CockroachDB. The list is exactly what you write: a node you add later
  has to be added to the URL (and the nodes restarted) before it is used, and with only one host
  listed that host is a single point of failure unless its address is a load balancer's. The
  [guided installer](#guided-installer) asks for all the hosts. (YugabyteDB's own "smart driver"
  discovers the nodes itself, but it was tried and left out: against a real three node cluster its
  failover hung for good in three of five runs, see docs/multi-node.md.)
- **A host that hangs rather than fails.** A node that loses power or hangs does not close its
  connections, and without a timeout the statements on them would wait for TCP to give up, which
  takes many minutes. Every statement therefore has `DB_QUERY_TIMEOUT_MS` (default 60 seconds) to be
  answered; after that the connection is dropped and a statement that is safe to repeat is retried
  on another host. Set it in `.env`; migrations ignore it.
- **What the app does when a database node fails.** Every process opens its connections
  through one shared factory: a broken idle connection is replaced rather than crashing the
  process, connections are named (`lampstand-api`, `lampstand-web`, `lampstand-monitor`) so you can
  see them in the database's session list, they are recycled every 30 minutes so they move to
  live nodes after a failover, and statements that are safe to repeat are retried
  automatically (anything that never reached the database or was rolled back, and plain reads
  whose connection broke). A write whose outcome is unknown is **never** retried: it fails
  and the user retries it. In a test that killed one node of a three-node CockroachDB behind
  a load balancer under load, nothing was lost or duplicated and almost nothing failed; with
  the whole database down, requests failed for as long as it was down and the app recovered
  about six seconds after it came back, without a restart.
- **Backups are yours.** `make db-backup` only covers the bundled database; use
  `ysql_dump` or `cockroach BACKUP` for an external one.

`scripts/compose.sh` reads `DB_MODE` and `DATABASE_URL`, switches the bundled database
(the `bundled-db` compose profile) on or off, and runs `docker compose`. Every `make`
target goes through it. If you run compose by hand, use the script
(`scripts/compose.sh ps`, `scripts/compose.sh --prod up -d`), or export `DATABASE_URL`
yourself and add `--profile bundled-db` for the bundled database.

Switching an existing install between databases moves no data. Export from the old one
and import into the new one with that engine's tools before changing `DB_MODE`.

## Choosing the object store

Uploaded files (wiki attachments, note images, ticket attachments) live in an S3-compatible
store. Pick one of two setups with `S3_MODE` in `.env`, the same way as `DB_MODE`:

| Setup | `.env` | Notes |
|---|---|---|
| Bundled Garage (default) | `S3_MODE=bundled` | Runs inside the stack. Nothing to configure: its access key and internal secret are derived from `AUTH_SECRET`. |
| External S3-compatible store | `S3_MODE=external`<br>`S3_ENDPOINT=https://s3.example.org`<br>`S3_ACCESS_KEY=...`<br>`S3_SECRET_KEY=...`<br>`S3_BUCKET=lampstand-files` | AWS S3, Backblaze B2, your own MinIO or Garage. The bundled MinIO is not started. |

**About the bundled Garage:**

- It is [Garage](https://garagehq.deuxfleurs.fr), a small S3-compatible store built for self-hosting,
  one node here (a cluster of them in a multi-node setup). It replaced MinIO, whose images are no longer
  published to Docker Hub or quay.io, so a new host could not have pulled them.
- **Its access key is derived from `AUTH_SECRET`** (a Garage key must be `GK` plus 24 hex characters, so it
  cannot be chosen freely). Changing `AUTH_SECRET` therefore also changes the store's key: the next start
  imports the new one, and uploads keep working. You can set `S3_ACCESS_KEY` / `S3_SECRET_KEY` yourself,
  but only in Garage's format; `scripts/compose.sh` refuses anything else.
- **Its metadata database must be on local disk, not NFS or SMB.** It is an LMDB database; on a network
  filesystem it can be silently corrupted. The container refuses to start if `GARAGE_META_DIR` (default
  `./data/garage/meta`) is on one. If `./data` is a network share, set `GARAGE_META_DIR` in `.env` to a local
  folder (like `COCKROACH_LOG_DIR`). The data blocks (`./data/garage/data`) may be on the share.
- Nothing is published on the host: the S3 API (`garage:3900`) is only on the stack's network.

**Moving from MinIO to Garage** (an install made before this change keeps its files in `./data/minio`):

```bash
scripts/compose.sh build garage
scripts/compose.sh up -d garage garage-init      # starts Garage next to the old MinIO, which keeps running
scripts/s3-copy.sh --from-minio --to-bundled     # the bulk of it, while users keep working
scripts/compose.sh stop api web                  # no more uploads
scripts/s3-copy.sh --from-minio --to-bundled     # the last few files; verifies every copied object by SHA-256
scripts/compose.sh up -d api web                 # the app now uses Garage
```

Check the files open in the app, then `docker stop` the old `<project>-minio-1` container (`docker rm` it when
you are sure). `./data/minio` is left alone: delete it when you no longer need the rollback. The old
MinIO images can no longer be pulled, so on a host that does not already have them there is no way to read
`./data/minio` again; keep a copy of the images (`docker save minio/minio:latest minio/mc:latest`) if you
want that rollback. `scripts/compose.sh up` warns if it finds `./data/minio` with files in it and an empty Garage.

For an external store:

- **Create the bucket first.** The app tries to create it on the first upload, but that needs
  permission most access keys do not have. `Monitoring` shows the storage as *degraded* with a
  message until the bucket exists.
- **`S3_ENDPOINT`** is `host[:port]` or a URL with no path. `https://` turns TLS on (or set
  `S3_USE_SSL=true`); a contradiction between the two is refused at start. A store with a
  private CA needs the CA given to the containers (`NODE_EXTRA_CA_CERTS`).
- **`S3_PATH_STYLE`** defaults to `true` (`host/bucket/key`), which MinIO, Garage and most
  self-hosted stores need. Set it to `false` for virtual-hosted addressing (`bucket.host/key`),
  which is what AWS S3 prefers. Only path-style has been tested here, against Garage and MinIO.
- **`S3_REGION`** (default `us-east-1`) and **`S3_SESSION_TOKEN`** (temporary credentials) are
  there if the store needs them.
- The old names (`MINIO_ENDPOINT`, `MINIO_BUCKET`, `MINIO_REGION`, `MINIO_USE_SSL`, and
  `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` as the keys) are still read when the `S3_*` one is not
  set, so an existing `.env` needs no change. Keys may contain `/`, `+` and `=`.
- Uploads are stored under `attachments/` and database backups (below) under `db-backups/`.

**Moving an existing install onto an external store** (`scripts/s3-copy.sh`, which copies and
then proves the copy by hashing every object it copied at both ends; it never deletes anything
and is safe to run repeatedly):

```bash
# 1. The bulk of it, while users keep working:
scripts/s3-copy.sh --to-endpoint https://s3.example.org \
    --to-access-key AKIA... --to-secret-key ... --to-bucket lampstand-files
# 2. Stop uploads, then the final pass (copies the last few files and verifies):
scripts/compose.sh stop api web
scripts/s3-copy.sh ...same flags...
# 3. Put S3_MODE=external and the S3_* lines in .env, then:
scripts/compose.sh up -d
```

`--dry-run` shows what would be copied, and `--from-endpoint ... --from-access-key ...
--from-secret-key ...` copies between any two stores. The same script moves files into a
Garage cluster later.

## Deployment shapes: single node and multi node

There are four supported shapes. You choose one with configuration; the app is the same.

| | Bundled database | Remote database |
|---|---|---|
| **Single node** | **A.** One host runs everything, including CockroachDB | **B.** One host runs the app; you run the database |
| **Multi node** (2 or more) | **C.** Every node runs the full stack including a local CockroachDB; the databases form one cluster | **D.** Every node runs the app; you run the database cluster |

> **Status.** Shapes **A and B** are the long-standing single node installs. **Shapes C and D**
> (several nodes behind your load balancer, with a bundled or your own database) are implemented
> and have been run end to end on one host (`tests/cluster/`): C as a simulated three node cluster,
> D as two nodes behind a load balancer sharing a database and an object store they do not run,
> on both CockroachDB and YugabyteDB, including the full smoke and browser suites through the
> balancer, a node being killed, a lost database majority, a rolling upgrade, replacing a node and
> backups and restores across nodes. What that does not cover is several real machines: no network
> latency, partitions or asymmetric failures were tried. The design and work breakdown are in
> [docs/multi-node.md](docs/multi-node.md).

### Single node (shapes A and B)

Shape A is the default (`DB_MODE=bundled`). Shape B is `DB_MODE=external` with
`DATABASE_URL` pointing at your own CockroachDB or YugabyteDB, as described in
[Choosing a database](#choosing-a-database).

What each survives:

| Shape | Survives | Does not survive |
|---|---|---|
| **A**, dev compose (one Cockroach node) | A container restart | Disk loss, host loss, DB corruption |
| **A**, prod compose (three Cockroach containers) | A Cockroach container dying, or one node's data directory being lost | Host loss, or loss of the disk behind `./data/` (all three share it) |
| **B**, external multi-host database | Loss of any one database host (if the cluster has 3+ hosts and a stable address in front, below) | Loss of the app host: restore it from backup |

The prod compose file's three Cockroach containers are a cluster for process-level
resilience only. They run side by side on one host under one project directory, so treat
the host as a single failure domain.

**Putting a multi-host database behind shape B.** List every database node in
`DATABASE_URL` (`postgresql://user:pass@db1:5433,db2:5433,db3:5433/lampstand`): the app spreads its
connections over them and moves to another when one fails, with nothing in between (see
[Choosing a database](#choosing-a-database)). A TCP load balancer or virtual IP in front of the
nodes, with its address as the single host, works too. CockroachDB nodes listen on `:26257`,
YugabyteDB YSQL on `:5433`. Pointing at just one node leaves that node as a single point of
failure even though the cluster behind it is redundant. Use at least 3 database hosts, and create
the database (and `pgcrypto` on YugabyteDB 2024.2) as described under "Choosing a database".
Replication is not a backup.

#### What is not redundant on a single node

These run as one container on the app host. Losing the host, or the container's data
directory, takes the feature out until you restore it.

| Service | What it holds | If it is lost |
|---|---|---|
| `meilisearch` | Search indexes | Search is unavailable. Nothing is lost: the indexes are derived from the database, and the admin **Reindex** button rebuilds them. |
| `garage` (when `S3_MODE=bundled`) | Uploaded files (wiki attachments, note images) | **Real data loss** if `./data/garage/data/` or the metadata folder (`GARAGE_META_DIR`, default `./data/garage/meta`) is gone. Both are needed for a restore, and the `tar` of `data/` covers them only if the metadata folder is inside it. With `S3_MODE=external` the store is yours to run and back up, and this service is not started. |
| `proxy` (Caddy) | Ingress on `:EXTERNAL_PORT` | The site is down. Stateless. |
| `web` | Next.js UI | The UI is down. Stateless. |
| `api` | REST, WebSocket, and all background work | The API, realtime and every background job are down. |
| `monitor` | Uptime probe worker | Service monitors stop probing, so down services are not detected. |

To recover the app host, bring the same `.env` (especially `AUTH_SECRET`) and the `data/`
backup onto a new machine and run `scripts/compose.sh --prod up -d --build`. With an
external database (shape B) the database itself is already off the host.

#### Adding nodes to a single node install

Do not add a second `api` or `monitor` container by hand (for example
`docker compose up --scale api=2`) or point a second host at the same database as if it were
a single node install: the nodes would not know about each other's certificates, object
store or load balancer. Multi node is its own mode, `DEPLOY_MODE=cluster`, set up as
described under [Multi node](#multi-node-shapes-c-and-d). A single node install keeps
working as it is; it cannot be converted in place, see
[Converting a single node install](#converting-a-single-node-install-to-a-cluster).

### Multi node (shapes C and D)

#### How it works

- **An upstream load balancer that you provide**, outside this project, spreads traffic
  across the nodes. **Any node's web front end and API can serve any read or write.** There
  is no primary node and no session stickiness.
- **Nodes are peers.** Work that must run once at a time (polling, schedulers) is shared
  out between nodes with leases kept in the database. If a node stops, its work moves to
  another node within about 30 seconds.
- **The database is the only shared state the app itself depends on.** There is no Redis:
  realtime updates, cache invalidation, the outgoing mail queue and the sign-in rate limit
  all go through the database, so there is nothing else to cluster.
- **Search is per node.** Each node runs its own Meilisearch (it cannot be clustered), and
  every index is rebuilt from, and kept in step with, the database: a change made on one node
  is applied to the others' indexes within a second or two, and a new node builds its index
  from the database when it starts. The UniFi and DNS entries are read by one node and shared
  through the database, so no other node needs to reach those systems to search them. Search
  is eventually consistent across nodes: something created on one node may be missing from a
  search served by another for a moment. The admin **Reindex** button rebuilds the index on
  every node.
- **Uploaded files live in an S3-compatible store** shared by all nodes: Garage, clustered
  across the nodes, in shape C; your own S3 endpoint in shape D (or shape C if you prefer).
- Realtime updates made on one node reach browsers connected to another within about a
  second.

#### Requirements

- **Load balancer**: terminates HTTPS and forwards HTTP to each node's `:EXTERNAL_PORT`;
  needs **no sticky sessions** but must pass **WebSocket upgrades** (realtime is WebSocket
  only: the pages that use it also refresh on a timer, so a client that cannot open a
  WebSocket still works, just less instantly); passes the
  original `Host`; sets `X-Forwarded-For` and `X-Forwarded-Proto`; health-checks each node at
  `/healthz` (200 with the node's name in an `X-Lampstand-Node` header while the node's API can
  reach its database, 503 when it cannot, and 503 "draining" while the node is drained).
- **Trusted proxies**: in Admin > Settings > Authentication, list your load balancer's
  addresses under "Trusted proxies" (`10.0.0.0/24`) and switch on "Strict proxy mode" if it
  adds to `X-Forwarded-For` rather than replacing it (nginx, HAProxy and most cloud load
  balancers add). The site then reads the header from the right and takes the first address
  that is not one of yours, so audit rows and the rate limits see the real client IP and a
  forged header cannot change it. With nothing in front of the site, leave the list empty and
  switch strict mode on. "Test proxy settings" tries both values on your own connection before
  you save them. Left as it is (empty, strict off), the first entry wins, which a
  client can forge; Admin > Security says so and shows the addresses your own request came
  through. `TRUSTED_PROXIES` in `.env` (the older way to set this) still works while the
  setting is blank. The guided installer asks about strict mode and, when you choose it, the
  first seed switches the setting on (`SEED_TRUSTED_PROXIES_STRICT` in `.env`; it never
  overrides a value already set).
- **The same build on every node.** Give every node the same `AUTH_SECRET` and the same
  build: the web app's page scripts and Server Actions are named by the build, so a page
  served by one node and a request answered by another must come from the same one. Either
  build once and run that image everywhere (`scripts/release.sh`, which prints the
  `BUILD_ID`/`API_IMAGE`/`WEB_IMAGE`/`MONITOR_IMAGE` lines for each node's `.env`), or build
  **the same clean commit** on each node (the build id comes from the commit, so the builds
  are byte-for-byte alike). A working tree with uncommitted changes gets a build id specific
  to those changes, so two nodes match only if the changes are identical.
- **Time**: NTP on every node. CockroachDB nodes shut themselves down if their clocks drift.
- **Network position**: whichever node holds a lease does the polling, so **every node that
  can run background jobs must reach** UniFi, switches, printers, UPS, DNS and monitored
  hosts. Set `BACKGROUND_JOBS=off` on a node that cannot.
- **Low latency between nodes** (one LAN or a fast link). The database waits for a majority
  of nodes on every write, so a slow link between sites makes the whole app slow.
- **Ports between nodes** (shape C), the only ones besides `EXTERNAL_PORT` that a node
  publishes, on `CLUSTER_BIND_ADDR` (default every interface: set it to the cluster network's
  address if the host has several): `CLUSTER_DB_PORT` (default `26257`, the database) and
  `CLUSTER_S3_RPC_PORT` (default `3901`, the object store). Firewall both to the other nodes
  only. `CLUSTER_S3_API_PORT` is off unless you set it, for moving files in or out.

#### How many nodes

A database cluster needs a majority to keep working, which decides what extra nodes buy:

| Nodes | Database and object store | Meaning |
|---|---|---|
| 2 | **No failover.** Losing either node stops writes | Two front ends for capacity and rolling upgrades, not for availability |
| 2 + a `data` witness | Survives losing one node | The cheapest real HA: a third small host (`NODE_ROLE=data`) that runs only the database and object store |
| 3 or more | Survives losing one node (two with 5+) | Full HA |

The object store's replication factor is fixed when the cluster is created, so decide the
node count before first start.

#### Shape C: bundled database on every node

Every node runs the whole stack, including one CockroachDB and one Garage; the databases form
one cluster and so do the object stores.

**What you need**: 2 or more hosts (3, or 2 plus a [witness](#a-witness-node), for real
failover), the same repository checkout or the same release images on each, Docker, NTP, and
the [ports](#requirements) open between them. The examples use three nodes, `10.0.0.11`,
`.12` and `.13`.

1. **`.env` on every node.** The shared secrets are the same on every node (`AUTH_SECRET`,
   `MEILI_MASTER_KEY`); the cluster settings differ per node:

   ```
   DEPLOY_MODE=cluster
   NODE_ID=node-a                     # node-b, node-c ...
   NODE_ADDR=10.0.0.11                # this node's own address, as the others reach it
   CLUSTER_PEERS=10.0.0.12,10.0.0.13  # the OTHER nodes' addresses
   ```

   Everything else keeps its default (`.env.example` lists the optional settings). The
   database password, the object store's keys and its internal secret are all derived from
   `AUTH_SECRET`, so there is nothing more to generate or copy.

2. **Certificates, once.** The database runs in secure mode: its port is published on the
   host network, so nodes and clients must authenticate. On any one machine (keep that
   machine's `data/cluster-certs/ca.key` safe, and off the nodes), give it every node's
   address:

   ```bash
   scripts/cluster.sh init-certs 10.0.0.11 10.0.0.12 10.0.0.13
   ```

   This writes one bundle per address under `data/cluster-certs/`. Copy each bundle to its
   node (copy the directory `data/cluster-certs/10.0.0.12/`, never `ca.key`) and, on each node,
   install it:

   ```bash
   scripts/cluster.sh install-certs path/to/10.0.0.12
   ```

3. **Start the database and object store on every node.** This does not start the application
   yet (it cannot run on an empty database):

   ```bash
   scripts/cluster.sh start-data
   ```

4. **Initialize the database, once, on one node:**

   ```bash
   scripts/cluster.sh init-db
   ```

   This forms the cluster, creates the `lampstand` database and the application's database user.
   Then check that every node joined: `scripts/cluster.sh db-members 3` (your node count) waits for it. A
   node that was started long before the first one can wait for ever without joining; if one did not,
   run `scripts/compose.sh --prod restart cockroach` on it and it joins at once. (The guided installer does
   this check, and the restart, for you.)

5. **Form the object store, once.** Each node has an id; the first node needs the others':

   ```bash
   # on every node except the first: print its id
   scripts/cluster.sh node-id               # -> 5c1f...@10.0.0.12:3901
   # on the first node, once, with those ids:
   scripts/cluster.sh garage-bootstrap 5c1f...@10.0.0.12:3901 9ab2...@10.0.0.13:3901
   ```

   This connects the nodes, spreads the data across all of them (3 copies of every file with
   three or more nodes, 2 with two: the count is fixed from now on), and creates the bucket
   and the application's access key.

6. **Migrate and seed, once, on one node:**

   ```bash
   scripts/cluster.sh migrate
   scripts/cluster.sh seed
   ```

7. **Start the application on every node:**

   ```bash
   scripts/cluster.sh up
   ```

8. Add each node to the load balancer (health check `/healthz`). Sign in as `admin` / `admin`,
   change the password, and configure SMTP and sign-in providers under `/admin/settings`.

`scripts/cluster.sh status` on any node shows its health check, the database members and the
object store nodes as that node sees them.

**What is published, and what is not.** Besides `EXTERNAL_PORT`, each node publishes the
database port (`CLUSTER_DB_PORT`, default 26257) and the object store's RPC port
(`CLUSTER_S3_RPC_PORT`, default 3901) on `CLUSTER_BIND_ADDR`, for the other nodes. Everything
else stays inside the stack: the object store's S3 port and admin port, the database's admin UI
(it listens on the container's loopback), Meilisearch. Each application talks to the database
and object store on its own node. The database verifies certificates (`sslmode=verify-full`)
against your CA and the application signs in with a password; node to node traffic uses mutual
TLS. The object store's RPC is authenticated and encrypted with the secret derived from
`AUTH_SECRET`.

#### Shape D: remote database on every node

1. Provide the database (CockroachDB or YugabyteDB) with a stable address in front of it, as for
   shape B, and create the `lampstand` database (and `pgcrypto` on YugabyteDB 2024.2).
2. Provide an S3-compatible bucket and credentials (`S3_MODE=external`; the bucket must exist),
   or run the bundled object store as for shape C (then each node also needs `NODE_ADDR` and
   `CLUSTER_PEERS`, and step 5 of shape C applies).
3. On every node: `.env` with the shared secrets (`AUTH_SECRET`, `MEILI_MASTER_KEY`),
   `DEPLOY_MODE=cluster`, a different `NODE_ID`, `DB_MODE=external`, `DATABASE_URL` and the S3
   settings. With an external database and an external object store nothing else is needed: no
   `NODE_ADDR`, no `CLUSTER_*`; nodes find each other through the database. Set `TRUSTED_PROXIES`
   to your load balancer's addresses.
4. Once, on one node: `scripts/cluster.sh migrate` and `scripts/cluster.sh seed`.
5. On every node: `scripts/cluster.sh up`. Add each node to the load balancer (health check
   `/healthz`).

`tests/cluster/shape-d.sh up cockroach|yugabyte` builds exactly this on one host (two app nodes,
a throwaway database and a standalone Garage as "your" services, and a stock Caddy as the load
balancer) and `tests/cluster/shape-d.sh test` runs everything against it.

#### Certificates (shape C)

`init-certs` makes a certificate authority (valid 10 years) and, per node, a certificate
valid for 5 years for the node's address, the in-stack name `cockroach`, `localhost` and
`127.0.0.1`, plus a client certificate for the `root` database user that the scripts use. The
application does not use client certificates: it trusts the CA (`ca.crt`) and signs in with a
password. `ca.key` is the only thing that can create more; keep it, and a copy of it, off the
nodes.

**Renewing node certificates** (before they expire, or if one leaks): run `init-certs` again on
the machine that holds the CA, with the same addresses (it keeps the CA and issues new node
certificates), install each new bundle on its node, and tell the database to reload it, which
needs no restart:

```bash
scripts/cluster.sh init-certs 10.0.0.11 10.0.0.12 10.0.0.13
scripts/cluster.sh install-certs path/to/10.0.0.12      # on each node
scripts/compose.sh --prod kill -s HUP cockroach         # on each node: reload, no restart
```

The CA itself is not rotated by these steps; renewing it means issuing a new CA and having
nodes trust both while certificates are swapped (the CockroachDB documentation on certificate
rotation describes the method). Plan that for well before the 10 years are up.

#### Adding a node

The object store's copy count (2 or 3) is fixed, but more nodes spread the same copies thinner
and the database rebalances by itself.

1. On the machine with the CA: `scripts/cluster.sh init-certs <new address>`; install that
   bundle on the new node (`install-certs`).
2. The new node's `.env`: the shared secrets, `DEPLOY_MODE=cluster`, its own `NODE_ID` and
   `NODE_ADDR`, and `CLUSTER_PEERS` naming the existing nodes. Add the new node's address to
   `CLUSTER_PEERS` in the other nodes' `.env` (they read it the next time they start).
3. `scripts/cluster.sh start-data`: its database joins the cluster by itself.
4. Join the object store, giving the id of any existing node (`scripts/cluster.sh node-id` on
   it):

   ```bash
   scripts/cluster.sh garage-join 5c1f...@10.0.0.12:3901
   ```

5. `scripts/cluster.sh up`, then add it to the load balancer.

#### Replacing a node that was lost

A node whose disks are gone, rebuilt as a machine with the same address, `.env` and certificate
bundle but empty data directories:

1. `scripts/cluster.sh start-data` on the new machine. Its database joins as a new member; the
   old one shows as not live in `scripts/cluster.sh status` (on any other node), and so does the
   old object store node under "failed nodes".
2. Remove the lost database member (the id is in `status`). This waits until the cluster
   declares the member dead, five minutes by default, and then moves its replicas:

   ```bash
   scripts/cluster.sh db-remove-node 3
   ```

3. Join the object store in the lost node's place, in one step, giving a healthy node's
   `node-id` and the lost node's id from `status`:

   ```bash
   scripts/cluster.sh garage-join 5c1f...@10.0.0.12:3901 --replace 40688d89e534a8e9
   ```

4. `scripts/cluster.sh up`.

The uploaded files are copied back onto the new node from the other copies in the background.
With two nodes and no witness the cluster has no majority while one is gone, so writes stop
until it is back; the steps are the same once a node is reachable again.
`tests/cluster/replace-node.sh` runs exactly this on a simulated cluster.

#### Removing a node for good

While the node is still running: `scripts/cluster.sh db-remove-node <id>` (the database moves
its replicas away) and `scripts/cluster.sh garage-remove-node <id>` (the object store moves its
copies away; it refuses if fewer nodes than the copy count would remain). Then stop the node,
take it out of the load balancer, and out of the other nodes' `CLUSTER_PEERS`. Keep the node
online until its data has moved (`scripts/cluster.sh status`).

#### A witness node

`NODE_ROLE=data` in a node's `.env` makes it a witness: it runs only the database and object
store, no application, and is not in the load balancer. Two application nodes plus a witness
(a small third host) survive losing any one of the three; without it, two nodes do not. Use
`scripts/cluster.sh start-data` on it (`up` does the same for a witness).

#### Backups

`make db-backup-s3` / `scripts/db-s3.sh --prod backup` back the database up into the object
store, which holds copies on several nodes, so any node can restore it. In a cluster the SQL
runs on the local node over its certificates. A restore replaces the database for everybody,
so it refuses to run while another node's application is up: stop it on the others
(`scripts/compose.sh --prod stop api web monitor`), run `scripts/db-s3.sh --prod restore
--confirm` on one node, and start the others again (`scripts/cluster.sh up`). The restore hands
the restored tables to the application's database user. Uploaded files are protected by the
object store's copies, not by that backup: back the whole store up separately (for example
`scripts/s3-copy.sh` to another store) if losing every node at once is a risk you take.

#### Converting a single node install to a cluster

This is not done in place: the single node's bundled database is insecure and a cluster's is
secure, and the object store becomes a cluster. Build the cluster next to the old install and
move the data across. Use the same `AUTH_SECRET` in both, since encrypted settings (SMTP
password, OAuth secrets) are readable only with it, and the object store keys are derived from
it too.

1. On the old install: `scripts/db-s3.sh --prod backup` (or without `--prod` on a dev stack).
2. Set up the cluster as in shape C **up to and including step 5** (certificates, start-data,
   init-db, garage-bootstrap). Do not migrate or seed.
3. Copy the uploaded files and the backup (they share one bucket) into the cluster's store.
   Set `CLUSTER_S3_API_PORT=3900` in one cluster node's `.env` and recreate its object store
   (`scripts/compose.sh --prod up -d garage`) so that its S3 port is reachable; then, on the old
   host, with the keys that `scripts/compose.sh --prod --s3-env` prints **on that cluster node**
   (the same two keys the old install uses, because they come from the same `AUTH_SECRET`):

   ```bash
   scripts/s3-copy.sh --prod --to-endpoint http://10.0.0.11:3900 \
       --to-access-key GK... --to-secret-key ... --to-region garage
   ```

   Run it again after stopping the old application for the final pass (it only copies what is
   missing, and verifies by content). Then take `CLUSTER_S3_API_PORT` out of `.env` and
   recreate that node's object store again.
4. On one cluster node: `scripts/db-s3.sh --prod restore --confirm`. Then
   `scripts/cluster.sh migrate` (applies any newer migrations), and `scripts/cluster.sh up` on
   every node.
5. Point the load balancer at the cluster nodes and retire the old install.

The pieces are each exercised by the test suite (the backup and restore with its hand-over of
the restored tables, the copy between stores, the cluster itself), but the conversion as a
whole has not been run on a real install: do it on a copy first. Use `--prod` on `s3-copy.sh`
and `db-s3.sh` only when the old install is the production stack.

#### Operating a multi node deployment

- **Upgrades go one node at a time**: `scripts/upgrade.sh` does the steps below for the node it runs on
  (see [Upgrading](#upgrading)); by hand: run migrations once, then for each node
  `scripts/cluster.sh drain` (its `/healthz` answers 503 and the load balancer stops sending
  new requests; requests and WebSocket connections already open are not cut, so wait for them
  to finish), upgrade it, `scripts/cluster.sh undrain`, and wait for the load balancer to see
  it healthy before the next. `scripts/cluster.sh status` shows a node's health check and
  whether it is drained. Every migration must work with the previous release, because for a
  while nodes run different versions. A browser tab left open across an upgrade may need a
  reload (it loads scripts named by the old build, and its realtime connection, which
  predates the WebSocket-only change if you are upgrading from an older release, is
  refused until it does). Destructive schema changes ship across two releases.
- **A node fails**: the load balancer stops sending it traffic, and its background jobs move
  to another node within about 30 seconds (measured: a killed node's leases expired within 10
  seconds). Rejoining it is automatic: start it again. A node whose database has lost its
  majority answers `/healthz` with 503 within a few seconds, so the load balancer stops using
  it, instead of keeping it in rotation while every request hangs.
- **Backups**: [Backups and restores in the app](#backups-and-restores-in-the-app-admin--backups)
  works the same in every shape (it reads and writes rows, so it does not care which database
  or how many nodes) and is stored in the shared object store, so any node can restore it. The
  operator-level database backups under [Backups](#backups) are for shape C (the object-store form);
  in shape D they are your database's own tooling.
- **Visibility**: **Admin > Cluster** lists every app node (status, address, build, when it started
  and last checked in), which node leads each background job (and how often a job has changed hands),
  the database (engine, answer time), the object store (and, for the bundled Garage, each of its nodes:
  up or down, zone, disk free) and a list of problems: a node that stopped checking in, nodes on
  different builds (expected only during a rolling upgrade), a job nobody leads, a slow or unreachable
  database or store. It refreshes every few seconds. A node that crashes stays listed as stopped, with
  a **Forget** button, until it returns or an hour has passed; one that is stopped cleanly removes itself.
  The node that notices a stop notifies the administrators (the `cluster.node_down` notification kind;
  silenced by maintenance mode), and again when the node is back. `scripts/cluster.sh status` shows the
  same from a shell.
- **Known behaviors**:
  - **Your own writes are visible on every node.** After a change the answering node sends its cache
    invalidations before it replies and sets a ten second cookie (`lampstand_rv`); a request carrying the
    cookie that lands on another node makes that node catch up first, so changing a password, a setting or
    a profile is seen by the very next page whichever node serves it. A client that does not keep cookies
    (a script with an API token) sees another node's change within about a second instead.
  - Realtime updates from another node can arrive up to a second later; search can lag by a second or
    two across nodes; the general API rate limit is per node (the sign-in limit is cluster-wide); a
    mail may be sent by a different node than the one that accepted the request.
  - Nodes' clocks must agree to within a fraction of a second (NTP): the cookie compares times.

#### Trying it on one machine

`tests/cluster/` simulates clusters on a single host, each node a copy of the repository with its own
`.env`, data and compose project, so the real scripts are what runs:

- `sim.sh up 3` builds shape C (three nodes), `failover.sh`, `replace-node.sh`, `witness.sh`,
  `restore-node-death.py`, `backup-restore.sh`, `verify-restore.sh` (restores a real backup from elsewhere and
  compares every node with the file) and `cross-node.mjs` exercise it;
- `shape-d.sh up cockroach|yugabyte` builds shape D and `shape-d.sh test` runs the smoke and browser
  suites through its load balancer plus the cross-node, backup, node-kill, failover and Cluster page checks;
- `compose-config.sh` checks what `scripts/compose.sh` accepts and rejects without starting anything.

Never run the production stack from a working checkout that also runs the dev stack (they share `./data`):
use these.

## Environment variables

`.env` is intentionally minimal — it holds only **bootstrap** values (things needed
before the DB is reachable, or that wire one container to another). Everything an
operator tunes at runtime lives in the `settings` table, not in files. Site-wide values
(site name, SMTP, Google/Microsoft OAuth, sign-in policy, backups, upload types, home page defaults, retention) are
edited at `/admin/settings` by a site administrator; a module's own values (UniFi, DNS, IPAM, ProPresenter,
Planning Center, printers, helpdesk SLA and mailbox, wiki review, the assistant, livestreams, signage ...) are edited on
that module's own **Settings** page by that module's admins (see [Where settings live](#where-settings-live)).
`make up` writes `.env` from `.env.example` with a
random `AUTH_SECRET`. The full annotated list is in `.env.example`; the ones you'll
touch:

| Var | Required | Purpose |
|---|---|---|
| `AUTH_SECRET` | yes | Signs session cookies + derives the web↔api internal token. `openssl rand -hex 32`. Must be identical in `web` and `api` (it is by default). |
| `EXTERNAL_PORT` | no | Host port for Caddy — the public entrypoint (default `8100`). |
| `COCKROACH_UI_PORT` | no | Loopback-only host port for the dev Cockroach admin UI (default `8180`; bundled database only). |
| `COCKROACH_LOG_DIR` | no | Host folder for the dev Cockroach logs (default `./data/cockroach-logs`; bundled database only). Use local disk if `./data` is on NFS. |
| `S3_MODE` | no | `bundled` (default) or `external`. See [Choosing the object store](#choosing-the-object-store). |
| `GARAGE_META_DIR` | no | Where the bundled Garage keeps its metadata database (default `./data/garage/meta`). Must be local disk, not NFS. |
| `S3_ENDPOINT` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_BUCKET` | with `S3_MODE=external` | The external store. Also `S3_REGION`, `S3_USE_SSL`, `S3_PATH_STYLE`, `S3_SESSION_TOKEN`. |
| `MEILI_MASTER_KEY` | yes in prod | Meilisearch master key (dev uses a throwaway key). |
| `DB_MODE` | no | `bundled` (default) or `external`. See [Choosing a database](#choosing-a-database). |
| `DATABASE_URL` | with `DB_MODE=external` | Connection string for the external database. Leave unset for the bundled one. (`COCKROACH_URL`, the old name, is still read by the apps.) |
| `MINIO_ENDPOINT` / `MINIO_BUCKET` / `MINIO_USE_SSL` / `MINIO_REGION` / `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | no | The older names for the `S3_*` settings (the last two as the keys), still read for an external store when the `S3_*` one is unset. |
| `API_INTERNAL_URL` / `WEB_INTERNAL_URL` | no | In-stack service URLs; don't change unless rewiring compose. |
| `NODE_ENV` / `LOG_LEVEL` | no | Runtime mode + log verbosity. |
| `NODE_ID` | no | This app node's name (default `main`); must be unique per node and stable across restarts. Required (and different on every node) with `DEPLOY_MODE=cluster`; see [multi node](#multi-node-shapes-c-and-d). |
| `DEPLOY_MODE` | no | `single` (default) or `cluster`, production stack only. A cluster node also needs `NODE_ID`, and with the bundled database or object store `NODE_ADDR` and `CLUSTER_PEERS` ([shape C](#shape-c-bundled-database-on-every-node)). |
| `NODE_ADDR` / `CLUSTER_PEERS` | cluster, bundled database or object store | This node's address as the others reach it, and the other nodes' addresses (comma separated; `host:dbport:rpcport` where a node uses non-default ports). |
| `CLUSTER_BIND_ADDR` / `CLUSTER_DB_PORT` / `CLUSTER_S3_RPC_PORT` | no | Which host interface, and which ports, the cluster ports are published on (defaults: all interfaces, `26257`, `3901`). |
| `CLUSTER_S3_CAPACITY` / `GARAGE_REPLICATION_FACTOR` / `CLUSTER_S3_API_PORT` | no | What each node offers the object store (default `100G`, a ceiling), the number of copies (set when the cluster is created; default 3 with three or more nodes, else 2), and an optional published S3 port for copying files in or out. |
| `NODE_ROLE` | no | `full` (default) or `data`: a [witness](#a-witness-node) runs only the database and object store. |
| `TRUSTED_PROXIES` | no | Load balancer CIDRs the proxy believes `X-Forwarded-For` from (space-separated). See [multi node requirements](#requirements). |
| `SEED_TRUSTED_PROXIES_STRICT` | no | `true` (written by the installer when strict mode is chosen): the seed switches on "Strict proxy mode" if the site has no value for it yet. Read only by the seed; change the mode later in Admin > Settings > Authentication. |
| `BUILD_ID` / `API_IMAGE` / `WEB_IMAGE` / `MONITOR_IMAGE` | no | The build's name (default: from git) and pre-built images to run instead of building, for a cluster; `scripts/release.sh` prints them. |
| `IMAGE_REGISTRY` | no | A registry prefix (`registry.example.org/lampstand`): `scripts/upgrade.sh` pulls the target's images from it instead of building, see [Upgrading](#upgrading-from-a-registry-build-once-pull-everywhere). Not together with the `*_IMAGE` lines. |
| `BACKUP_MAX_UPLOAD_BYTES` | no | Largest backup file accepted by Admin > Backups > Restore > Upload (default 5 GiB). |
| `BACKGROUND_JOBS` | no | `off` keeps this node from taking any periodic job (polling, schedulers), for a node that cannot reach the monitored devices. Default `on`. |

`APP_URL` and `AUTH_URL` are **intentionally unset** — Auth.js derives the public origin
from the request `Host` header so the app works at any hostname with zero config. Only
set them if a proxy strips *both* `Host` and `X-Forwarded-Host`. (Links in outbound
email use the **Site URL** setting in `/admin/settings` first, then `APP_URL`, then, for
emails an admin triggers, the address of the admin's own browser. Password-reset emails
never use the request, so they need Site URL or `APP_URL` — set Site URL so emailed links
aren't `localhost` and reset emails work.)

> OAuth client IDs/secrets, the workspace domain, and SMTP are **not** env vars —
> configure them at `/admin/settings` after first boot. Earlier versions of this doc
> listed `GOOGLE_OAUTH_*`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SMTP_*`, etc.; those are gone,
> the API reads them from the DB only.

## Single sign-on (optional)

OAuth is configured entirely in the browser at `/admin/settings` — no `.env` edits, no
redeploy (changes take effect within ~1 minute). Local accounts work without any of this.

### Google

1. In Google Cloud Console, create (or pick) a project and create an **OAuth 2.0 Client
   ID** of type **Web application**.
2. For the **Authorized redirect URI**, paste the value shown on `/admin/settings/google`
   — it's derived from the host you're on (e.g.
   `https://dashboard.example.org/api/auth/callback/google`).
3. Paste the Client ID + secret into `/admin/settings/google` and save. Use **Test
   Google OAuth** to confirm the credentials, then turn on "Allow sign-in with Google".
   (The toggle won't enable until the ID and secret are present.)
4. **Workspace domain** (optional): set it to auto-accept everyone on that domain into
   the default `user` group. Leave blank to allow any Google account. Google must report
   the address as verified, and an account counts as a member of the domain only if
   Google says a Workspace of that domain manages it (the `hd` claim); an ordinary
   Google account that merely uses an address on the domain is treated as external
   (pending approval, or refused, depending on the next setting).
5. **Allow external accounts (with approval)** (optional): lets non-domain Google
   accounts sign in but holds them *pending* until an admin approves them under
   `/admin/users` → Pending. Useful for volunteers.

### Microsoft (Entra ID)

1. Register an app in the Entra admin center and add a **Web** redirect URI of the value
   shown on `/admin/settings/microsoft` (ends with `/api/auth/callback/microsoft-entra-id`).
2. Create a client secret, then paste the Application (client) ID + secret into
   `/admin/settings/microsoft`, set the tenant (`common` / `organizations` / a tenant id),
   and enable it.
3. **Decide who may sign in.** With the tenant set to `common`, `organizations` or
   `consumers`, accounts from *any* directory can authenticate, so **Allowed email
   domains is required**: with it blank on one of those tenants Microsoft sign-in is
   refused for everyone (the web container logs `[auth] Microsoft sign-in refused: ...`).
   A specific tenant id (or tenant domain) already limits sign-in to that directory's
   members and needs no list. The list is matched against the account's sign-in name
   (user principal name, e.g. `sam@mychurch.org`), not the separate `email` claim, which
   the owner of any directory can set to someone else's address. If your members sign in
   with names on another domain (e.g. `@mychurch.onmicrosoft.com`), list that domain, or
   use a single tenant.

> Google **Groups sync** (Workspace Directory API) is **not implemented** — the "Sync
> Google Groups" admin action is currently a stub. Manage groups and per-module access
> locally under `/admin` for now.

If you skip SSO entirely, the app still works with local accounts and locally managed
groups.

## Accounts, sessions and two-factor

How sign-in behaves, for the person running the server:

- **Changing a password signs the account out everywhere.** A password change (yours, or a
  reset by link) and an admin password reset end every session of that account, including
  the browser that made the change; the person signs in again with the new password.
  Changing your own password asks for the current one, except right after an admin gave
  you a temporary password, and for accounts that only ever signed in with Google or
  Microsoft and are choosing their first. An admin removing someone's two-factor also signs
  them out everywhere. (Turning off your own two-factor needs a current code and leaves
  your sessions alone.) Sessions made before an upgrade keep working until one of these
  happens.
- **Each person can see and end their own sessions.** **Security** in the user menu lists every browser
  signed in to the account (what browser, from which address, when it was last used), with **End session**
  for one, **Sign out all other browsers**, and **Sign out everywhere**. An administrator can do the last
  one for someone else under `/admin/users` > Manage > Signed-in browsers, for a lost laptop or a shared
  computer left open; the account itself is untouched. A browser that was signed in before an upgrade to
  this version is not listed (it has no session number yet) but "Sign out everywhere" still ends it.
  Signing out with the button also ends that session on the server.
- **The Security overview** (`/admin/security`, site administrators) is a checklist of how the site is set
  up: the install password still in place, administrators without two-factor, how wide Google and
  Microsoft sign-in are, API tokens that never expire or are unused, switches without a pinned host key,
  maintenance mode left on with no end time, the Site URL and mail settings, the age of the last backup, whether it passed its check, and the age of its offsite copy, and how long the
  audit log is kept. It only reads settings and counts, so it changes nothing and shows no secrets;
  each line links to where it is fixed.
- **Failed sign-ins are limited per account.** On top of the 10-per-minute limit per IP
  address, 10 failed attempts at one account within 15 minutes make the sign-in page say
  "too many failed attempts" for the rest of the window, whether or not that account
  exists. A successful sign-in clears the count. If someone is locked out, they only have
  to wait; there is nothing to reset.
- **Password-reset emails need Site URL.** The "forgot password" page is public, so the
  link in the email is built from **Site URL** in `/admin/settings` (or `APP_URL`), never
  from the request, which would let anyone aim it at their own site. With neither set the
  email carries a link that does not open, and the api logs a warning. A reset link works
  once, for 2 hours; asking again within 5 minutes sends nothing new. The reset page and
  the request page share the strict 10-per-minute-per-IP limit.
- **Two-factor** is opt-in per person (and can be required for admins or everyone in
  `/admin/settings`). Each person gets one-time recovery codes at enrollment; a code, or a
  recovery code, works once. If someone loses their phone and codes, an admin removes
  their two-factor under `/admin/users` > Manage > Two-factor, and they enroll again. Secrets
  are stored encrypted with a key derived from `AUTH_SECRET`, so **a backup restored on an
  install with a different `AUTH_SECRET` cannot read them**: those people need that admin
  reset. Keep `AUTH_SECRET` with your backups.
- **The realtime connection** (live monitoring updates) only accepts a handshake from the
  site's own address (`Host` or `X-Forwarded-Host`, or an origin listed in `APP_URL`), and
  every 30 seconds each node re-checks who is connected: someone who is signed out, disabled
  or has lost a module stops receiving it. A load balancer must therefore keep passing the
  original host (see [Requirements](#requirements)).

## Production

```bash
cp .env.example .env
$EDITOR .env                   # bootstrap secrets (AUTH_SECRET, MEILI_MASTER_KEY) + DB_MODE/DATABASE_URL
scripts/compose.sh --prod up -d --build
scripts/compose.sh --prod exec api node dist/scripts/migrate.js
scripts/compose.sh --prod exec api node dist/scripts/seed.js
```

Then sign in as **admin / admin**, change the password, and configure SMTP and any OAuth
providers at `/admin/settings` — none of that is env-based.

The prod compose file:
- Runs a 3-node CockroachDB cluster with persistent volumes (with `DB_MODE=bundled`);
  all three nodes are on this one host, see [Deployment shapes](#deployment-shapes-single-node-and-multi-node)
- Publishes no object-store port (Garage is reachable only on the stack's network)
- Restarts on failure (`restart: unless-stopped`)
- Locks every non-proxy port behind the internal compose network
- Runs the api, web and monitor containers as the unprivileged `node` user (Node 22). They
  write nothing under `/app` (the web's response cache lives in its own folder; everything
  else is the database or the object store). The IPAM scanner and the ICMP monitors ping
  through Docker's default unprivileged ICMP sockets (`net.ipv4.ping_group_range`); the api
  keeps the `NET_RAW` capability for runtimes that restrict that. If pings fail and you see
  hosts only found by their TCP ports, check that sysctl on the host or the container runtime
- Sends two Content-Security-Policy headers on pages, which the browser enforces together:
  the proxy's baseline (no `eval`) and the web app's own per-request policy, in which only
  scripts carrying a fresh nonce run. Anything in front of the proxy that rewrites or
  strips response headers must leave both alone
- Answers 404 at the proxy for the internal-only API routes the web container calls
  directly (`/api/v1/auth/providers/internal`, `/api/v1/users/ensure-default-group`,
  `/api/v1/users/oauth-provision`); they also need a token only the containers hold

Behind your load balancer, terminate TLS and proxy HTTP to the host's `:EXTERNAL_PORT`.
Set `X-Forwarded-Proto: https` and `X-Forwarded-For: <client ip>` on the LB; Caddy
trusts these by default in our config.

## Upgrading

```bash
scripts/upgrade.sh --check     # what would change: commits, new migrations, new .env.example settings
scripts/upgrade.sh             # upgrade this node to the newest commit of the branch
scripts/upgrade.sh --rollback  # go back to the version this node ran before the last upgrade
```

Run it on the machine itself (every node of a cluster, one at a time; or let `scripts/upgrade-cluster.sh` do all
of them, see below). It is built to keep the
interruption to the few seconds it takes to restart the app, and to leave you on a working version
whatever happens:

1. **It looks first.** It fetches, shows the commits, the number of new migrations and any new
   settings in `.env.example`, and refuses to start if the working tree has uncommitted changes or the
   history cannot fast-forward. Nothing is changed before you confirm (`--yes` skips the question).
2. **It builds while the old version serves.** The slow part (the image builds) costs no downtime. A build
   that fails puts the code back and leaves the site as it was.
3. **It migrates before it swaps**, with the new image in a one-off container. Migrations work with the
   previous release (that is the rule for every migration), so the running containers are not disturbed.
   If a migration fails, the code is put back and nothing is swapped.
4. **It swaps only the app.** `api`, `web` and `monitor` are recreated; the database and the object store are
   not restarted (the proxy and other services only when their configuration changed in this upgrade). In a
   cluster the node is **drained** first (`--drain-wait`, default 15 s, for open requests to finish) and put
   back only when it is healthy.
5. **It checks the result** from inside the containers (the API's `/readyz`, the web app answering, and both
   running the build id of the new commit). If the new version does not come up within 150 seconds it goes
   back to the previous one by itself and tells you; the migrations are not undone, which is safe because
   they are additive.

A database backup is taken first on a single node with the bundled database (`scripts/db-s3.sh backup`, which
lands in the object store; `--no-backup` skips it). In a cluster it is not repeated on every node: run the
first node with `--backup`. With an external database the script cannot back it up for you; use your
database's tooling, or Admin > Backups for the app's own data.

`--to <commit, tag or branch>` moves to a specific version (also older ones; the migrations stay), and, once the new
version is verified, the script tidies Docker's disk use: dangling images go and the build cache is trimmed to
`UPGRADE_CACHE_KEEP` (default `10GB`; volumes and running or tagged images are never touched; `--no-prune` skips it).
Without this each upgrade added several GB of image layers and build cache to every node. And `--prod` / `--dev` choose the stack when it cannot tell
(a cluster is always prod). Logs and the recorded previous version are in `data/upgrade/`. After a
`--rollback` the checkout is on a detached commit: `git checkout <your branch>` before the next upgrade.
A browser tab left open across an upgrade may need a reload.

**Changes you may notice after upgrading to the security-hardening release** (migrations `0059`,
`0060`; both only add columns):

- Containers run as the `node` user on Node 22, and pages carry a nonce-based
  Content-Security-Policy. A proxy or browser extension that injects inline scripts into pages
  will have them blocked.
- **Microsoft sign-in** is refused until **Allowed email domains** is set (or the tenant is a
  specific tenant id), if it was running open on `common`. See
  [Microsoft (Entra ID)](#microsoft-entra-id).
- **Cisco switches** record the SSH host key they present on their next poll and refuse a
  different one afterwards. If a switch is replaced or its keys regenerated, its page shows the
  error with a **Trust new host key** button. Changing a switch's IP address forgets the key.
  Pushing configuration or taking a manual backup waits until a key has been recorded.
- Notifications older than 180 days and activity older than 90 days are removed (see
  [what is kept](#what-is-kept-and-for-how-long)); raise or zero the windows first if you want them.
- Existing two-factor secrets are encrypted the first time each is used.
- In a cluster, nodes that have not been upgraded yet do not enforce the new sign-out-everywhere
  rule for the minutes the upgrade takes.

### Upgrading from a registry: build once, pull everywhere

By default every node builds its own images from the checkout, which costs minutes of CPU on each node. With
`IMAGE_REGISTRY` the images are built **once** (on any machine with this checkout), pushed, and each node only
**pulls** them: the images are layered so that a code change moves a few megabytes (the dependencies, which are
most of an image, are layers that only a dependency change rewrites).

```bash
# once, in .env on every node (and on the machine that publishes):
IMAGE_REGISTRY=registry.example.org/lampstand      # images are <prefix>-api, -web, -monitor, -vision (and -updater), tagged with the build id

docker login registry.example.org               # on every node and on the publisher, if the registry is private

# per release, from a clean checkout on the commit to ship:
scripts/release.sh --push                        # builds once, pushes lampstand-{api,web,monitor,vision}:<commit>
scripts/upgrade-cluster.sh                       # each node pulls; or scripts/upgrade.sh on a single node
# or in one go: scripts/upgrade-cluster.sh --publish   (builds and pushes the target, then upgrades)
```

The tag is the commit (the build id), so a push from a tree with uncommitted or untracked files is refused: no
node could ask for such an id. `scripts/upgrade-cluster.sh` looks for the images before it touches anything
and stops, saying how to publish, if they are missing (`--build` makes every node build its own instead).
`scripts/upgrade.sh` checks that each pulled image says it is that build (`BUILD_ID` is baked into the image),
tags it with the name compose uses, and then runs the same migrate, swap and verify steps; if an image cannot
be pulled it **falls back to building on the node** and says so (`--pull` makes that an error, `--build` skips the
registry). `--rollback` pulls the older version's images when they are still published and builds them when not.
Any registry that speaks the Docker registry protocol works (GitHub Container Registry, a self-hosted
`registry:2`/`registry:3`, Harbor...). Do not set `API_IMAGE`/`WEB_IMAGE`/`MONITOR_IMAGE` as well: that is the
older, manual way of choosing images, and the scripts refuse the combination.

#### Setting up GitHub Container Registry (ghcr.io)

GHCR needs no extra service. The images are stored as private packages under your GitHub account (or
organization); only the machine that publishes can write, and each node only reads.

1. **Pick the prefix.** It is `ghcr.io/<owner>/<name>` with everything lower case (GHCR refuses capitals), where
   `<owner>` is the GitHub user or organization that should own the packages and `<name>` is any short word. For this
   repository's owner that is, for example, `ghcr.io/paintballrefjosh/lampstand`, which gives the packages
   `lampstand-api`, `lampstand-web`, `lampstand-monitor` and `lampstand-vision`, plus `lampstand-updater` when
   `UPGRADE_FROM_UI=yes` is set on the publishing machine. You do not create them: the first push does, **private** by default.
   Keep them private if they hold code that is not public. **[Upgrades from the web interface](#upgrading-from-the-web-interface)
   cannot use private packages** (see below).
2. **Make two tokens** (GitHub > Settings > Developer settings > Personal access tokens > **Tokens (classic)**; GHCR does
   not accept fine-grained tokens, and the built-in `GITHUB_TOKEN` is only for GitHub Actions). Set an expiry and note it
   down, because an expired token shows up as a failed pull at upgrade time:
   - a **publish** token with the `write:packages` scope (it includes read), kept on the machine that runs
     `release.sh --push` / `upgrade-cluster.sh --publish`;
   - a **pull** token with only `read:packages`, put on every node. Use a separate token so a node that is compromised
     cannot overwrite an image. (A classic token can read every package its owner can, not only these; if that
     matters, create it under a dedicated GitHub account that has been given read access to these packages only.)
3. **Log in, once per machine, as the user the upgrade runs as** (for a node reached by `upgrade-cluster.sh` over SSH,
   that is the SSH user). The token goes in on standard input so it is not left in the shell history:

   ```bash
   # on the publishing machine (the write token)
   echo "$TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
   # on every node (the read token)
   echo "$TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
   ```

   Docker keeps it in `~/.docker/config.json` of that user. The scripts never store or print a registry credential.
4. **Set the prefix** in `.env` on the publishing machine and on every node:

   ```bash
   IMAGE_REGISTRY=ghcr.io/<owner>/lampstand
   ```

5. **Publish and check.** From a clean checkout on the commit to ship:

   ```bash
   scripts/release.sh --push                    # builds once, pushes the images tagged with the commit
   docker manifest inspect ghcr.io/<owner>/lampstand-api:$(scripts/build-id.sh)   # prints JSON when it is there
   scripts/upgrade-cluster.sh --check           # every node: version, and that its images are published
   scripts/upgrade-cluster.sh                   # upgrade (or scripts/upgrade.sh on a single node)
   ```

   The first publish uploads a whole image set (about 250 MB compressed); after that only the changed layers move
   (a small code change is under 10 MB), and a node that is already on the previous release pulls the same few
   megabytes.

Things to know:

- **Old versions stay until you delete them.** Every release adds a tag to each package. Delete old ones in GitHub (the package's
  page > Package settings, or Your profile > Packages > the package > a version > Delete) when the list gets long, but
  keep the version each node ran before the last upgrade, because `--rollback` pulls it (it rebuilds on the node if it
  has been deleted). Check GitHub's current storage and transfer limits for private packages.
- **"denied" or "unauthorized" on a pull** means the node is not logged in, the token expired, or it lacks `read:packages`
  (and for an organization that enforces SSO, the token must be authorized for it: Tokens (classic) > Configure SSO).
  Without `--pull` the upgrade then builds on the node instead and says so, which works but is the slow path.
- **"name unknown"/404 on `manifest inspect`** means that tag was never pushed: the commit differs from the one
  published, or the push was from a tree with uncommitted files (refused).

### Upgrading every node of a cluster

```bash
scripts/upgrade-cluster.sh --check     # every node: its version and what would change; touches nothing
scripts/upgrade-cluster.sh             # upgrade all nodes, one after another
scripts/upgrade-cluster.sh --rollback  # put every node back on the version it ran before (last node first)
```

Run it from the first node (or any machine that can SSH to all of them with a key); you never need to log in to the others. It runs `scripts/upgrade.sh`
on each node in turn (the copy from the version you are upgrading TO, fetched from git on the node, so a fix to the upgrade script applies to the upgrade that delivers it; the machine you run it from needs a current checkout, so `git pull` there first), so each node is drained, built, migrated, swapped and checked exactly as above, and it
moves to the next node only when the previous one answers `/healthz` with 200 again. Every node gets the same
commit (resolved once, up front, and passed as `--to`), the first node takes the database backup, and a node
that is already on that commit is skipped.

It **stops at the first node that fails**. That node has put itself back on its previous version, the nodes
after it are untouched, and the ones before it stay upgraded: the summary lists which is which. Fix the cause
and run it again (finished nodes are skipped), or `--rollback` to bring the upgraded ones back. The cluster
runs mixed versions meanwhile, which is safe for a while because migrations are additive.

The nodes are listed in `data/upgrade/nodes`, one per line: `local` for the machine you run it on, and
`[user@]host[:port] [folder]` for the others (the folder is the checkout, relative to the SSH user's home or
absolute; default `lampstand`, which is where the installer puts it):

```
local
josh@10.0.0.12
josh@10.0.0.13:2222 /srv/lampstand
```

Without that file it uses this machine plus the hosts in `CLUSTER_PEERS`, as your own user, and says so first.
SSH is key-only: the script never asks for or stores a password (`UC_SSH_OPTIONS="-i ~/.ssh/lampstand"` adds
options such as a key file or a jump host). A remote upgrade runs detached on its node and the script follows
its log, so a dropped connection or Ctrl-C here does not interrupt it halfway; run the script again and it
carries on. Nodes that only hold the database and object store (`NODE_ROLE=data`) are skipped. `--no-backup`,
`--drain-wait`, `--no-prune`, `--settle <sec>` (pause between nodes, default 10) and `--to <ref>` work as described
above.

### Upgrading from the web interface

A server or a cluster can be upgraded from **Admin > Updates**. It is off until you turn it on, because the service that does it
(`updater`) holds the Docker socket, which is full control of the server.

On a new install the guided installer asks (the default is no). On an existing one:

1. Upgrade once by hand, so the server has this feature.
2. Add `UPGRADE_FROM_UI=yes` to `.env`.
3. Run `scripts/compose.sh --prod up -d --build`.

It needs a git clone with an `origin` remote. To turn it off again, remove the line and run
`COMPOSE_PROFILES=updater scripts/compose.sh --prod rm -sf updater`.

The page offers the newest commit of `master` whose tests passed, shows what it changes, and asks for your password (or
two-factor code) before starting. It runs `scripts/upgrade.sh`, so the backup, health check and automatic rollback are the
ones described above, and the log appears on the page (and stays in `data/upgrade/`). Upgrades come from the checkout's git
`origin`; to use a fork, `git remote set-url origin <url>` on the server and set the same address as the update repository.

**On a cluster**, do the three steps on every app node (upgrade with `scripts/upgrade-cluster.sh` for step 1). The page then
does one node at a time, in order of `NODE_ID`, draining each as `upgrade.sh` does; the first takes the database backup and
the first failure stops the rest. It refuses to start unless every app node is there and sees the same new version. A node
you have removed blocks it for a day. Witness nodes (`NODE_ROLE=data`) are not touched.

**If an upgrade is interrupted** (the server restarted, or the upgrade container was stopped), the page shows it as
interrupted and then says that the last upgrade did not finish. A backup, when one is taken, happens before anything
changes, and the site normally keeps running the old version. Press **Upgrade** again: it finishes from the version that is running,
and goes back to that one if the new one does not come up. By hand, `scripts/upgrade.sh --prod` does the same. If the page
itself does not load, on the server:

```bash
scripts/compose.sh --prod ps                 # what is running
ls -t data/upgrade/*.log | head -n 1         # the log of the last upgrade
scripts/upgrade.sh --prod                    # finish it (starts from what runs)
```

If `upgrade.sh` says the stack is not running, start it with `scripts/compose.sh --prod up -d --build`. On a cluster, a
node whose updater never comes back can be given up on from the page after ten minutes.

**Pulling images instead of building.** With `IMAGE_REGISTRY` in every node's `.env` (see
[Upgrading from a registry](#upgrading-from-a-registry-build-once-pull-everywhere)), an upgrade started from the page pulls
them. The container that runs the upgrade does not have the host's `docker login`, so **the images must be readable without
signing in** (on GHCR, make each package public; GitHub does not let a public package be made private again). Publish first,
from a machine with `UPGRADE_FROM_UI=yes` (in `.env` or the environment) so that the updater image is included:
`scripts/release.sh --prod --push`. If an image cannot be pulled, the node builds it instead and the upgrade still succeeds:
look in the log for `falling back to building`.

Not supported yet: private repositories and private image registries.

## Where settings live

Settings are rows in the database, edited in the browser. A **site administrator** (the `admin` group) can change all of them.
A **module admin** (the `admin` tier on a module, granted to a group in Admin > Groups) changes that module's own settings; a
moderator or user never sees a settings page. Each page is reached from a **Settings** link on the module's own page, shown only
to the people who may use it.

| Where | What is edited | Who |
|---|---|---|
| `/admin/settings` (Admin menu) | **Site**, in sections: General (name, URL, time zone, units), Home page (looks, stream monitors), Attachments (upload types), Notifications and reports (push, monthly report), Data retention (audit / notification / activity), Updates, **Authentication**, **Google**, **Microsoft**, **SMTP**, **Backups** (offsite copies), **Experimental** | site admins |
| `/tickets/settings` | SLA targets, the mailbox tickets are made from; `/tickets/categories` | Tickets admins |
| `/wiki/settings` | How long before a page is flagged for review; links to templates | Wiki admins |
| `/monitoring/settings` | Check timing, history retention, alert rules (flapping, reminders, escalation, status notice, public status) | Monitoring admins |
| `/monitoring/network/settings`, `/dns/settings`, `/ipam/settings`, `/monitoring/ups/settings` | The UniFi controller, the Technitium DNS server (and the IPAM sync), IPAM scanning, UPS SNMP defaults | Monitoring admins |
| `/printers/settings`, `/propresenter/settings`, `/planning-center/settings` | SNMP defaults, the ProPresenter computers (one or several, each with its address and password), the Planning Center credentials (`/planning-center/links` maps people) | that module's admins |
| `/livestreams/settings` | Optional YouTube, Twitch, Facebook and Resi keys, how many samples at once | Livestreams admins |
| `/signage/settings`, `/signage/security` | OS update window, NTP, discovery; the Pi setup login, lock-down options, key rotation and agent releases | Signage admins |
| `/assistant/settings` | Provider, key, limits, budget, retention, Test connection, privacy acknowledgement and the on/off switch | Assistant admins |
| `/checklists/manage` | Templates, services, stations, reports (not settings rows) | Checklists admins |

Old `/admin/...` addresses for these pages redirect to the new ones, so bookmarks and old emails still work.

## Alerts, escalation and the status page

These three work on top of the Monitoring tab's uptime monitors and the infrastructure alerts. Their settings are on
**Monitoring > Settings** (visible to Monitoring admins).

- **Flapping.** A service that keeps going down and up used to send a notice every time. When a monitor goes down
  3 times within 30 minutes (both numbers are settings; 0 for the first turns this off) the people who get alerts are
  told once that it is **unstable**, its individual down and up notices stop (the incidents and the activity feed
  still record each one), and when it has then stayed in one state for the whole window they are told whether it
  **settled** up, or, if it is still failing, that it **is down**.
- **Acknowledging.** An open incident (a service monitor or an infrastructure alert) has an **Acknowledge** button on
  the monitor's or host's page. It means "I am on it": reminders stop and the status page says someone is looking
  into it. It does not close anything; the incident ends when the problem does. The same action is available to an
  API token with write access (`monitors_acknowledge_incident` in the MCP list).
- **Escalation.** Off until you set minutes. **Remind after** tells the usual alert recipients again when an
  incident is still unacknowledged after that long (once). **Tell the second group after** also notifies the members
  of the group named under **Escalation: second group** (the exact name from Admin > Groups; saving a name that does
  not exist is refused). That group needs no access to Monitoring: their notice opens the status page. Each step is
  sent once per incident, nothing is sent while maintenance mode is on (a still-open incident is then escalated when
  it ends), an incident older than three days is left alone, and if the named group is later deleted or emptied only
  the reminder is sent (the API log says so). People can mute these notices per kind under their profile like any other.
- **The status page** (`/status`, in the user menu; add `?kiosk=1` for a wall screen) is for everyone who signs in, with
  no Monitoring access needed. It lists the service monitors you tick **Show on the status page** on (with an
  optional plain name such as "Internet" instead of the monitor's own), whether each is working, down or unstable,
  since when, whether someone is looking into it, whether alerts are paused for planned work, and a one-line
  **notice** you can write under the same settings ("Wi-Fi work on Saturday"). It never shows addresses, error text
  or thresholds. It needs a signed-in account: there is deliberately no public version.

## The helpdesk: waiting, SLA warnings, saved replies and tickets from email

- **Waiting on requester.** A fifth ticket status, set by staff when they have asked a question and nothing can move
  until the answer comes (it can be set from the status box, in bulk, or by ticking **Then wait for the requester**
  when sending a comment on someone else's ticket). While a ticket waits its SLA clocks are paused: the waiting time is
  not counted towards either target. The requester sees a banner asking for their reply, and **their reply (on the page
  or by email) puts the ticket back to work**: in progress if someone has it, open if not. A staff comment or an
  internal note does not.
- **SLA warnings.** The response and resolution targets under **Tickets > Settings** (per priority; 0 turns a clock
  off) now notify as well as show a red "Late" pill. **SLA: warn at (percent)** (default 80, 0 turns warnings off)
  tells the assignee, or the support team when nobody has the ticket (everyone in a group with moderator or admin access
  to Tickets, and the admin group), when a ticket has used that much of a target, and again, once, when it passes it.
  A ticket that is waiting, resolved or closed has no running clock. Changing a ticket's priority starts the notices
  over for the new targets; reopening a finished ticket does so for the resolution target. A notice more than two hours
  late (the first run after an upgrade, or after the API was down) is recorded but not sent, so an upgrade does not
  announce every old ticket at once. Staff can mute these per kind under their profile (**Ticket nearing its SLA**,
  **Ticket missed its SLA**).
- **Saved replies.** **Tickets > Saved replies** keeps answers staff give again and again. Anyone who can see all
  tickets can use them: in a ticket's comment box, **Insert a saved reply** puts the text in the box to read and edit
  before sending. `{{requester}}` (first name), `{{agent}}` (you), `{{ticket_number}}` and `{{ticket_title}}` are
  filled in; one that cannot be (for example the requester's name, which needs ticket admin access to look up) is left
  as written so you see it. Adding, editing and deleting takes ticket admin access.
- **Tickets from email.** **Tickets > Settings > Tickets from email** (Tickets admins; the mailbox host must be a real
  outside name or address: loopback, link-local and this stack's own container names are refused). The site reads one mailbox over IMAP every minute.
  A new message opens a ticket for the person who sent it; a message whose subject has a ticket's `[#123]` adds a
  comment to that ticket (the quoted original and signature are cut). The site's own ticket emails carry that token and
  use the help address as Reply-To, so **replying to a notification email comments on the ticket** (internal notes are
  not sent that way, a reply to one could otherwise publish it). Attachments are stored under the usual type rules, and
  the ticket says which could not be.
  - *Setting up.* Create a mailbox (Gmail, Microsoft 365 and most providers need an **app password**, not the account's
    own), enter the help address, IMAP server, port (993 with TLS from the start; 143 with STARTTLS), login, password
    and folder, press **Test the connection**, then switch **Make tickets from email** on. **Check now** reads
    immediately; the page lists what happened to the last messages and why any were skipped.
  - *Only people with an account here are served*, and only when the mail server confirmed who they are. Anyone can write
    anyone's address in the From line, so without that check a stranger could open tickets and comment as your pastor.
    **How sure to be of the sender** is `strict` (default: your mail server recorded a DMARC pass), `aligned` (a DKIM or
    SPF pass for the sender's own domain is enough) or `off` (believe the From line: only for a mailbox nobody outside can
    write to; the page warns). Fill in **Your mail server's name in its checks** (for example `mx.google.com`; look at
    the *Authentication-Results* line in a received message's source): only a check written by that server is then
    believed, which matters because a provider that adds no check of its own would otherwise leave the sender's forged one
    on top.
  - *Never a reply, never a loop.* The site sends nothing back to the sender (no bounces, no auto-replies), skips
    automatic mail (out-of-office, newsletters, anything marked Auto-Submitted or bulk) and its own mail, and stops a sender
    who writes more than 30 messages in an hour. Skipped mail is only recorded (90 days, then removed).
  - *The mailbox is only read.* Nothing is marked, moved or deleted, so people can use it normally. The site remembers the
    last message it handled; the first time it looks, only mail from the last 24 hours is taken, not the history. Each
    message is recorded by its Message-ID, so one is never handled twice (restoring a backup does not reset that).
  - A reply to a **closed** ticket is added as a comment and notifies the assignee, but does not reopen it.
  - Tickets from email are not created while the mailbox login is wrong or the server is down: the page shows the
    error, and mail is picked up when it works again (nothing is lost, it stays in the mailbox).

## The wiki: templates, "linked from", pages that go out of date, and history

- **Templates.** **New page > Start from** offers five built-in outlines (How-to guide, Runbook, System or service,
  Meeting notes, Incident write-up) and any template your wiki admins saved. `{{date}}` and `{{author}}` are filled in;
  the page is yours to change. **Wiki > Templates** (wiki admin) keeps the saved ones, and **Save as template** on a page
  copies that page's text into one (everyone who writes in the wiki can then start from it, so do not use a restricted
  page for it). Deleting a template does not touch pages made from it.
- **Linking pages.** In the editor, the page icon in the toolbar (or `/` then "Wiki page") searches the pages you can read
  and inserts an ordinary link. A pasted address that ends in `/wiki/<page id>` counts as a link too.
- **Linked from.** Under a page, the pages you can read that link to it, with the sentence each link sits in. It is
  worked out when you open the page, so there is nothing to rebuild after an import or a restore, and a page you may not
  read is never named. Links inside code blocks and a link to a page's Edit or History screen are not counted.
- **Pages that go out of date.** **Wiki > Settings > Wiki - flag a page after (days)** (default 180, 0 turns the
  check off). A page nobody has edited or confirmed for that long shows a banner, with **This page is still correct** for
  anyone who may edit it (this is not an edit: no revision, "updated by" is untouched). The owner or a wiki admin can give
  one page its own time, or "Never" (**Edit > Keeping it up to date**). **Wiki > To review** lists every due page, longest
  first, with **Mine**. Owners are told once per page, in one message however many of theirs came due (mutable under their
  profile: **Wiki pages to review**). A page that was already overdue when the check was switched on (or the site was
  upgraded) shows as due but nobody is messaged about it. Editing a page counts as looking at it, so a page someone is
  working on is never flagged.
- **History.** **History** on a page shows what each edit changed against the one before, with the changed words marked,
  long unchanged stretches folded, and a title change shown. The two menus compare any two versions, including the page as
  it is now; **This version** shows the text as it was; **Restore this version** writes it back as a new revision.

## The command palette (Ctrl+K / Cmd+K)

One box for finding things and doing small things without leaving the page. It lists only what the signed-in person can
use: pages for the modules they have (admin pages only for site admins), then:

- **This page** - on a ticket: take it, mark it waiting on the requester, mark it resolved (staff). On a wiki page: edit,
  history, and "this page is still correct".
- **Actions** - switch light/dark, copy the link to the page, mark all notifications read, sign out, and (people who may
  change monitoring) **Pause alerts for 1, 4, 8 or 24 hours** or **Resume alerts**. Pausing asks for confirmation and says
  what it will do; alerts come back by themselves. Each action is the same audited request the page's own buttons make
  (maintenance mode shows in the audit log as usual), and a refusal is shown in a message, never swallowed.
- **Create** and **Go to**.

Typing also searches tickets, notes, wiki pages and monitoring data as before.

## Notifications: quiet hours, a daily summary and push

Everyone sets these under **Profile > Notifications**. The first three work out of the box; push needs HTTPS.

- **Quiet hours.** A window on the church's clock (the Site setting **Time zone**, not the person's device). During it no
  push notice is sent, and email is held and sent together when the window ends: one email as itself, two or more as a
  single "while you were away" list. The bell still fills quietly. A push is dropped, not saved for later: a buzz at 07:00
  about something at 03:00 is stale, and the bell and the email summary carry it.
- **A daily summary.** Instead of an email for each notice, one email a day at a chosen time. It never delays push.
- **Urgent alerts get through** (on by default, per person). A service, server, DNS server or switch going down, or an
  incident nobody has picked up, goes out at once by push and email, even in quiet hours or with the summary on. Those are
  the kinds `monitor.incident.opened`, `monitor.incident.escalated`, `cluster.node_down` and `dns.primary_unreachable`.
  Everything else waits. Someone who wants no exceptions turns the switch off.
- **Push.** A person turns it on for a browser (**Turn on for this browser**), then ticks **Push** for the kinds they want
  (nothing pushes by default). Chrome, Edge, Firefox, Safari on macOS and Android work; on an iPhone or iPad the site has
  to be added to the Home Screen first. The page says so when a browser cannot do it, when it is not on HTTPS (push needs
  a secure page; `localhost` counts) or when the browser has blocked notifications. **Send a test** checks it, and the
  list shows each browser, when it last got a notice and why the last one failed.
- **What leaves the building.** A push goes from this server to the browser vendor's push service (Google, Mozilla, Apple
  or Microsoft), encrypted so only that browser can read it, so the server needs outbound HTTPS to them. The title and first
  line of a notice are in it, and show on a lock screen: people who share a device should leave Push off. The site setting
  **Push notifications** (Site) switches it off for everyone at once.
- **Keys.** The site's push identity is derived from `AUTH_SECRET`: nothing to configure and every node of a cluster has
  the same one. Changing `AUTH_SECRET` makes existing subscriptions useless (they are removed when a push to them is refused)
  and people turn push on again. A restore does not bring push devices back either, for the same reason as sign-in sessions.
- **Held email survives restarts and upgrades**; it is sent by the `notification-release` job (every minute, one node at
  a time). Changing quiet hours or the summary time applies to mail that is already waiting. Nothing waits longer than three
  days.

## The home page and its looks

The home page can be shown in six looks: **Tiles** (the original customizable grid), **Start page**, **Nave**,
**Toward Sunday**, **Glass** and **Front of House**. Everyone picks their own with **Change look** on the home page
(or the user menu > Home page look), and every look works in light and dark mode.

Admins set the defaults in **Admin > Settings > Site > Home page**:

- **Time zone**: the church's IANA time zone (for example `America/Chicago`). The greeting, "today", the week rail and
  the hourly history are shown in it. It defaults to `UTC`, so set it after installing.
- **Default look**: what people see until they choose; Front of House unless you change it. **Offered looks**: which
  ones the picker offers. The Start page is always available as the fallback, and Glass and Front of House are only
  offered to people who can see monitoring, so someone without monitoring access sees the Start page instead.
- **Stream monitors**: the uptime monitors that make up "the stream" in Toward Sunday's readiness check. Leave empty to
  leave that check out.

For a booth or lobby screen, sign in on that machine, open **Change look**, pick a look and tick **Use on this device
only**: that browser keeps it whatever the account's own choice is. Adding `?kiosk=1` to the address hides the
navigation (useful with Front of House on a booth screen); `?theme=<look>` previews a look without saving it
(`tiles`, `start`, `nave`, `toward-sunday`, `glass`, `front-of-house`).

Glass and Toward Sunday show system history that the dashboard starts recording when it is upgraded: the first
twelve hours fill in as they pass.

## Using the API

Scripts and agents use the same REST API as the web UI, at
`https://<your-host>/api/v1/...`, authenticated with a personal **API token** sent as a
bearer header. Create one at **API tokens** in the user menu (`/me/api-tokens`).

```bash
TOKEN=cdt_...   # shown once, when you create it
curl -H "Authorization: Bearer $TOKEN" https://<your-host>/api/v1/me

# list tickets
curl -H "Authorization: Bearer $TOKEN" https://<your-host>/api/v1/tickets

# create a ticket (needs a read-and-write token)
curl -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"title":"Projector in room 2 is flickering","description":"Started Sunday.","priority":"normal"}' \
  https://<your-host>/api/v1/tickets
```

How tokens behave:

- **A token acts as you.** It can never do more than your account can, right now: if your
  groups change, so does what the token can do, and it stops working if your account is
  disabled or deleted. Every change it makes is in the audit log as you, "via token" and
  its name.
- **Read-only** tokens (the default) can call any `GET`; every `POST`, `PUT`, `PATCH` or
  `DELETE` gets `403`.
- **Read, write and equipment** tokens (the third level) may also call the routes that act on live equipment: shut
  or open a switch port, push switch configuration, edit DNS records or run the IPAM-to-DNS sync, add or scan
  subnets and set a host's DNS name, poll a host, printer or UPS now, run host OS updates, delete a DNS record, and move or
  clear ProPresenter slides. A read-and-write token gets `403` on those routes. Tokens made before this level existed
  have it off, so a script that did one of those things over REST needs a new token. People using the web app are not affected.
- **Module limits** keep only what those modules grant. A token limited to the wiki gets
  `403` on, say, `/api/v1/users`, and results such as search leave out other modules.
- **Every token expires**, within the limit an admin sets (365 days by default; an admin
  can allow tokens that never expire). An expired, revoked or unknown token gets `401`.
- **Some things need a signed-in browser**: creating or revoking tokens, changing your
  password, email or two-factor settings. A token gets `403` there, so a leaked token
  can't make new tokens or take over the account.

Admins see and revoke every token at `/admin/api-tokens`, can issue a token to another
user (for a service account) from that user's **Manage** drawer, and set the lifetime
limit or turn tokens off entirely at `/admin/settings/auth`. Turning tokens off makes
every existing token fail straight away, without deleting any.

To act as something other than yourself, such as a backup script or an AI agent, create a
user for it and issue the token to that user, so its changes are attributed to it.

## Connecting Claude (MCP)

The dashboard is an [MCP](https://modelcontextprotocol.io) server at `/api/v1/mcp`,
so an AI agent such as a Claude Code session can work with the dashboard: today the wiki
(to document the systems and services it works on), tickets, notes, tags, checklists,
notifications and global search;
more modules are being added in phases (plan: `docs/mcp.md`). Every tool goes through the
same code as the web UI, so permissions, page ACLs, revisions, search, notifications and
the audit log all behave the same, and an agent sees only the tools its token allows.

1. **Create a user for the agent** at `/admin/users`, e.g. "Claude (docs)", so its edits
   are attributed to it rather than to you. Give it a long random password (it never
   signs in) and put it in a group that has the wiki module. At the wiki *user* tier
   it can create pages and edit the ones it created (or ones whose access list gives
   its group edit rights). To let it update pages people wrote, give its group the
   wiki *admin* tier.
2. **Issue it an API token** limited to the wiki module, with read-write access: in
   `/admin/users`, open the agent's **Manage** drawer, expand **API tokens**, press
   **Issue token**, choose *Read and write* and *Only these: Wiki*, then copy the token
   it shows. It's shown only once. A read-only token also works: the agent can then
   search and read but every write tool is refused.
3. **Connect the agent** from the machine it runs on:

   ```bash
   claude mcp add --transport http lampstand https://<your-host>/api/v1/mcp \
     --header "Authorization: Bearer <token>"
   ```

The endpoint only accepts API tokens; a browser session is refused. Set **Site URL** in
`/admin/settings/site` so the links the tools return are absolute.

| Tool | What it does |
|---|---|
| `wiki_search` | Find pages by words in the title or body |
| `wiki_get_page` | Read one page (Markdown body, location, `updatedAt`) |
| `wiki_tree` | The folder and page hierarchy |
| `wiki_list_revisions` | A page's edit history |
| `wiki_backlinks` | The pages that link to a page, with the sentence |
| `wiki_needs_review` | Pages nobody has edited or confirmed for a long time (reading is not reviewing: confirming stays with people) |
| `wiki_list_templates` | The page templates: built in and saved |
| `wiki_create_page` | Create a page, optionally in a folder or under a page |
| `wiki_update_page` | Change a page's title, body or location |
| `wiki_create_folder` | Create a folder |
| `search_everything` | Search wiki, notes, tickets and (when permitted) monitoring data by words |
| `me_get_profile` | Who the token acts as, its permissions and its limits |
| `wiki_get_revision`, `wiki_revert_page`, `wiki_set_page_access`, `wiki_archive_page`, `wiki_unarchive_page`, `wiki_update_folder` | Old versions, revert, who can see or edit a page, archive or restore a page, rename or move a folder |
| `tickets_*`, `ticket_categories_*` | List, read, create, update, bulk-update and comment on tickets; categories; saved replies (list, create, edit) |
| `notes_*`, `tags_*`, `saved_views_*` | The owner's notes (archive, not delete), tags on tickets/notes/pages, saved list filters |
| `activity_list`, `notifications_*`, `me_*_notification_prefs`, `me_*_notification_delivery` | Activity feed, the owner's notifications, how they receive them (in app, email, push) and their quiet hours and daily summary. Push subscriptions are not tools: they need a browser session |
| `dashboard_get_home` | The home page as data: what needs attention, service health, own tickets and tasks |
| `checklists_*` | Events, tasks (tick off), templates, stations, recurring services, assignments, reports |
| `monitors_*`, `health_get_services`, `status_get` | Uptime monitors and their incidents; create or change a monitor, acknowledge an incident, maintenance mode (no delete); the status page |
| `infra_*`, `unifi_*`, `printers_*`, `ups_*` | Hosts, UniFi devices and clients (acknowledge an offline device), printers, UPS units: reading. Logins and SNMP communities are never shown |
| `ipam_*`, `dns_*`, `cisco_*` | Subnets and hosts, DNS zones, records and the IPAM sync preview, Cisco switches, ports, config backups, drift, MAC/ARP lookup, VLANs and each switch's VLAN list: reading (`dns_create_health_monitors` only adds monitors; `cisco_accept_drift` and `cisco_resolve_drift` only change the dashboard's records) |
| `tickets_`, `notes_`, `wiki_` + `list_attachments` / `get_attachment` / `add_attachment` | Files on tickets, notes and wiki pages: list them, read one (an image comes back as an image, a text file as text; other types are described only) and add one (`text`, or `contentBase64` up to 1 MiB; the same allowed file types as the web app). No tool removes a file |
| `planning_center_*`, `propresenter_list`, `propresenter_get_*` | Planning Center plans and people, the ProPresenter computers and their status: reading. With several computers, every ProPresenter tool needs the `propresenter` id |
| `users_*`, `groups_*`, `settings_*`, `audit_list`, `cluster_get_status`, `planning_center_list_links` | Read-only administration: accounts, groups and what each may do, settings, the audit log, cluster health. Secrets in settings and in audit snapshots are hidden |
| `propresenter_next` and 2 more, `cisco_toggle_port` and 9 more, `dns_create_record` and 4 more, `ipam_create_subnet` and 4 more, `*_poll*` | **Equipment tools**, offered only to a token with the *Read, write and equipment* level: slides, switch ports and pushes, DNS records and sync, subnets and scans, "poll now" |

An agent is offered only the tools its token allows: a read-only token sees the reading tools, and a token limited to
some modules sees only those modules' tools. Adding or editing devices (hosts, printers, UPS, switches) is not offered: it is done in the web app. Anything that acts on live equipment (switch ports, DNS records, scans, ProPresenter slides)
are offered only to a token created with the *Read, write and equipment* level. Administration (accounts, groups, settings,
tokens, backups) can be read but never changed by an agent (`docs/mcp.md`). Records are never deleted by a tool, DNS records included.

Safety: `wiki_update_page` needs the `updatedAt` the agent last read, so it can't
overwrite an edit made since. Every edit is a revision you can revert from the page's
history, and there is no delete tool. To keep an agent inside one area, give its group
edit rights only on pages in that area (page ACLs). Each change is audited as the agent's
user; reads aren't.

## The assistant (optional, off by default)

An in-app chat (`/assistant`) that answers questions from the wiki, tickets and the monitoring data, using a model YOU
choose: the Claude API, or a server you run (Ollama, llama.cpp, vLLM, LM Studio or anything with an OpenAI-compatible
`/v1/chat/completions`). Nothing is sent anywhere until an Assistant admin has set it up and switched it on.

1. **Assistant > Settings** (an Assistant admin, or a site admin): pick the provider, the model (for Claude, a model id such as `claude-opus-5-5`; for your own
   server, its address ending in `/v1` and the model name) and, for Claude, the API key.
2. Press **Test connection**. Changing the provider, address, key or model later needs the test again.
3. Set the **prices per million tokens** and a **monthly budget** (or both prices 0 for a model you run yourself), and the
   per-person limits if the defaults (6 a minute, 100 a day) do not suit.
4. Give the groups who should use it the **Assistant** module (Admin > Groups): the user tier asks questions, the moderator tier
   also sees usage figures, the admin tier also sets it up. The admin group always has it.
5. Read the **privacy notice** on the same page and acknowledge it: the question, earlier turns of the conversation and what the
   lookups return go to that provider.
6. Only then can **Enabled** be switched on; the checklist on the page says what is still missing.

The assistant can only read, and only what the person asking can see; it never sees admin pages, settings, the audit log,
backups, accounts or tokens. Conversations are kept 30 days by default (`Keep conversations`, 0 = not kept), and the page shows
this month's questions, tokens and cost (**Assistant > Usage**). The budget notices (80% and 100% of the month) and provider-failure
notices go to the admin group and to every group holding the Assistant admin tier. Behind your own reverse proxy, do not buffer `/api/v1/assistant/chat` (it streams).

## Dockerized commands (no Node on host)

Every `make` target below can also be run via a one-off node container:

```bash
# install / lockfile
docker run --rm -v "$PWD":/w -w /w node:22-alpine sh -c 'corepack enable && pnpm install'

# typecheck
docker run --rm -v "$PWD":/w -w /w node:22-alpine sh -c 'corepack enable && pnpm typecheck'

# unit tests
docker run --rm -v "$PWD":/w -w /w node:22-alpine sh -c 'corepack enable && pnpm test'
```

The `Makefile` wraps these so you can just `make install`, `make typecheck`, `make test`.

## Backups and restores in the app (admin > Backups)

Administrators with `site:admin` can back up everything the dashboard holds from **Admin >
Backups**, on a schedule or on demand, download a copy to keep offline, and roll the whole site
back to any of them with a report of exactly what would change. It is the safety net for
"somebody deleted something" and "we need to go back to how it was last week". It is separate
from the operator-level backups under [Data & backup](#data--backup) (a copy of the database
servers' files, or Cockroach's own `BACKUP`), which remain the answer to losing a machine.

**What a backup is.** One `.tar.gz` file: every table that matters as JSON lines, and (unless you
untick "Include uploaded files") every uploaded file. Any archive tool can open it. The tables are
read in a single read-only transaction, so they agree with each other as of one moment. It works
the same on CockroachDB and YugabyteDB, since it reads and writes ordinary rows, and on a single
node or a cluster. **What it does not contain**, on purpose (`apps/api/src/backup/table-registry.ts`
decides this per table, and a unit test fails if a new table is added without a decision):
the audit log (a record of what happened must not be rewound), anything the system rebuilds by
itself (polled switch and metric history, search documents, the DNS sync ledger), per-node runtime
state (leases, queues, realtime events), sign-in sessions and one-time tokens, and the backup
list itself.

**The tabs.**

- **Backups**: make one now (name optional), see every backup with its size and contents,
  download, rename, delete. A download is two steps (an audited request returns a link that works
  for five minutes and only for the person who asked), then the file streams straight from storage.
- **Schedules**: daily, weekly or monthly at a time of day in a time zone you choose (daylight
  saving is followed), keeping the latest N backups of that schedule and deleting older ones.
  Several schedules are fine (a nightly one that keeps a week and a monthly one that keeps a year).
  A failed scheduled backup notifies the administrators (the `backup.failed` notification kind).
  Only the node leading the `backup-scheduler` job makes them, so a cluster makes each once.
- **Offsite**: copies of the backups in a second bucket (see below).
- **Restore**: pick a backup from the list, or **upload** a `.tar.gz` (one downloaded earlier, or
  from another installation). An uploaded file is checked end to end (every row count and every
  file's SHA-256) before it is offered. **Compare** shows what a restore would do to the data
  as it is now, grouped by area, with the rows by name (a ticket's title, a user's name) and, for a
  row that was edited, each changed column with its value now and in the backup. Secrets show only
  that they differ. It also lists files that would come back or be deleted, says what would happen
  to your own account (a restore can remove the very administrator who runs it), and lists
  problems and warnings. Then **Restore**, which needs the box ticked or unticked as you
  choose and the word `RESTORE` typed.

**What a restore does.** It is a full rollback: afterwards the data matches the backup. Rows added
since are deleted, rows deleted since come back, rows edited since are put back as they were, and
uploaded files follow (files made since are removed, missing ones are put back and checked
against the checksum recorded in the backup). All of it happens in **one database transaction**:
a failure part way, including a constraint, leaves the database exactly as it was. Two kinds of
column are left alone because pollers rewrite them every few seconds and rewinding them would only
make the data wrong: live status columns (a monitor's last check, a printer's toner level), which
the report also ignores so it is not full of changes nobody made.

While it runs, on every node, **changes are refused** (503, "a backup is being restored"),
reads keep working, periodic jobs skip their runs and the monitor worker pauses. By default a
**safety backup** of the current data is made first and kept in the list as a "Safety copy"
(the newest five are kept), so a restore can be undone by restoring that; the box that turns this
off is there for a reason: without it nothing can bring back what the restore removes. When it
finishes, caches are cleared on every node and search is rebuilt in the background; people may be
asked to sign in again if their account changed.

**Restoring only some of it.** The Restore tab lets you choose which **sections** to restore: People and
access, Settings, Helpdesk, Wiki, Notes, Checklists, Monitoring (everything under the Monitoring menu: services, infrastructure, UPS, Cisco, IPAM), Printers, Assets and rooms, Livestreams, Signage, and Files. Everything is
chosen by default, which is the full rollback above. Unchecking a section leaves that part of the site exactly
as it is now: it is not compared, not changed, and its uploaded files are not touched (uploaded files are only
restored or cleaned up when Files is chosen). The comparison is made for the sections you chose, and the
**Restore** button stays locked until the comparison matches the selection, so what you restore is exactly what
you saw. Because data refers to other data (a wiki page to its author, a ticket to the person who made it), two
rules protect what you left out, and the comparison lists both:

- **People who are not there.** A row that points at a person who no longer exists (a wiki page whose author has
  been deleted, or any restore onto a fresh installation) is handled by how the link is used. An *optional* link
  (a checklist's creator, a task's assignee, an attachment's uploader) is restored with the person left blank.
  A *required* owner or author of **notes, tickets, ticket comments and wiki pages** is restored under a disabled
  account named **Unknown user** (it cannot sign in and has no groups; it appears under the deleted users). The
  comparison counts both. Include "People and access" to bring the real people back and keep them as the owners;
  a note given to Unknown user is private to nobody who can sign in. Anything that belongs to one person
  (dashboard layouts, saved views, notification settings, API tokens, sign-in links) or assigns a person
  (checklist volunteers) is **skipped** instead, along with whatever depends on it, and listed as such.
- **Kept:** a row a restore would delete (it is not in the backup) that data you did not choose still uses (a user
  that a ticket still names) is kept, so nothing outside the restore is deleted or cascaded away.

In practice almost every link between sections points at People and access, so: restoring the wiki alone is
safe and usually complete, and restoring People and access alone keeps any user that other data still uses.
A restore that fails for any reason still changes nothing. The safety backup is always a full backup.

**Compatibility.** A backup from an older release restores into a newer one (columns added since
get their defaults; the report says so); one from a newer release is refused with a message. Saved
SMTP, OAuth and device passwords are encrypted with `AUTH_SECRET`: a backup records a fingerprint
of it, and restoring onto an installation with a different one needs an explicit "go ahead anyway"
and means re-entering those secrets. Moving a site to another installation is therefore: set up the
new one with the same `AUTH_SECRET`, upload the backup, restore.

**Offsite copies.** Backups made by a schedule are kept in the same object store as everything else, so losing
that store loses them too. **Admin > Settings > Backups** (also linked from the **Offsite** tab) takes the details
of a second, separate S3-compatible bucket: Backblaze B2, Amazon S3, Wasabi, or a MinIO or Garage on another
machine. Give it the endpoint (`host[:port]` or a URL), the bucket, the region if the service wants one, an access
key and secret (stored encrypted), a folder inside the bucket (default `lampstand/`) and how many copies to
keep (default 14; 0 keeps every copy). Then press **Test the connection** on the Offsite tab: it writes, reads back
and deletes a small file, so a wrong key or bucket is found now and not when the first backup is due. The switch
**Copy backups offsite** cannot be turned on until the endpoint, bucket and keys are filled in, and the bucket
cannot be the one the site keeps its own files in.

Once it is on, the node leading the `backup-offsite` job (every five minutes) copies each scheduled backup that
has not been copied, newest first, and checks the copy afterwards (its size, and the SHA-256 recorded when the
backup was made, so a damaged archive is never kept offsite as if it were good). A schedule has an **Also copy to
the offsite bucket** box (on by default); a manual backup or a safety copy can be copied by hand with **Copy
offsite** on its row. A failed copy is retried every 30 minutes; the first failure notifies the administrators
(once, until a copy succeeds again), and the reason is shown on the backup and on the Offsite tab. Old copies
beyond "copies to keep" are deleted from the bucket, and only files named like the site's own
(`lampstand-<time>-<id>.tar.gz` in that folder); give the key delete rights for that, or older copies stay
and a warning says so. Changing the bucket starts copying to the new one.

Getting a copy back after a disaster: install the site again, set the same bucket details under Settings >
Backups (copying does not have to be switched on), open the Offsite tab, **Show what is in the bucket** and
**Bring back** the copy you want. It joins your backup list as an uploaded backup, checked like any upload, and
is compared and restored as usual. Restore it on an installation with the original `AUTH_SECRET` if saved
passwords and tokens should keep working.

A copy is the same file you can download: it holds everything in the database and is **not encrypted again**.
Use a private bucket and a key that reaches only that bucket. The Security overview notes when backups are only
kept on the installation, and warns when copies are failing or the newest is more than eight days old.

**Checking that a backup can be restored.** A backup nobody has read back is a hope, not a backup. Every backup is
re-read from storage in full: the node leading the `backup-verify` job (every ten minutes) checks each of the newest
three ready backups once, a few minutes after it is made, and the newest one again after a week (storage can damage a
file that was fine). The check streams the stored file from its first byte to its last and confirms the size and
SHA-256 recorded when it was made, a clean decompression, every table's row count and every file's checksum as the
backup says, and that the rows themselves are usable: primary keys present and unique, required values filled, and every
link pointing at a row that is in the file. It writes nothing to the live data. The result is kept on the backup (a
**Checked** badge with the time, or **Check failed** with the reason); a **Check** button on each row does it on demand.
A failed check notifies the administrators once, is retried after six hours, and the Security overview calls the
newest backup failing **critical** (an older failing one is a warning, and none passing for a long time is a warning
too). This proves the file is whole and consistent; it is not a restore. The real thing is the rehearsal below.

**Rehearsing a restore on a throwaway cluster.** `make verify-restore` (`tests/cluster/verify-restore.sh`) takes a fresh
backup of the dev stack (reads only; it deletes the backup afterwards and leaves nothing behind), builds or reuses the
throwaway cluster of `tests/cluster/sim.sh` (its own `AUTH_SECRET`, its own different data), uploads the file to node 1,
runs the check above, compares, and restores with the safety copy on. A restore of a backup made elsewhere replaces the
very account that asked for it, so the script watches the restore from inside the cluster, then compares the database of
**every node** with the file using the app's own comparison, which must report no added, removed or changed row and no
file difference. Finally it signs in as the restored test user and reads notes, tickets, the wiki, checklists and
monitors. `make verify-restore ARGS="--archive file.tar.gz --no-signin"` rehearses a backup you already have (for a
file that does not contain the test user); `--keep` leaves the cluster up. Run it after a release, or monthly from cron
(`0 3 1 * * cd /path/to/lampstand && tests/cluster/verify-restore.sh >> /var/log/verify-restore.log 2>&1`). It
needs the cluster to be built from the current source, and it only ever restores into that cluster, never the dev stack.

**Things to know.**

- A backup holds password hashes and encrypted secrets. Treat downloaded files as private. Backups
  are available only to a signed-in browser session, never to an API token.
- Backups are stored in the object store (the same bucket as the uploads, under `backups/`), so
  they share its fate: losing the store loses the backups with it. Turn on offsite copies (above),
  download copies you cannot afford to lose, and keep the operator-level backups too (they also cover the audit log and
  history).
- A restore runs as one transaction, so it either completes or changes nothing. Measured on a
  deliberately slow setup (a single-node CockroachDB whose data directory is on NFS): about 26,500 rows
  restored into an empty database in 20 seconds; 262,300 rows holding about 200 MB of text (a site
  many times a church's size) backed up in 7 seconds, compared in 17 seconds using about 340 MB of
  memory, and restored into an empty database in 4 minutes, or rewound by 23,600 changes in under 2
  minutes. Writes are paused for the whole restore, so for a very large site pick a quiet hour. The
  polled history that makes databases large is excluded from backups; a site with many millions of
  rows in the backed-up tables could meet the database's transaction limits (not tried).
- If the node running a restore dies, the pause on changes lapses by itself within about 40 seconds
  and the data is untouched (the transaction never committed); the abandoned operation is marked
  failed within a few minutes. Tested by killing the node mid-restore (`tests/cluster/restore-node-death.py`).
- Only one backup, upload, comparison or restore runs at a time on the whole cluster; a second request
  is told so. Uploads are limited to 5 GiB by default (`BACKUP_MAX_UPLOAD_BYTES`).
- Archives with no record (a delete that failed, a node that died mid-upload) are swept up
  automatically every half hour.

**Testing.** The engine has integration tests against a real database that run on CockroachDB and on
YugabyteDB (`apps/api/test/backup.integration.test.ts`, with `TEST_DATABASE_URL`), unit tests for the
archive format, the schedule arithmetic and the table registry, smoke and browser tests for the pages
(which never restore on a live stack), and `tests/cluster/backup-restore.sh`, which does the whole thing
for real across the three nodes of the throwaway cluster (and `restore-node-death.py`, which kills the
node doing a restore): back up on one node, compare on another, restore
on the second while writes through the third are probed (refused during, accepted after), check the data
and a restored file byte for byte, search, undo the restore from the safety copy, move a backup through
download and upload, and let a schedule fire.

## Data & backup

### What is kept, and for how long

Tables that only grow are cleaned by age in the background (small batches, one node at a
time). Each window is a setting, and 0 keeps everything (the first three under `/admin/settings` > Site > Data retention; the monitoring one under **Monitoring > Settings**):

| Setting | Default | What it removes |
|---|---|---|
| `audit.retention_days` | 365 | audit log rows older than this |
| `notifications.retention_days` | 180 | notifications, read or not, older than this |
| `activity.retention_days` | 90 | activity feed events older than this |
| `monitoring.history_retention_days` | 365 | resolved incidents, resolved Cisco drift, finished host update runs |
| `assistant.history_retention_days` | 30 | Assistant conversations (set on **Assistant > Settings**) |

Signed-in browser records (the "where you are signed in" list) are removed 30 days after their last use, and ended ones after 90 days.

Infrastructure metrics (raw 7 days, 5-minute rollups 90 days, hourly 365 days) and uptime
checks (30 days) prune themselves. The first run after upgrading to a version with the
notification and activity windows removes whatever is older than them; a large backlog is
cleared over several runs.

These are the operator-level backups of the servers' own storage. For backups an administrator
makes and restores from the web UI (including scheduled ones), see
[Backups and restores in the app](#backups-and-restores-in-the-app-admin--backups).

All stateful data lives under `./data/` in the project directory via bind mounts:

```
./data/cockroach-1/    # CockroachDB store (DB tables, audit log, users, …)
./data/cockroach-2/    # (prod only) second cluster node
./data/cockroach-3/    # (prod only) third cluster node
./data/garage/data/    # uploaded files (wiki attachments, note images, …), Garage's data blocks
./data/garage/meta/    # Garage's metadata database, unless GARAGE_META_DIR puts it elsewhere (local disk!)
./data/meili/          # Meilisearch indexes
./data/caddy/          # Caddy state
./data/caddy-config/   # Caddy auto-generated config
```

For a full point-in-time backup, stop the stack and tar the directory:

```bash
make down
tar -czf backup-$(date +%F).tgz data/
make up
```

For a database-only backup that doesn't need downtime (bundled CockroachDB only):

```bash
make db-backup                 # writes ./backups/crdb-YYYYMMDD-HHMMSS.tgz
make db-restore FILE=./backups/crdb-20261003-233752.tgz CONFIRM=yes
```

The archive is a native CockroachDB `BACKUP` (not SQL), so it restores only into
CockroachDB. `db-restore` replaces the whole `lampstand` database: it stops the api, web and
monitor containers, restores into a temporary database, and only once that has succeeded
swaps it in for the live one and starts them again. Without `CONFIRM=yes` it only says
what it would do. These targets use the dev compose file; for the prod stack, take a
`tar` of `data/` as above.

That archive is local to the host. To keep a backup in the object store instead, so it
survives the host and any node can restore it:

```bash
make db-backup-s3                       # BACKUP DATABASE into s3://<bucket>/db-backups/
make db-list-s3                         # what is there
make db-restore-s3 CONFIRM=yes          # replace church with the latest backup
make db-backup-s3 PROD=1                # the prod stack
```

(`scripts/db-s3.sh`.) It uses the same `S3_*` settings and works with the bundled Garage or an
external store (the bucket must exist: Cockroach does not create it). A restore stops the api, web
and monitor, restores into a copy, and swaps it in only once that has succeeded, so a failed
restore leaves the live database untouched; on a fresh cluster with no `lampstand` database it
restores straight into place. Tested by backing up a database of 1.8 million rows into one
store and restoring it into a different cluster. Like the tarball, this is the bundled
CockroachDB only: an external database is backed up with its own tooling. The backups sit in
the same bucket as the uploads, so back that bucket up too if it is the bundled Garage.

In production, schedule one of these from cron. A backup that stays on the host is not a
backup: copy the tarballs off-box, or use the object-store form against a store elsewhere.

## Port collisions

`make up` runs `make check-ports` first. If any host-bound port (`EXTERNAL_PORT`,
`COCKROACH_UI_PORT`) is already taken by something *outside* this stack, the check
fails with a suggested free port and the env var to set. Edit `.env` and re-run.

Internal container ports (Next.js on `:3000`, NestJS on `:3001`) are **not** exposed
to the host — they live on the `lampstand_internal` docker bridge — so collisions with
other host processes on those ports do not affect this stack.

The bundled CockroachDB is on a bridge of its own, `lampstand_database`, which only the api, web and
monitor (and the updater, if you use it) share. On a single machine that database has no password, so this is
what keeps the other containers away from it. A container of your own that needs the database joins that network.
`scripts/db-s3.sh` connects the database to the object store's network while it runs, and disconnects it after.

## Troubleshooting

**`failed to prepare extraction snapshot ... parent snapshot ... does not exist` while building.** Docker's own
image store (containerd) is missing a layer it expects. It is a known problem when several images build at once and
share layers, or after an interrupted build or `docker prune`; it is not caused by the dashboard. The guided
installer handles it: it builds again one image at a time and, if that fails too, offers to clear Docker's build
cache (`docker builder prune -f`: build cache only, no images, containers or volumes). By hand: `docker builder prune
-f` and build again; if it persists, check free disk (`df -h /var/lib/docker`), restart Docker
(`sudo systemctl restart docker`), then `docker system prune` (removes unused images and containers).

| Symptom | Likely cause | Fix |
|---|---|---|
| `make up` aborts with "port in use" | another project on the host already binds that port | follow the suggestion the script prints — set the var in `.env` and re-run |
| `http://localhost:8100` 502 | api or web not yet healthy | `make logs`, wait for both to report ready |
| Cockroach won't start | volume from previous version | `make nuke` (DESTROYS DATA), then `make up` |
| Google sign-in fails with `redirect_uri_mismatch` | redirect URI in the OAuth client doesn't match | Copy the exact URI shown on `/admin/settings/google` into the client's Authorized redirect URIs |
| Enabled a provider but no sign-in button appears | toggle on but credentials missing, or cache | The button needs client ID + secret saved; provider config caches ~1 min — wait and reload `/signin` |
| Sessions log out on every request | `AUTH_SECRET` not stable | Ensure `.env` is mounted into both `web` and `api` (it is by default) |
| Signed out everywhere after changing a password | by design: a password change or reset ends every session of that account | Sign in again with the new password |
| Sign-in says "too many failed attempts" for a correct password | 10 failures on that account in 15 minutes (someone guessing, or a forgotten password) | Wait for the window to pass (the page says roughly how long); nothing to reset |
| Password-reset email arrives but its link does not open | **Site URL** (and `APP_URL`) unset, so the link is relative | Set **Site URL** in `/admin/settings`; the api log shows "has a relative link" |
| Microsoft sign-in does nothing or returns to the sign-in page | no allowed domains on a `common`/`organizations`/`consumers` tenant, or the account's sign-in name is on another domain | Set **Allowed email domains** (list the sign-in domain) or a specific tenant; the web log names the reason |
| A switch shows "SSH host key ... is not the one recorded" | the switch was replaced or its keys regenerated (or something is intercepting the connection) | If you expected it, press **Trust new host key** on the switch page; otherwise investigate |
| Someone lost their phone and recovery codes | two-factor enrolled | `/admin/users` > Manage > Two-factor > Remove, then they enroll again |
| Live updates stop after putting a proxy in front | the handshake's origin differs from the host the proxy passes | Pass the original `Host` (or `X-Forwarded-Host`), or list the public origin in `APP_URL` |
| Audit log empty after mutations | hitting an unaudited route or interceptor disabled | Check the route exists in `apps/api/src` and the controller is under a module that imports `AuditModule` |

For anything else, `make logs` and grep for `error`. If it's a code bug, file an issue.

## Uninstall / wipe

```bash
make down       # stop containers, keep volumes (data preserved)
make nuke       # stop + delete all volumes (DESTROYS ALL DATA)
```
