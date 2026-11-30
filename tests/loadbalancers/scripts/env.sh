# Sourced (not run). Names one copy of the trial harness: its compose project, subnet, host ports and run folder.
# Defaults are the trial's own values, so with nothing set this is the copy the trial was written against.
#
#   LBTRIAL_PROJECT         compose project name (default lbtrial). Containers, network and volumes take this name.
#   LBTRIAL_SUBNET_PREFIX   first three octets of the copy's /24 (default 10.211.77). Nodes are .11 and .12, the VIP .100.
#   LBTRIAL_PORT_OFFSET     added to every host port on 127.0.0.1 (default 0). Use 100, 200 ... for a second copy.
#   LBTRIAL_RUN_DIR         certificates, keys and logs of this copy (default run/ for lbtrial, run-<project> otherwise).
#   LBTRIAL_FIXTURE_DIR     where capture.sh writes fixtures (default apps/api/test/fixtures/load-balancers for lbtrial;
#                           a second copy writes to its own run folder so the committed fixtures are not overwritten).
_ENV_TRIAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
: "${LBTRIAL_PROJECT:=lbtrial}"
: "${LBTRIAL_SUBNET_PREFIX:=10.211.77}"
: "${LBTRIAL_PORT_OFFSET:=0}"
case "$LBTRIAL_PROJECT" in
  *[!a-z0-9_-]*|'') echo "LBTRIAL_PROJECT must be lower-case letters, digits, '-' or '_'" >&2; return 1 2>/dev/null || exit 1 ;;
esac
case "$LBTRIAL_SUBNET_PREFIX" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "LBTRIAL_SUBNET_PREFIX must be three octets, such as 10.211.77" >&2; return 1 2>/dev/null || exit 1 ;;
esac
case "$LBTRIAL_PORT_OFFSET" in
  *[!0-9]*|'') echo "LBTRIAL_PORT_OFFSET must be a whole number" >&2; return 1 2>/dev/null || exit 1 ;;
esac
if [ "$LBTRIAL_PROJECT" = lbtrial ]; then _DEFAULT_RUN="$_ENV_TRIAL_DIR/run"; else _DEFAULT_RUN="$_ENV_TRIAL_DIR/run-$LBTRIAL_PROJECT"; fi
: "${LBTRIAL_RUN_DIR:=$_DEFAULT_RUN}"
if [ "$LBTRIAL_PROJECT" = lbtrial ]; then _DEFAULT_FIX="$(cd "$_ENV_TRIAL_DIR/../.." && pwd)/apps/api/test/fixtures/load-balancers"; else _DEFAULT_FIX="$LBTRIAL_RUN_DIR/fixtures"; fi
: "${LBTRIAL_FIXTURE_DIR:=$_DEFAULT_FIX}"
export LBTRIAL_PROJECT LBTRIAL_SUBNET_PREFIX LBTRIAL_PORT_OFFSET LBTRIAL_RUN_DIR LBTRIAL_FIXTURE_DIR
# Host ports (127.0.0.1 only): the trial's value plus the offset.
export LBTRIAL_PORT_PEBBLE_API=$((14000 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_PEBBLE_MGMT=$((15000 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_CLOUDFLARE=$((18787 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB1_API=$((15551 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB1_HTTP=$((18081 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB1_HTTPS=$((18441 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB2_API=$((15552 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB2_HTTP=$((18082 + LBTRIAL_PORT_OFFSET))
export LBTRIAL_PORT_LB2_HTTPS=$((18442 + LBTRIAL_PORT_OFFSET))
