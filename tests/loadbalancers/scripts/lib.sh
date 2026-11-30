# Shared helpers for the phase 0 trial. Source this file; do not run it.
# Everything talks to the trial stack only (127.0.0.1 ports from compose.yaml). A second copy is named with env.sh.
TRIAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$TRIAL_DIR/scripts/env.sh"
RUN_DIR="$LBTRIAL_RUN_DIR"
mkdir -p "$RUN_DIR"
COMPOSE=(docker compose -p "$LBTRIAL_PROJECT" -f "$TRIAL_DIR/compose.yaml")
TRIAL_API_USER=admin
TRIAL_API_PASS=trial-api-pass-2026   # trial only; the password of the test userlist in images/node/haproxy.cfg

# node name -> host port of its Data Plane API (127.0.0.1 only)
api_port() { case "$1" in lb1) echo "$LBTRIAL_PORT_LB1_API";; lb2) echo "$LBTRIAL_PORT_LB2_API";; *) echo "unknown node $1" >&2; return 1;; esac; }
# node name -> its own address on the copy's network (not the virtual IP)
node_addr() { case "$1" in lb1) echo "$LBTRIAL_SUBNET_PREFIX.11";; lb2) echo "$LBTRIAL_SUBNET_PREFIX.12";; *) echo "unknown node $1" >&2; return 1;; esac; }

# dpapi <node> <METHOD> <path> [json-body-or-@file] [extra curl args...]
# Prints the response body, then a line "HTTP <code>" on stderr-free stdout footer.
dpapi() {
  local node=$1 method=$2 path=$3 body=${4:-} port; shift 4 2>/dev/null || shift $#
  port=$(api_port "$node") || return 1
  local args=(-sS --cacert "$RUN_DIR/certs/$node.pem" --resolve "$node:$port:127.0.0.1"
    -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X "$method" -H 'Accept: application/json'
    -w '\nHTTP %{http_code}\n')
  if [ -n "$body" ]; then
    case "$body" in
      @*) args+=(-H 'Content-Type: application/json' --data-binary "$body") ;;
      *) args+=(-H 'Content-Type: application/json' --data-binary "$body") ;;
    esac
  fi
  curl "${args[@]}" "$@" "https://$node:$port$path"
}

# fetch_node_cert <node>: pins the node's API certificate under run/certs/ (trial: trust on first use,
# then compared with the file inside the container, see scripts/pin-certs.sh).

# ---- helpers for the Data Plane API flow (used by setup-nodes.sh and the capture scripts) ----
DP=/v3/services/haproxy

# json_field <field>: reads a JSON body on stdin (the first line of a dpapi response) and prints a field.
json_field() { python3 -c "import json,sys; print(json.loads(sys.stdin.read().split('\nHTTP ')[0])['$1'])"; }

# dp_body: strips the trailing "HTTP nnn" line that dpapi appends.
dp_body() { python3 -c "import sys; sys.stdout.write(sys.stdin.read().rsplit('\nHTTP ',1)[0])"; }

# reload_ids <node>: ids of all reloads, one per line.
reload_ids() { dpapi "$1" GET "$DP/reloads" | dp_body | python3 -c "import json,sys; [print(r['id']) for r in json.load(sys.stdin)]"; }

# reload_status <node> <id>: prints "<status>" for one reload.
reload_status() { dpapi "$1" GET "$DP/reloads/$2" | dp_body | python3 -c "import json,sys; print(json.load(sys.stdin)['status'])"; }

# txn_begin <node>: starts a transaction on the current configuration version; prints its id.
txn_begin() {
  local ver; ver=$(dpapi "$1" GET "$DP/configuration/version" | dp_body)
  dpapi "$1" POST "$DP/transactions?version=$ver" | dp_body | json_field id
}

