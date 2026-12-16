#!/usr/bin/env bash
#
# Starts the upgrade runner (runner.sh) as its own container, outside the compose project, so that nothing the upgrade
# recreates can stop it. Needs the Docker socket and the checkout; run it from the checkout's folder.
#
#   launch.sh <updater image> <id> <commit|rollback> [upgrade.sh options]
#
# The supervisor will call it; until then it is how the runner is tried by hand.
set -euo pipefail
NAME=lampstand-upgrade-runner
SOCK=/var/run/docker.sock
IMAGE="${1:?launch.sh: needs the updater image}"; shift
DIR="$PWD"
[[ -f "$DIR/scripts/upgrade.sh" && -d "$DIR/.git" ]] || { echo "launch.sh: $DIR is not a checkout of this project" >&2; exit 2; }
[[ "$DIR" != *:* ]] || { echo "launch.sh: the folder's path must not contain ':'" >&2; exit 2; }
if docker container inspect "$NAME" >/dev/null 2>&1; then
  echo "launch.sh: an upgrade runner already exists ($NAME)" >&2; exit 3
fi
# As the checkout's owner, so git and data/ keep their owner; the socket's group lets it use Docker.
# Host networking: cluster.sh asks this node's own health check on 127.0.0.1.
exec docker run -d --rm --init --name "$NAME" --network host \
  --user "$(stat -c '%u:%g' "$DIR")" --group-add "$(stat -c '%g' "$SOCK")" \
  -e HOME=/tmp -v "$SOCK:$SOCK" -v "$DIR:$DIR" -w "$DIR" \
  "$IMAGE" /updater/runner.sh "$@"
