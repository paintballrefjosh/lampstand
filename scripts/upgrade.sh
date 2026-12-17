#!/usr/bin/env bash
#
# Upgrade this node to a newer version of the dashboard with as little downtime and as little risk as
# possible. Run it on the machine (each node of a cluster, one at a time), from anywhere inside the checkout.
#
#   scripts/upgrade.sh                  upgrade to the newest commit of this branch's upstream
#   scripts/upgrade.sh --check          show what would change, touch nothing
#   scripts/upgrade.sh --status         does what runs match what is checked out? (down | current | stale <build>)
#   scripts/upgrade.sh --to <ref>       upgrade (or move) to a commit, tag or branch
#   scripts/upgrade.sh --rollback       go back to the version this node ran before the last upgrade
#
#   --prod | --dev       which stack to upgrade (default: the one that is running; a cluster is always prod)
#   --backup | --no-backup
#                        take a database backup first (bundled database; default: yes on a single node, no in
#                        a cluster, where one backup before the FIRST node is enough: run --backup there)
#   --drain-wait <sec>   cluster: how long to wait after draining before the app is restarted (default 15)
#   --no-prune           keep the old images and build cache (default: after a SUCCESSFUL upgrade, remove the dangling
#                        images the build leaves and trim Docker's build cache to UPGRADE_CACHE_KEEP, default 10GB)
#   --build              build the images on this node even when IMAGE_REGISTRY is set
#   --pull               with IMAGE_REGISTRY: fail instead of building when the images cannot be pulled
#   --yes                do not ask for confirmation
#
# Images: with IMAGE_REGISTRY set (.env or the environment, the same prefix scripts/release.sh --push uses) the node
# PULLS the images for the target's build id instead of building them, so only the layers it does not have
# are transferred and no node needs build tooling or time; an image that is not there (not published yet, no
# access) falls back to building here, with a warning. Without IMAGE_REGISTRY it always builds, as before.
#
# What it does, in this order, and why:
#   1. Looks first: fetches, lists the commits, the new migrations and the new .env.example settings, and stops
#      if there is nothing to do or the working tree has local changes (nothing is changed yet).
#   2. Builds the new images WHILE THE OLD VERSION KEEPS SERVING. This is the slow part (minutes) and it costs no
#      downtime. A failed build puts the code back and leaves the running site untouched.
#   3. Migrates with the new image before anything is swapped. Migrations must work with the previous release
#      (expand/contract, see CLAUDE.md), so the old containers keep working while it runs, and the new ones find
#      the schema they need the moment they start.
#   4. Swaps only the api, web, monitor and vision containers (and the proxy or other services only if their
#      configuration changed): the databases and the object store are not restarted. In a cluster the node is
#      drained first and put back only once it is healthy and running the new build.
#   5. Checks that the new containers are healthy and run the new build id. If not, it goes back to the previous
#      version by itself (the migrations are not undone, which is safe because they are additive).
#
# State and logs are in data/upgrade/ (git-ignored). --rollback uses the commit recorded there.
#
# Exit status: 0 done (or nothing to do); 1 refused or failed before anything was swapped (the site is as it was);
# 2 bad arguments; 3 the new version did not work and the previous one is running again; 4 needs a person.
# With UPGRADE_STATUS_FILE set, "phase=<name>" lines and a last "outcome=<done|unchanged|rolled_back|broken>" line are
# appended to that file (docs/upgrade-gui.md).
set -euo pipefail
# UPGRADE_ROOT lets upgrade-cluster.sh run THIS file (the target version's copy) from outside the checkout, so a node
# never upgrades itself with the script it already had on disk.
cd "${UPGRADE_ROOT:-$(dirname "$0")/..}"

CHECK=0 STATUS=0 ROLLBACK=0 YES=0 PRUNE=1 TO="" STACK="" BACKUP="" DRAIN_WAIT=15 FORCE_BUILD=0 PULL_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) CHECK=1; shift ;;
    --status) STATUS=1; CHECK=1; shift ;;
    --rollback) ROLLBACK=1; shift ;;
    --to) TO="${2:?--to needs a commit, tag or branch}"; shift 2 ;;
    --prod) STACK=prod; shift ;;
    --dev) STACK=dev; shift ;;
    --backup) BACKUP=yes; shift ;;
    --no-backup) BACKUP=no; shift ;;
    --drain-wait) DRAIN_WAIT="${2:?--drain-wait needs a number of seconds}"; shift 2 ;;
    --prune) PRUNE=1; shift ;;
    --no-prune) PRUNE=0; shift ;;
    --build) FORCE_BUILD=1; shift ;;
    --pull) PULL_ONLY=1; shift ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) sed -n '2,46p' "$0"; exit 0 ;;
    *) echo "upgrade.sh: unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ "$DRAIN_WAIT" =~ ^[0-9]+$ ]] || { echo "upgrade.sh: --drain-wait must be a number of seconds" >&2; exit 2; }
