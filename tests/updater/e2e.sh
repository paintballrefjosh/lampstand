#!/usr/bin/env bash
#
# The upgrade runner (services/updater) against a real install: a throwaway production stack in its own folder, with its
# own project, ports, images, data and git origin. The live dev stack is not touched, and nothing is pruned.
#
#   tests/updater/e2e.sh install    copy the working tree and install it
#   tests/updater/e2e.sh run        upgrade it from the runner: good, infra change, bad build, unhealthy, rollback
#   tests/updater/e2e.sh down       remove everything
#
# Environment: UP_DIR (default ~/lampstand-wiz-up). It may be on a network drive; then UP_META must name a new folder on a
# local disk, because the installer refuses a network drive for the object store's metadata.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
UP_DIR="${UP_DIR:-$HOME/lampstand-wiz-up}"
META="${UP_META:-$UP_DIR/meta}"
D="$UP_DIR/node"                       # the installation's checkout
ORIGIN="$D/data/test-origin.git"       # inside it, so the runner (which sees only the checkout) can fetch
DEV="$UP_DIR/dev"                      # where new "releases" are committed
IMG=lampstand-wizup-updater
REPOSITORY=https://git.example.test/t/lampstand
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
die() { echo "e2e: $*" >&2; exit 1; }
dc() { (cd "$D" && bash scripts/compose.sh --prod "$@"); }

install() {
  [[ ! -e "$UP_DIR" ]] || die "$UP_DIR exists; run '$0 down' first."
  [[ ! -e "$META" ]] || die "$META exists; run '$0 down' first."
  mkdir -p "$D"
  (cd "$REPO" && tar --exclude=./data --exclude=node_modules --exclude=.pnpm-store --exclude=.turbo --exclude=./.git \
      --exclude=.next --exclude=dist --exclude=./backups --exclude=./.env --exclude=./.claude --exclude=tsconfig.tsbuildinfo \
      --exclude=__pycache__ --exclude='./.install*' --exclude='./.env.bak*' --exclude=./.last-rebuild --exclude=./.last-migrate -cf - .) | tar -xf - -C "$D"
  mkdir -p "$D/data" "$META"
  (cd "$D" && git init -q -b master && git add -A && git commit -qm "release 1")
  git init -q --bare -b master "$ORIGIN"
  (cd "$D" && git remote add origin "$ORIGIN" && git push -q -u origin master)
  local net octet=120
  for net in internal database; do
    docker network inspect "wizup_$net" >/dev/null 2>&1 || docker network create --subnet "10.98.$octet.0/24" \
      --label com.docker.compose.project=wizup --label "com.docker.compose.network=$net" "wizup_$net" >/dev/null
    octet=$((octet + 50))
  done
  cat >"$UP_DIR/answers" <<ANS
ENV_COMPOSE_PROJECT_NAME=wizup
ENV_API_IMAGE=lampstand-wizup-api
ENV_WEB_IMAGE=lampstand-wizup-web
ENV_MONITOR_IMAGE=lampstand-wizup-monitor
ENV_VISION_IMAGE=lampstand-wizup-vision
ENV_GARAGE_IMAGE=lampstand-wizup-garage
ENV_UPDATER_IMAGE=$IMG
UPGRADE_FROM_UI=yes
GARAGE_META_DIR=$META
EXTERNAL_PORT=8297
REUSE_SECRET=no
CONFIRM=yes
NOWAIT=yes
SETUP=single
DB_MODE=bundled
S3_MODE=bundled
PROXY_STRICT=yes
BEHIND_LB=no
STACK=production
ANS
  (cd "$D" && NO_COLOR=1 ./install.sh --answers "$UP_DIR/answers")
  # A repository address for the settings and the updater to agree on; git itself reads the local copy.
  (cd "$D" && git config url."$ORIGIN".insteadOf "$REPOSITORY" && git remote set-url origin "$REPOSITORY")
  dc up -d updater
  git clone -q "$ORIGIN" "$DEV"
  echo "e2e: installed in $D (http://localhost:8297)"
}

