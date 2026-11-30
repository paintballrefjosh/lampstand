#!/usr/bin/env bash
# Builds run/ca-bundle.pem: Pebble's test root plus the two node API certificates (pinned on first
# use by scripts/pin-certs.sh). Used by the client container through NODE_EXTRA_CA_CERTS.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
mkdir -p "$RUN_DIR/certs"
docker run --rm --entrypoint cat ${LBTRIAL_PROJECT}-client /usr/local/share/pebble-minica.pem > "$RUN_DIR/pebble-minica.pem"
cat "$RUN_DIR/pebble-minica.pem" "$RUN_DIR/certs/lb1.pem" "$RUN_DIR/certs/lb2.pem" > "$RUN_DIR/ca-bundle.pem"
echo "wrote $RUN_DIR/ca-bundle.pem"
