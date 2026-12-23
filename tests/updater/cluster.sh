#!/usr/bin/env bash
#
# Upgrades from the web interface on a cluster: three simulated nodes on this host (tests/cluster/sim.sh), each a git
# checkout with the updater on, upgraded and rolled back through the API. The live dev stack is not touched.
#
#   tests/updater/cluster.sh up [yugabyte]   start the cluster and make each node a checkout. With `yugabyte` the nodes share
#                                    a throwaway YugabyteDB and object store they do not run (tests/cluster/shape-d.sh)
#   tests/updater/cluster.sh run     the scenario
#   tests/updater/cluster.sh down    remove everything
#
# Environment: SIM_DIR (default ~/lampstand-sim; local disk, not NFS).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
export SIM_DIR="${SIM_DIR:-$HOME/lampstand-sim}" SIM_UPGRADE=yes
SIM="$REPO/tests/cluster/sim.sh"
DEV="$SIM_DIR/dev"                       # where new "releases" are committed
REPOSITORY=https://git.example.test/t/lampstand
BASES=http://localhost:8201,http://localhost:8202,http://localhost:8203
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
die() { echo "cluster-e2e: $*" >&2; exit 1; }
node() { echo "$SIM_DIR/node$1"; }
origin() { echo "$(node "$1")/data/test-origin.git"; }   # inside the checkout, which is all a runner sees

up() {
  local n
  case "${1:-}" in
    yugabyte) SHAPE_D_NODES=3 bash "$REPO/tests/cluster/shape-d.sh" up yugabyte; echo yugabyte >"$SIM_DIR/engine" ;;
    "") bash "$SIM" up 3; echo cockroach >"$SIM_DIR/engine" ;;
    *) die "the engine is yugabyte, or nothing for the bundled database" ;;
  esac
  for n in 1 2 3; do
    git init -q --bare -b master "$(origin "$n")"
    (cd "$(node "$n")" && git init -q -b master && echo '/garage-meta/' >>.git/info/exclude)
  done
  (cd "$(node 1)" && git add -A && git commit -qm "release 1" && git remote add origin "$(origin 1)" && git push -q -u origin master)
  # The same commit on every node, so that they have the same build id.
  for n in 2 3; do
    (cd "$(node 1)" && git push -q "$(origin "$n")" master)
    (cd "$(node "$n")" && git remote add origin "$(origin "$n")" && git fetch -q origin && git reset -q origin/master && git branch -q -u origin/master)
    [[ -z "$(git -C "$(node "$n")" status --porcelain)" ]] || die "node $n differs from node 1"
  done
  git clone -q "$(origin 1)" "$DEV"
  for n in 1 2 3; do
    (cd "$(node "$n")" && git config url."$(origin "$n")".insteadOf "$REPOSITORY" && git remote set-url origin "$REPOSITORY")
    bash "$SIM" in "$n" bash scripts/cluster.sh up
  done
  echo "cluster-e2e: ready"
}

