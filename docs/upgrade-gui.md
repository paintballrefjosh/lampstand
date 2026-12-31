# Upgrading from the web interface

Status: **all four phases built** (2026-12-17): a server or a cluster can be upgraded from Admin > Updates, and the
installer asks whether to turn it on. A cluster on separate machines works (2026-12-30). **Not tried:** pulling published images from the
runner, SELinux in enforcing mode, an NFS export that restricts root (`root_squash`).
On 2026-12-24 `tests/updater/e2e.sh` passed with the checkout and databases on NFS (version 3, root not
restricted; the object store's metadata on local disk) and under Fedora 42 with Docker's own packages (its own Docker
in a privileged container, so with the Ubuntu host's kernel). Three nodes on YugabyteDB with an
external object store were upgraded (with a migration) and taken back on 2026-12-23; there the script takes no backup and says so.

How phase 4 differs from the text below:

- An interrupted run is finished, not repaired. The updater compares the build the app reports (`cluster_nodes`) with the
  commit checked out; when the app is behind, or `data/upgrade/drained` is left, the node is **unfinished** and the checked-out
  version is offered again. `upgrade.sh` then treats what runs as the old version, for the plan and for going back.
- An interrupted **rollback** (checkout older than what runs) is not detected; the newer version is simply offered again. Decided
  2026-12-23: that is enough, since upgrading again (or going back again) recovers it.
- The installer asks, in a git clone with an `origin`; default no.

How phase 3 differs from the text below:

- The plan over all nodes is one pure function, `planUpgrade`. Every app node must be live with an updater, and all must
  offer the same commit. A node seen in the last day that has gone quiet blocks a start.
- Nodes go in `NODE_ID` order (last first when going back); the first takes the backup. A node starts 10 seconds after the
  one before it succeeded.
- Going back includes only the nodes that recorded the same earlier version.
- "Stop after this node" cancels what is queued. A running step whose updater has been silent for 10 minutes can be given
  up on.
- The cluster overlay mounts the database CA into the updater.

How phase 2 differs from the text below:

- The supervisor does the looking. It fetches, asks GitHub for the newest commit with a successful CI run (sections 7.1 and
  7.2), works out what would change and reports it with its heartbeat; the API presents that and accepts only that commit.
- A step's log is a capped column on `upgrade_steps`; there is no `upgrade_log_chunks` table.
- The routes are `GET /admin/updates/upgrade` and `POST /admin/updates/{start,rollback,cancel}`.
- The Security overview check is built.

## 1. Goal

A site admin sees that a newer version exists, reads what it changes, and starts the upgrade from Admin > Updates, on one
server or a cluster, without a shell. Everything needed ships in the compose stack: no scripts, services or timers installed
on the host.

Not in scope: automatic or scheduled upgrades, choosing an arbitrary branch or commit, upgrading the database or object
store images beyond what `scripts/upgrade.sh` already does, and installing new nodes.

## 2. What exists

| Piece | Where | Use here |
|---|---|---|
| Version check, changelog, admin notification | `apps/api/src/updates/`, Admin > Updates | Extended with a target commit and the upgrade controls |
| Upgrade of one node: backup, build or pull, migrate, swap, verify, roll back | `scripts/upgrade.sh` | Run as is, with the changes in section 8 |
| Upgrade of all nodes, one at a time, over SSH | `scripts/upgrade-cluster.sh` | Not used: its ordering rules are reproduced without SSH (section 7) |
| Cluster node list and build ids | `cluster_nodes` | Plan and progress |

`upgrade.sh` stays the only implementation of an upgrade, and running it by hand keeps working.

## 3. Components

```
 Admin > Updates --> API --> rollout tables (database)
                                   ^
                                   |  claim, progress, result
                             updater (supervisor)          compose service, no ports
                                   |  starts, reads files
                                   v
                             upgrade runner                temporary container
                                   |
                                   +--> scripts/upgrade.sh --> docker compose
```

### 3.1 The supervisor (`services/updater`)

A small Node service in the compose stack, one per app node.

- Heartbeats, so the API knows which nodes can be upgraded.
- Claims its node's step with a conditional UPDATE.
- Validates the request (section 6) and starts the runner.
- Copies the runner's phase, log and result from files into the database.
- Recreates itself on the new image after a successful upgrade.

### 3.2 The runner

A container from the same image as the supervisor, started with `docker run` under a fixed name
(`lampstand-upgrade-runner`), not as a compose service. It is therefore never part of what `upgrade.sh` swaps, including when
`infra/` changed and everything is recreated.

- Takes the target version's `upgrade.sh` from git into `data/upgrade/upgrade.next.sh` and runs it with `UPGRADE_ROOT`, as
  `upgrade-cluster.sh` does, so a fix to the script applies to the upgrade that delivers it.
- Writes `data/upgrade/rollouts/<step id>/` (`phase`, `log`, `result`). It has no database access of its own.
- Exits when the script does.

Files, not a direct connection, carry progress because the app restarts in the middle: nothing is lost while the API, the
supervisor or the database connection is away.

### 3.3 The image

Node on Alpine plus `bash`, `git`, `docker-cli`, the compose and buildx plugins, `curl` and `flock`. The scripts are written
for GNU tools on a normal host, so each command they use must be checked against what the image provides.

The runner uses the image of the version being upgraded **from**. A release that needs a new tool in the runner has to ship
the tool one release before the script uses it.

## 4. Running the scripts inside a container

| Assumption in the scripts | What the runner needs |
|---|---|
| Compose's relative bind mounts resolve on the host | The checkout mounted at the **same absolute path** as on the host (`LAMPSTAND_DIR`, set by `compose.sh`) |
| `git` leaves files owned by the person who installed | Run as the checkout owner's uid and gid, plus the group of the Docker socket |
| `cluster.sh` checks `http://127.0.0.1:<port>/healthz` | `--network host` on the runner |
| One upgrade at a time (`flock` on `data/upgrade/lock`) | Works unchanged: a manual run and a runner share the lock file |
| `docker login` for a private `IMAGE_REGISTRY` | Not available in the container. First version: public registries or local builds only |
| Free disk check reads Docker's data directory | Not visible; the warning is skipped, so preflight needs its own check |
| `BUILD_ID` in the environment overrides the build id | The image must not set it; the runner also unsets it |
| The runner's Compose is the same version as the host's | It is not (Alpine ships 5.x, a host may have 2.x), and versions hash an unchanged service differently: a plain `up -d` would recreate the database. See 8.6 |

NFS that leaves root alone (`no_root_squash`) works (tried 2026-12-24). An export that restricts root has not been tried.

`compose.sh` adds the `updater` profile; the supervisor (phase 2) will also need the checkout's path, owner and the socket's group, which `launch.sh` reads from the files themselves. `build_images` and
`pull_images` in `upgrade.sh`, and `release.sh`, must include the updater image, or `up --no-build` fails when `infra/`
changed.

## 5. Turning it on

Off by default. `UPGRADE_FROM_UI=yes` in `.env` enables the `updater` compose profile. The installer asks. **It cannot be
switched on from the web interface**, so a compromised admin account cannot grant itself control of Docker.

Existing installations need one manual upgrade, then the `.env` line and `scripts/compose.sh --prod up -d`.

## 6. Security

The supervisor and runner hold the Docker socket and the checkout, including `.env`. That is root on the host. The design
keeps what can be asked of them very small.

- **The request is a step id and a commit.** No arguments, paths or commands come from the database.
- **The updater verifies the commit itself** after its own `git fetch`: it must be on `origin/master` and a descendant of
  what runs now. A rollback may only go to the recorded `PREV_COMMIT`.
- **The source is the checkout's `origin`.** The "update repository" site setting is editable by an admin and is only used to
  look. When the two differ, the upgrade button is disabled and the page shows **why and how to fix it** next to it: both
  addresses, that upgrades come from the server's checkout, and either change the setting back (with a link to it) or, to
  really switch source, run `git remote set-url origin <url>` in the checkout on every node. A fork cloned directly needs
  only the setting to match. Spelling differences (a trailing `.git` or `/`) are not a mismatch.
- **Every other disabled state does the same**: the reason and the next step, never a bare greyed-out button (no updater on a
  node, local changes in a checkout, a restore or update run in progress).
- **Who may ask:** `site:admin`, `@SessionOnly()` (no API tokens), and a fresh password or 2FA code. The app has no such
  re-check today, so it has to be built. The routes are excluded from MCP in `route-rules.ts`.
- **No ports.** The supervisor only makes outbound connections.
- Every start, cancel and rollback is audited. The Security overview reports that upgrades from the web are enabled.

Anyone who can push to `master` can run code on the servers. That is already true of a manual upgrade; a button makes it
happen with less looking. Requiring signed commits or tags is a possible later addition.

## 7. The rollout

### 7.1 Choosing the target

The newest commit on `master` with a successful CI run. CI cancels superseded runs, so this is not always the head. The
update check reads this from the repository's public API. For a repository host where CI results cannot be read, the page
says the commit is unchecked and asks for a confirmation.

### 7.2 Preflight

Start is refused when:

- an app node has no live updater, or is not on a healthy build;
- a checkout has local changes;
- a restore, a backup or a host update run is in progress (restarting the API fails a live run);
- another rollout is open;
- there is too little disk space.

The page shows the plan first: the commits, new migrations, new `.env.example` settings, whether `infra/` changes, whether a
database backup will be taken (none with an external database), and whether images are pulled or built.

### 7.3 Order and states

One step per app node, in a fixed order, the node that takes the backup first. Data-only witness nodes are skipped, as
today. A step is claimable only when every earlier step succeeded.

`queued -> running (backup, images, migrate, swap, verify) -> succeeded | rolled_back | failed | interrupted`

- The first step that does not succeed stops the rollout. Earlier nodes stay upgraded; mixed versions are safe because
  migrations are additive.
- `upgrade.sh` already drains, verifies, rolls back and undrains its node.
- Cancel applies only to steps that are still queued.
- A runner that vanished without a result (a host reboot) makes the step `interrupted`. It is never retried automatically.
- A supervisor that starts while a runner exists follows it instead of starting another.

### 7.4 What the admin sees

A step list with the current phase and log. While the app restarts, the page says it is reconnecting and keeps polling; when
the build id changes it reloads. If the app does not come back, the log is on the node in `data/upgrade/`, and the guide
says how to read it.

## 8. Changes to `upgrade.sh`

1. Write each phase and the outcome to a file named by an environment variable. Parsing the colored headings would be
   fragile.
2. Distinguish "rolled back" from "failed and needs a person" by exit status.
3. Confirm a run with no terminal (`--yes`, `NO_COLOR`), including the `tee` log.
4. Build and pull the updater image.
5. After a rollback the checkout is left on a detached commit, and a later `--to` keeps it detached, which makes a plain
   manual `upgrade.sh` refuse. Return to the recorded branch when the target is on it. A failed build or migration did the
   same; it now puts the branch back.
6. When `infra/` changed, recreate only the services whose configuration hash differs between the old and the new checkout,
   both read by the same Compose binary, instead of a plain `up -d`. The app services are always swapped.

All six are done. Exit statuses: 0 done, 1 nothing changed, 2 bad arguments, 3 rolled back, 4 needs a person.

One consequence: app containers recreated by the runner carry the runner's hashes, so a later manual `compose up -d` with
another Compose version recreates them once more. The database and object store keep theirs.

## 9. Data

| Table | Holds |
|---|---|
| `upgrade_rollouts` | Target and previous commit, who asked, state, times |
| `upgrade_steps` | One per node: state, phase, result |
| `upgrade_log_chunks` | Output, capped per step |
| `upgrade_agents` | Heartbeat and what each updater can do |

All are `skip` in `backup/table-registry.ts`: a restore must never bring back a pending request. Finished rollouts and their
logs are pruned by `RetentionService`. Migrations are additive, and an updater one release old must keep working with the
new schema.

## 10. Phases

1. **Scripts and image.** The section 8 changes; the updater image; run `upgrade.sh` from the runner on a throwaway install.
   This proves section 4 before anything is built on it.
2. **Single node, end to end.** Tables, supervisor, API, re-check, page, rollback button.
3. **Cluster.** Ordering, preflight across nodes, stop on failure.
4. **Hardening.** Interrupted runs, installer question, Security overview check, `INSTALL.md`.

Likely a major version bump.

### Tests

- Unit: request validation (a commit not on `master`, an older commit, a different origin), step state changes, claims by two
  supervisors.
- `tests/upgrade/`: the phase file and exit statuses with the existing fake compose.
- A real single install and a real three-node cluster in throwaway checkouts, as `tests/installer/e2e.sh` does, including a
  failed build, a failed health check, an `infra/` change and a killed runner.
- Never against the live dev stack's prod compose file or production.

`scripts/rebuild.sh`, the compose files, `install.sh`, `tests/installer/dry-run.sh` and the `paths` in
`.claude/rules/install-upgrade.md` all need the new service.

## 11. Open questions

- **Published images.** Building on each node works but is slow. Publishing from CI would make upgrades quicker and the
  "verified by CI" rule stronger. None were found at `ghcr.io/paintballrefjosh/lampstand-api` for the current commit.
- **Supervisor database access.** Proposed: its own connection with the app's `DATABASE_URL`, plus the CA certificate on a
  bundled cluster. A login limited to the upgrade tables would be stricter and needs more setup.
- **Rollback button in the first version.** Proposed: yes, the script already supports it.