pass=0; failn=0
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then pass=$((pass + 1)); echo "  ok    $what"; else failn=$((failn + 1)); echo "  FAIL  $what"; fi; }
release() { (cd "$DEV" && git add -A && git commit -qm "$1" && git push -q origin master && git rev-parse HEAD); }
ids() { local s; for s in cockroach-1 cockroach-2 cockroach-3 garage meilisearch; do echo "$s $(dc ps -q "$s")"; done; }
running() { dc exec -T api printenv BUILD_ID | tr -d '\r\n'; }
site() { curl -fsS -m 10 -o /dev/null http://127.0.0.1:8297/healthz; }
# Start the runner as the supervisor will, and wait for its result.
upgrade() { # id target options...
  local out="$D/data/upgrade/rollouts/$1" i=0
  (cd "$D" && bash services/updater/launch.sh "$IMG" "$@" >/dev/null)
  until [[ -f "$out/result" ]]; do
    i=$((i + 5)); (( i < 1800 )) || die "no result after 30 minutes; see $out/log"
    docker container inspect lampstand-upgrade-runner >/dev/null 2>&1 || { sleep 5; [[ -f "$out/result" ]] || die "the runner vanished; see $out/log"; }
    sleep 5
  done
  while docker container inspect lampstand-upgrade-runner >/dev/null 2>&1; do sleep 1; done
  echo "  -- $1: exit $(cat "$out/result"), $(tail -n 1 "$out/phase")"
}
result() { cat "$D/data/upgrade/rollouts/$1/result"; }
outcome() { tail -n 1 "$D/data/upgrade/rollouts/$1/phase"; }

run() {
  [[ -d "$D" ]] || die "not installed; run '$0 install' first."
  local first second third db c
  db="$(ids)"; first="$(git -C "$D" rev-parse HEAD)"

  echo "== a code change"
  echo "// release 2" >>"$DEV/apps/api/src/main.ts"; second="$(release "release 2")"
  upgrade t1 "$second" --prod --no-prune
  check "succeeds" test "$(result t1)" = 0
  check "phases were recorded" grep -q "^phase=verify" "$D/data/upgrade/rollouts/t1/phase"
  check "runs the new build, not 'dev'" test "$(running)" = "${second:0:12}"
  check "took a database backup from inside the runner" grep -q "backup done" "$D/data/upgrade/rollouts/t1/log"
  check "database and object store containers untouched" test "$(ids)" = "$db"
  check "site answers" site

  echo "== an infrastructure change (the proxy's environment)"
  sed -i '0,/      TRUSTED_PROXIES_STRICT:/s//      E2E_MARK: "1"\n      TRUSTED_PROXIES_STRICT:/' "$DEV/infra/docker-compose.prod.yml"
  third="$(release "release 3")"; c="$(dc ps -q proxy)"
  upgrade t2 "$third" --prod --no-prune
  check "succeeds" test "$(result t2)" = 0
  check "the changed service was recreated" test "$(dc ps -q proxy)" != "$c"
  check "database and object store containers untouched" test "$(ids)" = "$db"
  check "site answers" site

  echo "== a build that fails"
  echo "this is not typescript (" >>"$DEV/apps/api/src/main.ts"
  c="$(release "release 4, broken build")"
  upgrade t3 "$c" --prod --no-prune
  check "fails with nothing changed" bash -c "[[ $(result t3) == 1 && $(outcome t3) == outcome=unchanged ]]"
  check "the checkout is where it was, on its branch" bash -c "[[ \$(git -C '$D' rev-parse HEAD) == $third && \$(git -C '$D' symbolic-ref --short HEAD) == master ]]"
  check "site answers" site

  echo "== a version that does not start"
  (cd "$DEV" && git revert --no-edit HEAD >/dev/null && echo 'if (process.env.NODE_ENV) process.exit(1);' >>apps/api/src/main.ts)
  c="$(release "release 5, crashes")"
  upgrade t4 "$c" --prod --no-prune
  check "rolls back by itself" bash -c "[[ $(result t4) == 3 && $(outcome t4) == outcome=rolled_back ]]"
  check "the previous build runs" test "$(running)" = "${third:0:12}"
  check "database and object store containers untouched" test "$(ids)" = "$db"
  check "site answers" site

  echo "== requests that are refused"
  upgrade t5 "$first" --prod --no-prune
  check "an older commit" bash -c "[[ $(result t5) == 1 ]] && grep -q 'does not come after' '$D/data/upgrade/rollouts/t5/log'"
  upgrade t6 "0000000000000000000000000000000000000000" --prod --no-prune
  check "a commit the repository does not have" bash -c "[[ $(result t6) == 1 ]] && grep -q 'has no commit' '$D/data/upgrade/rollouts/t6/log'"

  echo "== rollback on request, then forward again"
  sed -i '/process.env.NODE_ENV) process.exit/d' "$DEV/apps/api/src/main.ts"; c="$(release "release 6")"
  upgrade t7 "$c" --prod --no-prune
  check "upgrades" test "$(result t7)" = 0
  upgrade t8 rollback --prod --no-prune
  check "rolls back" bash -c "[[ $(result t8) == 0 ]]"
  check "to the version before" test "$(running)" = "${third:0:12}"
  upgrade t9 "$c" --prod --no-prune
  check "upgrades again" test "$(result t9)" = 0
  check "back on the branch" test "$(git -C "$D" symbolic-ref --short HEAD)" = master

  echo "== pulled by hand, and the new version does not start: back to what was running, not to the same build"
  local ran; ran="$(running)"
  echo 'if (process.env.NODE_ENV) process.exit(1);' >>"$DEV/apps/api/src/main.ts"; c="$(release "release 7, crashes")"
  git -C "$D" pull -q --ff-only origin master
  upgrade t10 "$c" --prod --no-prune
  check "rolls back" bash -c "[[ $(result t10) == 3 ]]"
  check "to the version that was running" test "$(running)" = "$ran"
  check "site answers" site

  echo "== through the API, after a runner that was killed mid-build"
  sed -i '/process.env.NODE_ENV) process.exit/d' "$DEV/apps/api/src/main.ts"; echo "// release 8" >>"$DEV/apps/api/src/main.ts"
  c="$(release "release 8")"
  (cd "$D" && bash services/updater/launch.sh "$IMG" t11 "$c" --prod --no-prune >/dev/null)
  until [[ "$(git -C "$D" rev-parse HEAD)" == "$c" ]]; do
    [[ ! -f "$D/data/upgrade/rollouts/t11/result" ]] || die "t11 finished before it could be killed"
    sleep 1
  done
  docker rm -f lampstand-upgrade-runner >/dev/null
  check "the killed run left the old build running" test "$(running)" = "$ran"
  dc restart updater >/dev/null 2>&1   # it looks again at once, rather than in five minutes
  dc exec -T api node dist/scripts/reset-test-user.js >/dev/null
  if docker run --rm --network host -v "$REPO/tests/updater:/t:ro" -e BASE=http://localhost:8297 -e REPOSITORY="$REPOSITORY" -e TARGET="$c" -e UNFINISHED=yes \
      node:22-alpine node /t/api.mjs; then pass=$((pass + 1)); else failn=$((failn + 1)); fi
  check "database and object store containers untouched" test "$(ids)" = "$db"

  echo "== afterwards, on the host"
  check "no file outside data/ changed owner" bash -c "[[ -z \$(find '$D' -path '$D/data' -prune -o ! -user $(id -un) -print | head -n 1) ]]"
  check "upgrade.sh on the host agrees about what runs" bash -c "[[ \$(cd '$D' && bash scripts/upgrade.sh --prod --status | tail -n 1) == current ]]"
  echo; echo "passed: $pass, failed: $failn"
  [[ $failn -eq 0 ]]
}

down() {
  docker rm -f lampstand-upgrade-runner >/dev/null 2>&1 || true
  [[ ! -d "$D" ]] || dc down -v >/dev/null 2>&1 || true
  docker network rm wizup_internal wizup_database >/dev/null 2>&1 || true
  # data/ holds files the database containers made as root.
  [[ ! -d "$UP_DIR" ]] || docker run --rm -v "$UP_DIR:/w" alpine sh -c 'rm -rf /w/node /w/dev /w/meta /w/answers' >/dev/null 2>&1 || true
  if [[ -n "${UP_META:-}" && -d "$META" ]]; then
    docker run --rm -v "$META:/w" alpine find /w -mindepth 1 -delete >/dev/null 2>&1 || true
    rmdir "$META" 2>/dev/null || true
  fi
  rmdir "$UP_DIR" 2>/dev/null || true
  echo "e2e: removed"
}

case "${1:-}" in
  install|run|down) "$1" ;;
  *) sed -n '3,12p' "$0"; exit 2 ;;
esac
