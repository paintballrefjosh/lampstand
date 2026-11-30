#!/usr/bin/env bash
# Trust on first use for the trial: records each node's Data Plane API certificate and checks it
# against the file inside the container (the one the API serves). Lampstand's real check pins the
# fingerprint shown in the add-node form; this is the trial's equivalent.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
mkdir -p "$RUN_DIR/certs"
for n in lb1 lb2; do
  port=$(api_port "$n")
  openssl s_client -connect "127.0.0.1:$port" -servername "$n" </dev/null 2>/dev/null | openssl x509 > "$RUN_DIR/certs/$n.pem"
  a=$(openssl x509 -in "$RUN_DIR/certs/$n.pem" -noout -fingerprint -sha256)
  b=$(docker exec "$LBTRIAL_PROJECT-$n-1" cat /etc/dataplaneapi/tls/server.pem | openssl x509 -noout -fingerprint -sha256)
  if [ "$a" = "$b" ]; then echo "$n: pinned $a"; else echo "$n: MISMATCH $a vs $b" >&2; exit 1; fi
done
