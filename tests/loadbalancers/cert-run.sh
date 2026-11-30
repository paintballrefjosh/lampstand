#!/usr/bin/env bash
# Runs the certificate harness (apps/api/test/load-balancers-certificates.harness.test.ts) for the copy named by the
# environment (default: the "lbcert" copy, subnet 10.211.80, port offset 2000). The test runs in a node:22 container on
# the copy's network, so pebble, challtestsrv, cloudflare, the nodes and the scratch CockroachDB (lbcert-crdb) resolve by
# name. Nothing outside the copy is contacted. Start the copy first (docker compose -p lbcert -f compose.yaml up -d).
set -euo pipefail
cd "$(dirname "$0")"
export LBTRIAL_PROJECT="${LBTRIAL_PROJECT:-lbcert}" LBTRIAL_SUBNET_PREFIX="${LBTRIAL_SUBNET_PREFIX:-10.211.80}" LBTRIAL_PORT_OFFSET="${LBTRIAL_PORT_OFFSET:-2000}"
. scripts/env.sh
REPO="$(cd ../.. && pwd)"
NET="${LBTRIAL_PROJECT}_lbnet"
docker run --rm --network "$NET" --user 1000:1000 \
  -v "$REPO:/repo" -v "$LBTRIAL_RUN_DIR:/run/lbcert:ro" \
  -w /repo/apps/api \
  -e LB_HARNESS=1 \
  -e AUTH_SECRET=lbcert-harness-secret-0123456789abcdef \
  -e DATABASE_URL="postgresql://root@lbcert-crdb:26257/lbcert?sslmode=disable" \
  -e LB_CERT_DATABASE_URL="postgresql://root@lbcert-crdb:26257/lbcert?sslmode=disable" \
  -e NODE_EXTRA_CA_CERTS=/run/lbcert/pebble-minica.pem \
  -e LB_CERT_SUBNET="$LBTRIAL_SUBNET_PREFIX" \
  -e LB_CERT_PEBBLE_DIRECTORY=https://pebble:14000/dir \
  -e LB_CERT_CF_URL="http://${LBTRIAL_SUBNET_PREFIX}.30:8787/client/v4" \
  -e LB_CERT_DNS="${LBTRIAL_SUBNET_PREFIX}.53:8053" \
  -e LB_CERT_ZONE=lbtrial.test \
  -e LB_CERT_RUN_DIR=/run/lbcert \
  -e HOME=/tmp \
  node:22 sh -c 'npx tsx src/scripts/migrate.ts && npx vitest run test/load-balancers-certificates.harness.test.ts'
