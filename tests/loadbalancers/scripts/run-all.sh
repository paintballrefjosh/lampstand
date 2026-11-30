#!/usr/bin/env bash
# Re-runnable phase 0 trial, from a clean start: tears down this project's containers and volumes,
# builds, starts, pins the node certificates, captures every fixture, then records the package check.
# It never touches other containers, networks or volumes on the host (project name: lbtrial).
set -euo pipefail
. "$(dirname "$0")/lib.sh"
cd "$TRIAL_DIR"
mkdir -p "$RUN_DIR"
"${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
for d in info config txn reloads maps certs acme cloudflare servers stats keepalived errors; do rm -rf "$FIX_DIR/$d"; done
"${COMPOSE[@]}" build
"${COMPOSE[@]}" up -d
for _ in $(seq 1 60); do curl -sk -o /dev/null https://127.0.0.1:$LBTRIAL_PORT_PEBBLE_API/ 2>/dev/null && break; sleep 1; done
sleep 5
bash "$TRIAL_DIR/scripts/pin-certs.sh"
bash "$TRIAL_DIR/scripts/make-ca-bundle.sh"
bash "$TRIAL_DIR/scripts/capture.sh"
bash "$TRIAL_DIR/scripts/probe-package.sh"
echo "done: fixtures in $FIX_DIR (stack still running; run scripts/down.sh to remove it)"
