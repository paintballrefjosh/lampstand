#!/usr/bin/env bash
# Runs the ACME harness (apps/api/test/load-balancers-acme.harness.test.ts) against Pebble, challtestsrv, the fake
# Cloudflare and an HTTP-01 answerer, all in the compose project "lbacme" (tests/loadbalancers/compose.acme.yaml).
# Nothing is published to the host, and the containers are removed at the end, pass or fail.
set -euo pipefail
cd "$(dirname "$0")"
COMPOSE=(docker compose -p lbacme -f compose.acme.yaml)

cleanup() { "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT

"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${COMPOSE[@]}" up -d --build challtestsrv pebble cloudflare challenge

# The test CA of Pebble's own TLS certificate, for NODE_EXTRA_CA_CERTS in the runner (the mount is read-only).
mkdir -p run-acme
docker cp "$("${COMPOSE[@]}" ps -q pebble)":/test/certs/pebble.minica.pem run-acme/pebble.minica.pem

"${COMPOSE[@]}" run --rm runner