[[ -z "$TO" || $ROLLBACK -eq 0 ]] || { echo "upgrade.sh: use either --to or --rollback" >&2; exit 2; }
(( FORCE_BUILD + PULL_ONLY < 2 )) || { echo "upgrade.sh: use either --build or --pull" >&2; exit 2; }

# Color only on a terminal (the log file never gets escape codes: see the tee below). NO_COLOR turns it off,
# UPGRADE_COLOR=always forces it (the tests use that).
if [[ ( -t 1 && -z "${NO_COLOR:-}" ) || "${UPGRADE_COLOR:-}" == always ]]; then
  B=$'\033[1m'; D=$'\033[2m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; C=$'\033[36m'; Z=$'\033[0m'
else B=""; D=""; G=""; Y=""; R=""; C=""; Z=""; fi
say()  { printf '%s\n' "$*"; }
note() { printf '%s%s%s\n' "$D" "$*" "$Z"; }               # secondary information
kv()   { printf '%s%s%s %s\n' "$B" "$1" "$Z" "$2"; }       # "label: value" with the label picked out
head1() { printf '\n%s%s==>%s %s%s%s\n' "$B" "$C" "$Z" "$B" "$*" "$Z"; }
ok()   { printf '%s  ok%s  %s\n' "$G" "$Z" "$*"; }
warn() { printf '%s  !!%s  %s%s%s\n' "$Y" "$Z" "$Y" "$*" "$Z" >&2; }
die()  { printf '%s%supgrade.sh:%s %s%s%s\n' "$B" "$R" "$Z" "$R" "$1" "$Z" >&2; exit "${2:-1}"; }

# For a program following the run (the updater): where it is, and how it ended.
STATUS_FILE="${UPGRADE_STATUS_FILE:-}"
record() { [[ -z "$STATUS_FILE" ]] || printf '%s\n' "$*" >>"$STATUS_FILE" 2>/dev/null || true; }
SWAPPING=0 OUTCOME=""
on_exit() {
  local rc=$?
  trap - EXIT
  if [[ -z "$OUTCOME" ]]; then
    if (( SWAPPING )); then OUTCOME=broken; (( rc != 0 )) && rc=4    # stopped with containers possibly half swapped
    elif (( rc == 0 )); then OUTCOME="done"
    else OUTCOME=unchanged; fi
  fi
  record "outcome=$OUTCOME"
  exit "$rc"
}
trap on_exit EXIT

command -v git >/dev/null 2>&1 || die "git is needed."
command -v docker >/dev/null 2>&1 || die "docker is needed."
git rev-parse --git-dir >/dev/null 2>&1 || die "this is not a git checkout, so there is nothing to upgrade from. Use install.sh for a fresh install."

STATE_DIR=data/upgrade
mkdir -p "$STATE_DIR"
STATE="$STATE_DIR/state"
state_get() { [[ -f "$STATE" ]] && sed -n "s/^$1=//p" "$STATE" | tail -n 1 || true; }

# ---- one upgrade at a time, and a log of this one --------------------------------------------------
if (( CHECK == 0 )); then
  exec 9>"$STATE_DIR/lock"
  command -v flock >/dev/null 2>&1 && { flock -n 9 || die "another upgrade is running on this node."; }
  LOG="$STATE_DIR/upgrade-$(date +%Y%m%d-%H%M%S).log"
  exec > >(tee >(sed -u $'s/\033\\[[0-9;]*m//g' >>"$LOG")) 2>&1
  kv "log:" "$LOG"
fi

# ---- which stack ------------------------------------------------------------------------------------
conf_env() { [[ -f .env ]] && sed -n "s/^$1=//p" .env | tail -n 1 | sed -E 's/[[:space:]]+#.*$//; s/^"(.*)"$/\1/' || true; }
DEPLOY_MODE="${DEPLOY_MODE:-$(conf_env DEPLOY_MODE)}"; DEPLOY_MODE="${DEPLOY_MODE:-single}"
NODE_ROLE="${NODE_ROLE:-$(conf_env NODE_ROLE)}"; NODE_ROLE="${NODE_ROLE:-full}"
if [[ "$DEPLOY_MODE" == cluster ]]; then
  [[ -z "$STACK" || "$STACK" == prod ]] || die "a cluster node is always the prod stack."
  STACK=prod
fi
if [[ -z "$STACK" ]]; then
  p="$(bash scripts/compose.sh --prod ps -q api 2>/dev/null | head -n 1 || true)"
  d="$(bash scripts/compose.sh ps -q api 2>/dev/null | head -n 1 || true)"
  if   [[ -n "$p" && -z "$d" ]]; then STACK=prod
  elif [[ -z "$p" && -n "$d" ]]; then STACK=dev
  else die "cannot tell which stack to upgrade (${p:+prod and }${d:+dev }running: ${p:-}${d:-nothing}). Say --prod or --dev."; fi
fi
if [[ "$STACK" == prod ]]; then DC=(bash scripts/compose.sh --prod); else DC=(bash scripts/compose.sh); fi
[[ "$NODE_ROLE" == full ]] || die "this node only runs the database and object store (NODE_ROLE=data): there is no app here to upgrade. Pull the new code and follow INSTALL.md."
DB_MODE="$("${DC[@]}" --db-mode 2>/dev/null || echo bundled)"
kv "stack:" "${C}$STACK${Z} ($DEPLOY_MODE), database: $DB_MODE"

# Where the images come from: a registry (pulled, tagged build id) or this node's own build.
REGISTRY="${IMAGE_REGISTRY:-$(conf_env IMAGE_REGISTRY)}"
REGISTRY="${REGISTRY%/}"
if [[ -n "$REGISTRY" ]]; then
  [[ "$REGISTRY" =~ ^[A-Za-z0-9._:/-]+$ ]] || die "IMAGE_REGISTRY='$REGISTRY' is not a registry prefix (for example ghcr.io/owner/lampstand)."
  for v in API_IMAGE WEB_IMAGE MONITOR_IMAGE VISION_IMAGE UPDATER_IMAGE; do
    [[ -z "${!v:-$(conf_env "$v")}" ]] || die "$v is set, and so is IMAGE_REGISTRY: they are two ways of choosing the images. Remove $v (IMAGE_REGISTRY follows the build id by itself)."
  done
fi
(( ! PULL_ONLY )) || [[ -n "$REGISTRY" ]] || die "--pull needs IMAGE_REGISTRY (in .env or the environment)."
USE_REGISTRY=0; [[ -n "$REGISTRY" && $FORCE_BUILD -eq 0 ]] && USE_REGISTRY=1

dc() { "${DC[@]}" "$@"; }
running() { [[ -n "$(dc ps -q api 2>/dev/null | head -n 1)" ]]; }
runs_build() { # service, build id
  [[ "$(dc exec -T "$1" printenv BUILD_ID 2>/dev/null | tr -d '\r\n')" == "$2" ]]
}
running_build() { dc exec -T api printenv BUILD_ID 2>/dev/null | tr -d '\r\n' || true; }

# --status (used by upgrade-cluster.sh): does what RUNS match what is checked out? One last line: down | current | stale <running build>.
# A checkout can be on the target commit while its containers still run an older build (the code was pulled but never built).
if (( STATUS )); then
  running || { echo down; exit 0; }
  want="$(bash scripts/build-id.sh)"
  if runs_build api "$want" && runs_build web "$want"; then echo current; else echo "stale $(running_build)"; fi
  exit 0
fi

# ---- pick the target ------------------------------------------------------------------------------
BRANCH="$(git symbolic-ref --short -q HEAD || true)"
OLD="$(git rev-parse HEAD)"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  git status --short --untracked-files=no | head -n 10 >&2
  die "the working tree has uncommitted changes (above). Commit or stash them: an upgrade must run exactly the version it names, and every node of a cluster must run the same one."
fi
[[ -z "$(git ls-files -o --exclude-standard | head -n 1)" ]] || warn "untracked files are present; they change the build id, so this node's build will differ from a clean checkout of the same commit."

if (( ROLLBACK )); then
  TARGET="$(state_get PREV_COMMIT)"
  [[ -n "$TARGET" ]] || die "nothing recorded to roll back to ($STATE). Use --to <commit> to move to a specific version."
  git rev-parse --verify -q "$TARGET^{commit}" >/dev/null || die "the recorded commit $TARGET is not in this checkout any more. Use --to <commit>."
elif [[ -n "$TO" ]]; then
  git fetch --quiet --tags origin 2>/dev/null || warn "could not reach the remote; using what is already here."
  TARGET="$(git rev-parse --verify -q "$TO^{commit}" || git rev-parse --verify -q "origin/$TO^{commit}" || true)"
  [[ -n "$TARGET" ]] || die "'$TO' is not a commit, tag or branch this checkout knows."
else
  if [[ -z "$BRANCH" ]]; then
    prev="$(state_get BRANCH)"
    die "HEAD is detached (a rollback leaves it so). Return to your branch first: git checkout ${prev:-<branch>} -- or name a version with --to."
  fi
  git rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1 || die "branch '$BRANCH' has no upstream. Use --to <ref>."
  git fetch --quiet --tags origin || die "cannot reach the remote to look for a newer version."
  TARGET="$(git rev-parse '@{u}')"
  git merge-base --is-ancestor "$OLD" "$TARGET" || die "this checkout has commits the upstream does not (or the history was rewritten), so it cannot fast-forward. Resolve that by hand, or name a version with --to."
fi

# The checkout can be ahead of what runs: an upgrade was interrupted, or the code was pulled and never built. What runs
# is then the version this upgrade starts from, and the one to go back to if the new one does not come up.
HEAD_WAS="$OLD"
if (( ! ROLLBACK )) && [[ "$TARGET" == "$OLD" ]] && running; then
  b="$(running_build)"
  if [[ "$b" =~ ^[0-9a-f]{12}$ && "$OLD" != "$b"* ]]; then
    ran="$(git rev-parse --verify -q "$b^{commit}" || true)"
    if [[ -n "$ran" ]] && git merge-base --is-ancestor "$ran" "$OLD"; then
      warn "the checkout is already on ${OLD:0:12}, but ${ran:0:12} is what runs: finishing from there."
      OLD="$ran"
    fi
  fi
fi

short() { git rev-parse --short=12 "$1"; }
# "v1.4 (73039a3abcde)": a commit's release number (packages/shared/src/version.ts; where it was before v1.1 too) and
# its id, or the id alone when the version cannot be read here.
named() { # commit
  local f v="" id
  for f in packages/shared/src/version.ts apps/web/src/lib/version.ts; do
    v="$(git show "$1:$f" 2>/dev/null | sed -nE 's/^export const APP_VERSION = "(v[0-9]+\.[0-9]+)";.*/\1/p' | head -n 1 || true)"
    [[ -z "$v" ]] || break
  done
  id="${1:0:12}"
  if [[ -n "$v" ]]; then printf '%s (%s)' "$v" "$id"; else printf '%s' "$id"; fi
}
kv "current:  " "$(named "$OLD")"
if (( ROLLBACK )) || [[ -n "$TO" ]]; then kv "target:   " "${C}$(named "$TARGET")${Z}"; else kv "available:" "${C}$(named "$TARGET")${Z}"; fi
if [[ "$TARGET" == "$OLD" ]]; then
  if running; then
    # The code being here does not mean it is what runs: `git pull` moves the checkout and builds nothing.
    WANT="$(bash scripts/build-id.sh)"
    if runs_build api "$WANT" && runs_build web "$WANT"; then
      # Interrupted after the swap and before the undrain.
      if [[ -e "$STATE_DIR/drained" ]] && (( ! CHECK )); then
        warn "an earlier upgrade left this node drained: putting it back."
        bash scripts/cluster.sh undrain && rm -f "$STATE_DIR/drained"
      fi
      ok "already on $(named "$OLD") and running it; nothing to upgrade."; exit 0
    fi
    warn "the checkout is already on $(named "$OLD"), but the containers run build '$(running_build)', not '$WANT': building and swapping to bring them up to date."
  else
    warn "already on $(named "$OLD") but the stack is not running."
  fi
fi

BACK=0; git merge-base --is-ancestor "$TARGET" "$OLD" 2>/dev/null && BACK=1

# ---- the plan ---------------------------------------------------------------------------------------
head1 "$(named "$OLD") -> $(named "$TARGET")$( ((BACK)) && echo "  ${Y}(moving BACK to an older version)${Z}")"
if (( BACK )); then
  git log --oneline --no-decorate -n 15 "$TARGET..$OLD" | sed -E "s/^([0-9a-f]+) /  ${R}- removes${Z} ${C}\\1${Z} /"
else
  git log --oneline --no-decorate -n 15 "$OLD..$TARGET" | sed -E "s/^([0-9a-f]+) /  ${G}+${Z} ${C}\\1${Z} /"
  n=$(git rev-list --count "$OLD..$TARGET"); (( n > 15 )) && note "  ... and $((n - 15)) more"
fi
NEWMIG="$(git diff --name-only --diff-filter=A "$OLD" "$TARGET" -- apps/api/migrations | grep -c '\.sql$' || true)"
if (( BACK )); then
  kv "  migrations:" "none are undone; the older code runs against the newer schema (they are additive)."
else
  if (( ${NEWMIG:-0} > 0 )); then kv "  migrations:" "${Y}${NEWMIG} new${Z}"; else kv "  migrations:" "0 new"; fi
fi
NEWENV="$(git diff "$OLD" "$TARGET" -- .env.example | grep -E '^\+#? ?[A-Z][A-Z0-9_]*=' | sed -E 's/^\+#? ?//; s/=.*//' | sort -u | tr '\n' ' ' || true)"
[[ -z "${NEWENV// /}" ]] || warn "new settings in .env.example: ${NEWENV}(optional unless INSTALL.md says otherwise)"
INFRA_CHANGED=0
git diff --quiet "$OLD" "$TARGET" -- infra/caddy infra/docker-compose.yml infra/docker-compose.prod.yml infra/docker-compose.cluster.yml infra/garage 2>/dev/null || INFRA_CHANGED=1
(( INFRA_CHANGED )) && warn "infrastructure files changed: the proxy, and any service whose definition changed, are recreated too."
git diff --quiet "$OLD" "$TARGET" -- INSTALL.md || warn "INSTALL.md changed: read what is new before relying on old habits."

if [[ -z "$BACKUP" ]]; then if [[ "$DEPLOY_MODE" == cluster ]]; then BACKUP=no; else BACKUP=yes; fi; fi
if [[ "$BACKUP" == yes && "$DB_MODE" != bundled ]]; then
  warn "the database is external: this script cannot back it up. Use your database's tooling (or Admin > Backups for the app's data)."
  BACKUP=no
fi
kv "  database backup first:" "$BACKUP$([[ "$DEPLOY_MODE" == cluster && "$BACKUP" == no ]] && echo ' (cluster: take one before the first node with --backup)')"
if (( USE_REGISTRY )); then kv "  images:" "pulled from ${C}$REGISTRY${Z}$( ((PULL_ONLY)) || echo ' (built here if they are not there)')"; else kv "  images:" "built on this node"; fi
kv "  swap:" "$([[ "$DEPLOY_MODE" == cluster ]] && echo "drain, wait ${DRAIN_WAIT}s, restart api/web/monitor, wait healthy, undrain" || echo 'restart api/web/monitor (a short interruption)')"
(( CHECK )) && { say; ok "--check: nothing was changed."; exit 0; }

running || die "the stack is not running. Start it first (scripts/compose.sh$([[ $STACK == prod ]] && echo ' --prod') up -d), then upgrade."

# Space for the new images: warn, never block (the check is a guess).
root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
if [[ -n "$root" && -d "$root" ]]; then
  free_mb=$(df -Pm "$root" 2>/dev/null | awk 'NR==2 {print $4}' || true)
  [[ -z "$free_mb" || "$free_mb" -ge 4096 ]] || warn "only ${free_mb} MB free under $root; the new images need a few GB (--prune afterwards frees the old ones)."
fi

if (( YES == 0 )); then
  [[ -t 0 ]] || die "no terminal to ask on. Add --yes to go ahead."
  read -r -p "Go ahead? [y/N] " a
  [[ "$a" =~ ^[Yy] ]] || { say "Nothing was changed."; exit 0; }
fi

START=$SECONDS
HEALTH_WAIT="${UPGRADE_HEALTH_WAIT:-150}"   # seconds the new version gets to become healthy (tests shorten it)
phase() { printf '%s  %s%s (%ds)%s\n' "$G" "$Z$B" "$1" "$((SECONDS - START))" "$Z"; }

# ---- helpers for the steps ----------------------------------------------------------------------------
# Inside the containers, so the answer does not depend on the proxy, the drain flag or the load balancer.
api_ready() { dc exec -T api node -e "fetch('http://127.0.0.1:3001/api/v1/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1; }
web_ready() { dc exec -T web node -e "fetch('http://127.0.0.1:3000/',{redirect:'manual'}).then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))" >/dev/null 2>&1; }
wait_healthy() { # build id, seconds
  local want=$1 secs=$2 i=0
  until api_ready && web_ready && runs_build api "$want" && runs_build web "$want"; do
    i=$((i + 2)); (( i > secs )) && return 1
    sleep 2
  done
}
# Docker's image store can lose a layer when images build in parallel (see install.sh build_images): one at a time.
STORE_ERR='failed to prepare extraction snapshot|parent snapshot .*does not exist|snapshot [^ ]+ does not exist|content digest .*not found|failed to get digest .*not found'
# The services of the checked-out version that are active here, one per line.
services() { dc config --services 2>/dev/null || true; }
# Those built from this repository: the four app images, and the updater where upgrades from the web are on.
image_services() { echo api web monitor vision; services | grep -qx updater && echo updater || true; }
build_images() {
  local out; out="$(mktemp)"
  local -a list; read -ra list <<<"$(image_services | tr '\n' ' ')"
  if dc build "${list[@]}" 2>&1 | tee "$out"; then rm -f "$out"; return 0; fi
  if grep -qE "$STORE_ERR" "$out"; then
    warn "Docker's image store reports a missing layer; building one image at a time."
    local s; for s in "${list[@]}"; do dc build "$s" || { rm -f "$out"; return 1; }; done
    rm -f "$out"; return 0
  fi
  rm -f "$out"; return 1
}
# The name compose gives a service's image (lampstand-prod-api ...): a pulled image is tagged with it, so `up --no-build`, a later
# `compose up` and --rollback all find it exactly where a local build would have left it.
COMPOSE_CONFIG=""
image_of() { # service (reads COMPOSE_CONFIG, filled by pull_images)
  awk -v s="$1" '/^[^ ]/ {top=$1} top=="services:" && /^  [A-Za-z0-9_-]+:[ ]*$/ {cur=$1; sub(/:$/,"",cur)} top=="services:" && cur==s && /^    image:/ {print $2; exit}' <<<"$COMPOSE_CONFIG"
}
# Pull the images for a build id and make them the ones compose runs. All or nothing: nothing is tagged until
# every image is here AND says it is that build (a tag is only a name; BUILD_ID is baked into the image).
pull_images() { # build id
  local id=$1 s ref got name
  local -a list; read -ra list <<<"$(image_services | tr '\n' ' ')"
  if [[ "$id" == dev || "$id" == *-* ]]; then
    warn "build id '$id' is not a committed version (uncommitted or untracked files), so no registry has it."; return 1
  fi
  for s in "${list[@]}"; do
    ref="$REGISTRY-$s:$id"
    if docker image inspect "$ref" >/dev/null 2>&1; then note "  $ref is already here"
    else
      note "  pulling $ref"
      docker pull "$ref" || { warn "could not pull $ref (not published yet, or this node is not logged in to the registry)."; return 1; }
    fi
    got="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$ref" 2>/dev/null | sed -n 's/^BUILD_ID=//p' | tail -n 1)"
    [[ "$got" == "$id" ]] || { warn "$ref says it is build '${got:-unknown}', not '$id'; not using it."; return 1; }
  done
  COMPOSE_CONFIG="$(dc config 2>/dev/null || true)"   # once, here: image_of runs in a subshell and could not keep it
  for s in "${list[@]}"; do
    name="$(image_of "$s")"
    [[ -n "$name" ]] || { warn "cannot tell which image name compose uses for $s."; return 1; }
    docker tag "$REGISTRY-$s:$id" "$name" || return 1
  done
}
get_images() { # build id
  if (( USE_REGISTRY )); then
    pull_images "$1" && return 0
    (( PULL_ONLY )) && return 1
    warn "falling back to building the images on this node (slower)."
  fi
  build_images
}
PREV_BEFORE="$(state_get PREV_COMMIT)"   # what --rollback meant before this run, for when it undoes itself
write_state() {
  local prev=$OLD
  [[ "$OLD" != "$TARGET" ]] || prev="$(state_get PREV_COMMIT)"; prev="${prev:-$OLD}"   # a rebuild of the same commit is not a version to roll back to
  { echo "PREV_COMMIT=$prev"; echo "BRANCH=${BRANCH:-$(state_get BRANCH)}"; echo "TARGET=$TARGET"; echo "STACK=$STACK"; echo "WHEN=$(date -u +%FT%TZ)"; } >"$STATE.new"
  mv "$STATE.new" "$STATE"
}
goto_commit() { # sync the working tree to a commit
  # A rollback leaves HEAD detached; moving forward again goes back onto the branch, so a plain run keeps working.
  local b; b="$(state_get BRANCH)"
  if [[ -z "$BRANCH" && -n "$b" ]] && git merge-base --is-ancestor "$b" "$1" 2>/dev/null; then
    git checkout --quiet "$b" && BRANCH=$b
  fi
  if [[ -n "$BRANCH" ]] && git merge-base --is-ancestor "$(git rev-parse HEAD)" "$1" 2>/dev/null; then
    git merge --ff-only --quiet "$1"
  else
    git checkout --quiet --detach "$1"
  fi
}
# A failed build or migration leaves the checkout exactly as it was found, branch included.
ORIG_BRANCH="$BRANCH" ORIG_TIP="$([[ -z "$BRANCH" ]] || git rev-parse "$BRANCH")"
restore_code() {
  if [[ -n "$ORIG_BRANCH" ]]; then git checkout --quiet "$ORIG_BRANCH" && git reset --quiet --keep "$ORIG_TIP"
  else git checkout --quiet --detach "$HEAD_WAS"; fi
}
# Which services' definitions this upgrade changes: both sides are read with the SAME compose binary, so the answer
# does not depend on which version created the containers (another version hashes an unchanged service differently,
# and a plain `up -d` would then recreate the database).
service_hashes() { dc config --hash '*' 2>/dev/null | sort; }
CHANGED=""
swap() { # recreate the app and whatever else this upgrade changed; an unchanged database or object store is left alone
  local -a list=(api web monitor vision)
  local s have; have="$(services)"
  for s in updater $CHANGED; do
    [[ " ${list[*]} " == *" $s "* ]] || { grep -qx "$s" <<<"$have" && list+=("$s"); } || true
  done
  dc up -d --no-build --no-deps "${list[@]}" || return 1
  if (( INFRA_CHANGED )); then
    dc up -d --no-build --no-deps proxy && dc restart proxy >/dev/null 2>&1 || true
  fi
}
drained=0
undrain() { (( drained )) && bash scripts/cluster.sh undrain && drained=0 && rm -f "$STATE_DIR/drained"; return 0; }

# ---- 0. a backup first --------------------------------------------------------------------------------
if [[ "$BACKUP" == yes ]]; then
  head1 "Backing up the database"
  record phase=backup
  if [[ "$STACK" == prod ]]; then bash scripts/db-s3.sh --prod backup; else bash scripts/db-s3.sh backup; fi \
    || die "the backup failed, so nothing was changed. Fix that, or run again with --no-backup if you accept the risk."
  phase "backup done"
fi

# ---- 1. the new code, and the new images while the old version keeps serving ---------------------------
head1 "Fetching the new version and $( ((USE_REGISTRY)) && echo 'its images' || echo 'building it') (the site keeps running the old one)"
record phase=images
write_state
if (( INFRA_CHANGED )); then
  # Read with the old version's files, which are not the ones checked out when an earlier upgrade stopped half way.
  [[ "$OLD" == "$HEAD_WAS" ]] || git checkout --quiet --detach "$OLD"
  HASHES_BEFORE="$(service_hashes)"
  [[ "$OLD" == "$HEAD_WAS" ]] || git checkout --quiet "${BRANCH:-$HEAD_WAS}"
fi
goto_commit "$TARGET"
if (( INFRA_CHANGED )); then
  CHANGED="$(comm -13 <(printf '%s\n' "$HASHES_BEFORE") <(service_hashes) | awk '{print $1}' | tr '\n' ' ')"
fi
NEWID="$(bash scripts/build-id.sh)"
kv "build id:" "$NEWID"
if ! get_images "$NEWID"; then
  warn "getting the images failed. Putting the code back; the running site was not touched."
  restore_code
  exit 1
fi
phase "images ready"

# ---- 2. migrate with the new image, before the swap ----------------------------------------------------
if (( BACK == 0 )); then
  head1 "Applying migrations (the old version keeps running: they are additive)"
  record phase=migrate
  if ! dc run -T --rm --no-deps api node dist/scripts/migrate.js; then
    warn "the migration failed. Putting the code back; the running site was not touched."
    warn "(A migration that stopped halfway can be run again; on YugabyteDB it resumes. Read the error above first.)"
    restore_code
    exit 1
  fi
  phase "migrations done"
fi

# ---- 3. swap ------------------------------------------------------------------------------------------------
head1 "Swapping the containers"
record phase=swap
if [[ "$DEPLOY_MODE" == cluster ]]; then
  : >"$STATE_DIR/drained"
  bash scripts/cluster.sh drain
  drained=1
  (( DRAIN_WAIT > 0 )) && { note "waiting ${DRAIN_WAIT}s for open requests to finish"; sleep "$DRAIN_WAIT"; }
fi
SWAP_AT=$SECONDS
SWAPPING=1
swap || true   # judged by the health check below, which also catches a half-started swap

# ---- 4. verify, and go back by itself if it is not right ------------------------------------------------------------------
head1 "Checking the new version"
record phase=verify
if wait_healthy "$NEWID" "$HEALTH_WAIT"; then
  ok "api and web are healthy and run build $NEWID (interruption: about $((SECONDS - SWAP_AT))s)"
else
  warn "the new version did not become healthy within ${HEALTH_WAIT}s. Going back to $(short "$OLD")."
  dc logs --tail 30 api web 2>&1 | sed "s/^/    ${D}/; s/\$/${Z}/" || true
  goto_commit "$OLD"
  OLDID="$(bash scripts/build-id.sh)"
  if get_images "$OLDID" && swap && wait_healthy "$OLDID" "$HEALTH_WAIT"; then
    undrain
    # The failed target must not be what --rollback goes back to.
    { echo "PREV_COMMIT=${PREV_BEFORE:-$OLD}"; echo "BRANCH=${BRANCH:-$(state_get BRANCH)}"; echo "TARGET=$OLD"; echo "STACK=$STACK"; echo "WHEN=$(date -u +%FT%TZ)"; } >"$STATE"
    OUTCOME=rolled_back
    warn "the upgrade to $(named "$TARGET") failed and the previous version, $(named "$OLD"), is running again. Look at the log above (and $LOG)."
    exit 3
  fi
  OUTCOME=broken
  die "the upgrade failed AND going back did not come up cleanly. This node$([[ $drained -eq 1 ]] && echo ' is still drained') needs a look: scripts/compose.sh$([[ $STACK == prod ]] && echo ' --prod') ps / logs. The previous commit is $OLD." 4
fi
SWAPPING=0
if [[ "$DEPLOY_MODE" == cluster ]]; then
  undrain
  sleep 2
  bash scripts/cluster.sh status | head -n 3 || true
fi

# ---- 5. tidy up ----------------------------------------------------------------------------------------------------
# Every upgrade builds four images from source and leaves the previous ones dangling plus BuildKit layers nothing
# reuses (25-32 GB per node within weeks). Only after the new version is verified, so a failed upgrade keeps what it
# could need to go back; volumes, running images and tagged images are never touched, and a failure here is not one
# of the upgrade.
if (( PRUNE )); then
  record phase=tidy
  head1 "Tidying Docker's disk use"
  docker image prune -f 2>&1 | tail -n 1 || true
  docker builder prune -f --keep-storage "${UPGRADE_CACHE_KEEP:-10GB}" 2>&1 | tail -n 1 || true
fi
printf '\n%s%s==> Done in %ds:%s %snow on %s%s%s (build %s)%s\n' "$B" "$G" "$((SECONDS - START))" "$Z" "$B" "$G" "$(named "$TARGET")" "$Z$B" "$NEWID" "$Z"
note "  roll back with: scripts/upgrade.sh --rollback"
[[ "$DEPLOY_MODE" == cluster ]] && note "  next node: run this script there. Admin > Cluster shows the nodes' builds."
exit 0
