#!/bin/bash
# Starts, in order: a self-signed TLS certificate for the Data Plane API (if none), keepalived (when
# KA_STATE is set), the Data Plane API (in the background, logging to stdout), and HAProxy in
# master-worker mode in the foreground (it becomes PID 1).
set -euo pipefail
NODE_NAME="${NODE_NAME:-node}"
TLS_DIR=/etc/dataplaneapi/tls
mkdir -p "$TLS_DIR"
if [ ! -s "$TLS_DIR/server.pem" ]; then
  ip=$(hostname -i | awk '{print $1}')
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj "/CN=${NODE_NAME}" \
    -addext "subjectAltName=DNS:${NODE_NAME},IP:${ip}" \
    -keyout "$TLS_DIR/server.key" -out "$TLS_DIR/server.pem" 2>/dev/null
  chmod 0600 "$TLS_DIR/server.key"
  echo "generated API certificate for ${NODE_NAME} (${ip})"
fi

# A default certificate for the HTTPS bind (the directory bind needs at least one PEM in it). It is
# a trial placeholder; a real node gets its certificates through the API.
mkdir -p /etc/haproxy/ssl
if [ ! -s /etc/haproxy/ssl/trial-default.pem ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=trial-default" \
    -keyout /tmp/trial-default.key -out /tmp/trial-default.crt 2>/dev/null
  cat /tmp/trial-default.crt /tmp/trial-default.key > /etc/haproxy/ssl/trial-default.pem
  rm -f /tmp/trial-default.key /tmp/trial-default.crt
fi

if [ -n "${KA_STATE:-}" ]; then
  sed -e "s/__STATE__/${KA_STATE}/" -e "s/__PRIORITY__/${KA_PRIORITY}/" -e "s#__VIP__#${KA_VIP}#" \
    /etc/keepalived/keepalived.conf.tmpl > /etc/keepalived/keepalived.conf
  keepalived -n -l -f /etc/keepalived/keepalived.conf &
  echo "keepalived started as ${KA_STATE} priority ${KA_PRIORITY}"
fi

dataplaneapi -f /etc/dataplaneapi/dataplaneapi.yml &
echo "dataplaneapi started"

# -W master-worker, -db debug off, -S master CLI socket (used by the API for runtime commands),
# -p pidfile (the API's reload command signals the master through it).
exec /usr/sbin/haproxy -W -db -f /etc/haproxy/haproxy.cfg -S /run/haproxy/master.sock -p /run/haproxy.pid