pass=0; failn=0
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then pass=$((pass + 1)); echo "  ok    $what"; else failn=$((failn + 1)); echo "  FAIL  $what"; fi; }
release() { # message: commit what is in the dev clone and publish it to every node's origin
  (cd "$DEV" && git add -A && git commit -qm "$1" && git push -q origin master && for n in 2 3; do git push -q "$(origin "$n")" master; done && git rev-parse HEAD)
}
running() { bash "$SIM" in "$1" bash scripts/compose.sh --prod exec -T api printenv BUILD_ID | tr -d '\r\n'; }
all_run() { local n; for n in 1 2 3; do [[ "$(running "$n")" == "${1:0:12}" ]] || return 1; done; }
# The ids of each node's database and object store containers: an upgrade must not replace them.
ids() {
  if [[ "$(engine)" == yugabyte ]]; then docker inspect -f '{{.Id}}' sd-db sd-s3; return; fi
  local n s; for n in 1 2 3; do for s in cockroach garage; do echo "$n $s $(bash "$SIM" in "$n" bash scripts/compose.sh --prod ps -q "$s")"; done; done
}
engine() { cat "$SIM_DIR/engine"; }
# Whether the column release 2 adds is there, asked through the app's own connection.
migrated() {
  bash "$SIM" in 1 bash scripts/compose.sh --prod exec -T api node -e 'const { createPool } = require("@lampstand/shared/db"); const p = createPool({ name: "upgrade-test" }); p.query("select upgrade_test from signage_floors limit 1").then(() => process.exit(0), () => process.exit(1))'
}
# A release with a migration: two statements, one of them a table change.
add_migration() {
  (cd "$DEV/apps/api/migrations" && printf 'ALTER TABLE "signage_floors" ADD COLUMN IF NOT EXISTS "upgrade_test" text;\n--> statement-breakpoint\nCREATE INDEX IF NOT EXISTS "signage_floors_upgrade_test_idx" ON "signage_floors" ("upgrade_test");\n' >9999_upgrade_test.sql \
    && docker run --rm -v "$PWD/meta:/m" -u "$(id -u):$(id -g)" node:22-alpine node -e 'const f = "/m/_journal.json", fs = require("fs"), j = JSON.parse(fs.readFileSync(f)); const l = j.entries.at(-1); j.entries.push({ ...l, idx: l.idx + 1, when: l.when + 1000, tag: "9999_upgrade_test" }); fs.writeFileSync(f, JSON.stringify(j, null, 2))')
}
# Note every moment at which no node passes its health check.
watch_site() {
  while :; do
    curl -fsS -m 3 -o /dev/null http://127.0.0.1:8201/healthz 2>/dev/null || curl -fsS -m 3 -o /dev/null http://127.0.0.1:8202/healthz 2>/dev/null \
      || curl -fsS -m 3 -o /dev/null http://127.0.0.1:8203/healthz 2>/dev/null || date +%T >>"$SIM_DIR/outages"
    sleep 1
  done
}
scenario() { # phase, target
  if docker run --rm --network host -v "$REPO/tests/updater:/t:ro" -e PHASE="$1" -e BASES="$BASES" -e REPOSITORY="$REPOSITORY" -e TARGET="$2" -e ENGINE="$(engine)" \
    node:22-alpine node /t/cluster.mjs; then pass=$((pass + 1)); else failn=$((failn + 1)); fi
}

run() {
  [[ -d "$DEV" ]] || die "not up; run '$0 up' first."
  local first c db
  first="$(git -C "$(node 1)" rev-parse HEAD)"; db="$(ids)"
  bash "$SIM" in 1 bash scripts/compose.sh --prod exec -T api node dist/scripts/reset-test-user.js >/dev/null
  : >"$SIM_DIR/outages"
  watch_site & WATCHER=$!
  trap 'kill "$WATCHER" 2>/dev/null || true' EXIT

  echo "== a good release, then back"
  echo "// release 2" >>"$DEV/apps/api/src/main.ts"; add_migration; c="$(release "release 2")"
  if migrated >/dev/null 2>&1; then die "the test column is already there: start from a fresh cluster"; fi
  scenario good "$c"
  check "the release's migration was applied" migrated
  check "every node runs the first version again" all_run "$first"

  echo "== a release that does not start"
  echo 'if (process.env.NODE_ENV) process.exit(1);' >>"$DEV/apps/api/src/main.ts"; c="$(release "release 3, crashes")"
  scenario fail "$c"
  check "every node runs the first version" all_run "$first"

  kill "$WATCHER" 2>/dev/null || true
  check "some node answered the whole time" test ! -s "$SIM_DIR/outages"
  check "database and object store containers untouched" test "$(ids)" = "$db"
  echo; echo "passed: $pass, failed: $failn"
  [[ $failn -eq 0 ]]
}

down() {
  docker rm -f lampstand-upgrade-runner >/dev/null 2>&1 || true
  if [[ -f "$SIM_DIR/engine" && "$(engine)" == yugabyte ]]; then bash "$REPO/tests/cluster/shape-d.sh" down; else bash "$SIM" down; fi
}

case "${1:-}" in
  up) up "${2:-}" ;;
  run|down) "$1" ;;
  *) sed -n '3,12p' "$0"; exit 2 ;;
esac