# reload_newest_ts <node>: the newest reload_timestamp in the list (0 when none). The list keeps only
# some reloads (observed: older successful ones drop out), so a diff of ids is not reliable.
reload_newest() { dpapi "$1" GET "$DP/reloads" | dp_body | python3 -c "
import json,sys
rs=json.load(sys.stdin)
best=max(rs,key=lambda r:r.get('reload_timestamp',0)) if rs else None
print(best['id'] if best else '-', best.get('reload_timestamp',0) if best else 0)"; }

# txn_commit <node> <txn-id>: commits, then waits for the reload that the commit started (the first
# reload newer than the newest one before the commit). Prints: "<commit http code> <reload id> <status>".
txn_commit() {
  local node=$1 id=$2 before_ts code rid="" rts status
  before_ts=$(reload_newest "$node" | awk '{print $2}')
  dpapi "$node" PUT "$DP/transactions/$id" > "$RUN_DIR/last-commit.txt"
  code=$(tail -1 "$RUN_DIR/last-commit.txt" | awk '{print $2}')
  if [ "$code" != 202 ]; then echo "$code - -"; return 0; fi
  for _ in $(seq 1 60); do
    read -r rid rts <<<"$(reload_newest "$node")"
    [ "$rts" -gt "$before_ts" ] 2>/dev/null && break
    sleep 0.5
  done
  status=$(reload_status "$node" "$rid")
  for _ in $(seq 1 60); do
    [ "$status" != in_progress ] && break
    sleep 0.5; status=$(reload_status "$node" "$rid")
  done
  echo "$code $rid $status"
}

# ---- fixture writers: save real responses into apps/api/test/fixtures/load-balancers/ ----
FIX_DIR="$LBTRIAL_FIXTURE_DIR"
# fx <relative-file> <node> <METHOD> <path> [json-body]: runs one Data Plane API call and saves the
# request line, the body sent, and the response exactly as the API returned it (body, then HTTP code).
fx() {
  local file=$1 node=$2 method=$3 path=$4 body=${5:-} out
  out="$FIX_DIR/$file"; mkdir -p "$(dirname "$out")"
  {
    echo "# $method $path (node $node, $(date -u +%Y-%m-%dT%H:%M:%SZ))"
    [ -n "$body" ] && echo "# request body: $body"
    dpapi "$node" "$method" "$path" "$body"
  } > "$out"
  dp_body_of "$out"
}
# dp_body_of <file>: prints the response line of a saved file (the HTTP code line) for the console.
dp_body_of() { tail -1 "$1"; }
# fxc <relative-file> <description> <curl args...>: saves a raw curl exchange (used for multipart,
# text/plain and other requests dpapi does not build). Writes headers too (-i).
fxc() {
  local file=$1 desc=$2; shift 2
  local out="$FIX_DIR/$file"; mkdir -p "$(dirname "$out")"
  { echo "# $desc ($(date -u +%Y-%m-%dT%H:%M:%SZ))"; curl -sS -i "$@" 2>&1; echo; } > "$out"
  grep -E '^HTTP/' "$out" | tail -1
}
# dpapi_auth <node> <user> <pass> ... : as dpapi but with other credentials (auth error fixtures).
dpapi_as() { local node=$1 user=$2 pass=$3 method=$4 path=$5; local port; port=$(api_port "$node")
  curl -sS -i --cacert "$RUN_DIR/certs/$node.pem" --resolve "$node:$port:127.0.0.1" -u "$user:$pass" -X "$method" "https://$node:$port$path" 2>&1; }

# id_from <fixture-file>: the "id" field of a saved JSON response (first JSON line of the file).
id_from() { python3 - "$FIX_DIR/$1" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    line = line.strip()
    if line.startswith('{') and '"id"' in line:
        print(json.loads(line)['id']); break
PY
}
# new_txn <node> <fixture-name>: starts a transaction on the current version, saves the response.
new_txn() { local v; v=$(dpapi "$1" GET "$DP/configuration/version" | dp_body); fx "txn/$2" "$1" POST "$DP/transactions?version=$v" >/dev/null; id_from "txn/$2"; }
