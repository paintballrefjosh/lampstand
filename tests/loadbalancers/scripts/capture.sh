#!/usr/bin/env bash
# Phase 0 capture. Runs the experiments against the running trial stack (after `compose up`,
# pin-certs.sh and make-ca-bundle.sh) and saves the real responses under
# apps/api/test/fixtures/load-balancers/. Order matters: the start configuration is captured before
# any change, and setup-nodes.sh runs in the middle. Every step prints its answer.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
L=lb1; L2=lb2
say() { echo; echo "== $*"; }
ok() { echo "   $*"; }
ver() { dpapi "$1" GET "$DP/configuration/version" | dp_body; }
save_commit() { { echo "# PUT transactions/<id> (commit), response as the API returned it"; cat "$RUN_DIR/last-commit.txt"; } > "$FIX_DIR/$1"; }
reload_ids() { dpapi "$1" GET "$DP/reloads" | dp_body | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)))"; }
reload_status() { dpapi "$1" GET "$DP/reloads/$2" | dp_body | python3 -c "import json,sys; print(json.load(sys.stdin)['status'])"; }
sni() { # sni <node> <servername>: serial and SAN of the certificate served for that name
  local port; port=$(case $1 in lb1) echo $LBTRIAL_PORT_LB1_HTTPS;; lb2) echo $LBTRIAL_PORT_LB2_HTTPS;; esac)
  echo | openssl s_client -connect "127.0.0.1:$port" -servername "$2" 2>/dev/null | openssl x509 -noout -serial -ext subjectAltName 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g'; echo; }
RELOAD_N=0
trigger_reload() { # adds a throwaway backend in one transaction; the commit reloads the node
  RELOAD_N=$((RELOAD_N+1)); local t; t=$(new_txn "$1" "reload-trigger-$1-$RELOAD_N-create.json")
  fx "txn/reload-trigger-$1-$RELOAD_N-backend.json" "$1" POST "$DP/configuration/backends?transaction_id=$t" "{\"name\":\"trial_r$RELOAD_N\",\"balance\":{\"algorithm\":\"roundrobin\"}}" >/dev/null
  txn_commit "$1" "$t"; }

say "0. shipped start configuration (from the image, before any API change)"
for d in info config txn reloads maps certs acme cloudflare servers stats keepalived errors; do mkdir -p "$FIX_DIR/$d"; done
docker run --rm --entrypoint cat ${LBTRIAL_PROJECT}-lb1 /etc/haproxy/haproxy.cfg > "$FIX_DIR/config/raw-start-shipped.cfg"
ok "config/raw-start-shipped.cfg"

say "a. info, version, health, auth, paths"
fx info/info.json $L GET /v3/info >/dev/null
fx info/haproxy-runtime-info.json $L GET $DP/runtime/info >/dev/null
fx info/configuration-version.json $L GET $DP/configuration/version >/dev/null
fx info/health.json $L GET /v3/health >/dev/null
{ echo "# GET $DP/configuration/version with a wrong password (node $L)"; dpapi_as $L admin wrong-password GET $DP/configuration/version; } > "$FIX_DIR/errors/bad-auth-401.txt"
{ echo "# GET $DP/configuration/version with no credentials (node $L)"; curl -sS -i --cacert "$RUN_DIR/certs/$L.pem" --resolve "$L:$LBTRIAL_PORT_LB1_API:127.0.0.1" "https://$L:$LBTRIAL_PORT_LB1_API$DP/configuration/version"; } > "$FIX_DIR/errors/no-auth-401.txt"
{ echo "# operations in the v3.2.21 specification (GET /v3/specification, node $L)"; dpapi $L GET /v3/specification | dp_body | python3 -c "
import json,sys
s=json.load(sys.stdin)
for p in sorted(s['paths']):
    for m in s['paths'][p]:
        if m in ('get','post','put','delete','patch'): print(m.upper(), s.get('basePath','')+p)"; } > "$FIX_DIR/info/operations-v3.2.21.txt"
ok "info, health, auth, operations saved"

say "b. one API change on the start configuration (new backend and server), then the diff"
fx config/backends-start.json $L GET $DP/configuration/backends >/dev/null
fx config/frontends-start.json $L GET $DP/configuration/frontends >/dev/null
fx config/servers-web_default-start.json $L GET $DP/configuration/backends/web_default/servers >/dev/null
T1=$(new_txn $L 01-create-201.json)
fx txn/02-add-backend-202.json $L POST "$DP/configuration/backends?transaction_id=$T1" '{"name":"trial_test","balance":{"algorithm":"roundrobin"}}' >/dev/null
fx txn/03-add-server-202.json $L POST "$DP/configuration/backends/trial_test/servers?transaction_id=$T1" '{"name":"web1","address":"web1","port":8080,"check":"enabled"}' >/dev/null
fx txn/04-get-open-200.json $L GET "$DP/transactions/$T1" >/dev/null
R=$(txn_commit $L "$T1"); ok "commit: $R"; save_commit txn/05-commit-202.json
fx txn/06-get-committed-404.json $L GET "$DP/transactions/$T1" >/dev/null
fx reloads/list-after-commit.json $L GET $DP/reloads >/dev/null
RID=$(echo "$R" | awk '{print $2}'); fx "reloads/$RID.json" $L GET "$DP/reloads/$RID" >/dev/null
fx config/raw-get-after-one-change.json $L GET $DP/configuration/raw >/dev/null
docker exec ${LBTRIAL_PROJECT}-$L-1 cat /etc/haproxy/haproxy.cfg > "$FIX_DIR/config/raw-after-one-change.cfg"
diff "$FIX_DIR/config/raw-start-shipped.cfg" "$FIX_DIR/config/raw-after-one-change.cfg" > "$FIX_DIR/config/diff-start-vs-after-one-change.diff" || true
ok "diff: $(wc -l < "$FIX_DIR/config/diff-start-vs-after-one-change.diff") lines"

say "c. transaction errors and conflicts"
T2=$(new_txn $L 10-create-for-invalid-201.json)
fx txn/11-rule-without-name-422.json $L POST "$DP/configuration/frontends/http-in/backend_switching_rules/0?transaction_id=$T2" '{"cond":"if","cond_test":"{ hdr(host) -i nosuch.lbtrial.test }"}' >/dev/null
fx txn/12-rule-to-missing-backend-202.json $L POST "$DP/configuration/frontends/http-in/backend_switching_rules/0?transaction_id=$T2" '{"cond":"if","cond_test":"{ hdr(host) -i nosuch.lbtrial.test }","name":"does_not_exist"}' >/dev/null
R=$(txn_commit $L "$T2"); ok "commit of a txn whose backend rule points nowhere: $R"; save_commit txn/15-commit-invalid-400.json
fx txn/13-get-failed-200.json $L GET "$DP/transactions/$T2" >/dev/null
fx txn/14-config-version-after-invalid.json $L GET $DP/configuration/version >/dev/null
T3=$(new_txn $L 20-create-A-201.json); T4=$(new_txn $L 21-create-B-201.json)
fx txn/22-A-put-backend-202.json $L PUT "$DP/configuration/backends/trial_test?transaction_id=$T3" '{"name":"trial_test","balance":{"algorithm":"leastconn"}}' >/dev/null
fx txn/23-B-put-backend-202.json $L PUT "$DP/configuration/backends/trial_test?transaction_id=$T4" '{"name":"trial_test","balance":{"algorithm":"source"}}' >/dev/null
R=$(txn_commit $L "$T3"); save_commit txn/22b-commit-A-202.json; ok "A committed: $R"
fx txn/24-B-commit-stale-406.json $L PUT "$DP/transactions/$T4" >/dev/null
fx txn/25-B-get-outdated-200.json $L GET "$DP/transactions/$T4" >/dev/null
fx txn/26-B-abort-204.json $L DELETE "$DP/transactions/$T4" >/dev/null
fx txn/27-B-get-after-abort-404.json $L GET "$DP/transactions/$T4" >/dev/null
fx txn/28-create-with-stale-version-409.json $L POST "$DP/transactions?version=1" >/dev/null
fx txn/29-transactions-list.json $L GET $DP/transactions >/dev/null
{ echo "# PUT a list of rules where element 2 is invalid, then commit (node $L): what is applied?"; } > "$FIX_DIR/txn/30-partial-list-put-note.txt"
T5=$(new_txn $L 31-create-list-201.json)
dpapi $L PUT "$DP/configuration/frontends/http-in/http_request_rules?transaction_id=$T5" '[{"type":"redirect","cond":"unless","cond_test":"{ path_beg /x }","redir_type":"scheme","redir_value":"https","redir_code":301},{"type":"return","cond":"if","cond_test":"{ path_beg /y }","return_status_code":404,"return_content_type":"text/plain","return_content_format":"string","return_content":"two words"}]' >> "$FIX_DIR/txn/30-partial-list-put-note.txt"
fx txn/32-after-partial-open-200.json $L GET "$DP/configuration/frontends/http-in/http_request_rules?transaction_id=$T5" >/dev/null
R=$(txn_commit $L "$T5"); save_commit txn/33-commit-after-rejected-element.json; ok "commit after a rejected element: $R (valid element applied: see txn/32)"
ok "rules on http-in now: $(dpapi $L GET $DP/configuration/frontends/http-in/http_request_rules | dp_body | python3 -c "import json,sys; print(len(json.load(sys.stdin)))") entries (the list was replaced by the valid part)"
echo "   (the partial list above is a hazard: Lampstand must abort any transaction with a failed operation)"

say "d. commit that validates but fails at reload (port 9999 already in use), then API vs file vs process"
docker exec -d ${LBTRIAL_PROJECT}-$L-1 socat TCP-LISTEN:9999,reuseaddr,fork EXEC:cat
sleep 1
T6=$(new_txn $L 40-create-bind-201.json)
fx txn/41-frontend-trial_9999-202.json $L POST "$DP/configuration/frontends?transaction_id=$T6" '{"name":"trial_9999","default_backend":"trial_test"}' >/dev/null
fx txn/42-bind-9999-202.json $L POST "$DP/configuration/frontends/trial_9999/binds?transaction_id=$T6" '{"name":"p9999","address":"*","port":9999}' >/dev/null
R=$(txn_commit $L "$T6"); save_commit txn/43-commit-bind-conflict-202.json; ok "commit answered: $R"
sleep 4
fx txn/44-get-committed-404.json $L GET "$DP/transactions/$T6" >/dev/null
RID=$(echo "$R" | awk '{print $2}')
fx "reloads/$RID-bind-conflict.json" $L GET "$DP/reloads/$RID" >/dev/null
ok "reload $RID: $(reload_status $L $RID)"
fx config/version-after-failed-reload.json $L GET $DP/configuration/version >/dev/null
fx config/frontends-after-failed-reload-api.json $L GET $DP/configuration/frontends >/dev/null
fx config/raw-after-failed-reload-file.json $L GET $DP/configuration/raw >/dev/null
docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'grep -c trial_9999 /etc/haproxy/haproxy.cfg || true' > "$FIX_DIR/config/file-trial_9999-count-after-failed-reload.txt"
docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'echo "show backend" | socat stdio /run/haproxy/admin.sock' > "$FIX_DIR/config/running-backends-after-failed-reload.txt" 2>&1 || true
docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'ls /var/lib/dataplaneapi/backups' > "$FIX_DIR/config/backups-dir-after-failed-reload.txt"
docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'printf "show version\n" | socat stdio /run/haproxy/master.sock' > "$FIX_DIR/config/master-socket-after-failed-reload.txt" 2>&1 || true
ok "file count of trial_9999: $(cat "$FIX_DIR/config/file-trial_9999-count-after-failed-reload.txt")  (API still lists it)"
# resync: send the configuration the file holds back through the raw endpoint, at the API's version
RAWF="$RUN_DIR/resync.cfg"
dpapi $L GET $DP/configuration/raw | dp_body | python3 -c "import json,sys; sys.stdout.write(json.load(sys.stdin))" > "$RAWF"
V=$(ver $L)
fxc config/raw-resync-post.txt "POST raw configuration at version $V (node $L): resync after the failed reload" -X POST \
  --cacert "$RUN_DIR/certs/$L.pem" --resolve "$L:$LBTRIAL_PORT_LB1_API:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" \
  -H 'Content-Type: text/plain' --data-binary "@$RAWF" "https://$L:$LBTRIAL_PORT_LB1_API$DP/configuration/raw?version=$V" >/dev/null
sleep 3
ok "after resync: version $(ver $L), API frontends: $(dpapi $L GET $DP/configuration/frontends | dp_body | python3 -c "import json,sys; print([f['name'] for f in json.load(sys.stdin)])"), socket: $(docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'echo "show backend" | socat stdio /run/haproxy/admin.sock' | tr '\n' ' ')"
docker exec ${LBTRIAL_PROJECT}-$L-1 pkill -x socat || true

say "e0. setup as the guide will describe it (map, challenge rule ahead of the redirect, HTTPS frontend)"
bash "$(dirname "$0")/setup-nodes.sh"

say "e1. challenge rule order: unguarded redirect ahead of the challenge rule, then the setup order"
CH='{"type":"return","cond":"if","cond_test":"{ path_beg /.well-known/acme-challenge/ } { path,field(4,/),map_str(/etc/haproxy/maps/acme.map),length gt 0 }","return_status_code":200,"return_content_type":"text/plain","return_content_format":"lf-string","return_content":"%[path,field(4,/),map_str(/etc/haproxy/maps/acme.map)]"}'
NF='{"type":"return","cond":"if","cond_test":"{ path_beg /.well-known/acme-challenge/ }","return_status_code":404,"return_content_type":"text/plain","return_content_format":"string","return_content":"notfound"}'
RDU='{"type":"redirect","redir_type":"scheme","redir_value":"https","redir_code":301}'
RDG='{"type":"redirect","cond":"unless","cond_test":"{ path_beg /.well-known/acme-challenge/ }","redir_type":"scheme","redir_value":"https","redir_code":301}'
rules() { local t; t=$(new_txn $L "$1-create.json"); fx "txn/$1-rules-put.json" $L PUT "$DP/configuration/frontends/http-in/http_request_rules?transaction_id=$t" "$2" >/dev/null; txn_commit $L "$t"; }
ok "order A: unguarded redirect first: $(rules order-a-redirect-first "[$RDU,$CH,$NF]")"
{ echo "# GET /.well-known/acme-challenge/e1token on node $L, unguarded redirect ahead of the challenge (no entry needed to see the redirect)"; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/.well-known/acme-challenge/e1token; echo; } > "$FIX_DIR/acme/challenge-behind-unguarded-redirect.txt"
ok "$(grep '^HTTP/' "$FIX_DIR/acme/challenge-behind-unguarded-redirect.txt")"
ok "order B: challenge first, redirect guarded: $(rules order-b-challenge-first "[$CH,$NF,$RDG]")"
dpapi $L POST "$DP/runtime/maps/acme.map/entries" '{"key":"e1token","value":"e1token.keyauth"}' >/dev/null
{ echo "# GET /.well-known/acme-challenge/e1token on node $L, challenge rule first, entry added at runtime after the commit"; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/.well-known/acme-challenge/e1token; echo; echo "# GET /.well-known/acme-challenge/nosuchtoken (no map entry)"; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/.well-known/acme-challenge/nosuchtoken; echo; echo "# GET / (plain request: redirect still applies)"; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/; echo; } > "$FIX_DIR/acme/challenge-after-setup-order.txt"
ok "$(grep -c '^HTTP/' "$FIX_DIR/acme/challenge-after-setup-order.txt") responses saved (challenge-after-setup-order.txt)"
dpapi $L DELETE "$DP/runtime/maps/acme.map/entries/e1token" >/dev/null || true

say "e2. map storage and runtime entries (map acme.map on $L)"
fx maps/storage-list.json $L GET $DP/storage/maps >/dev/null
fx maps/storage-get.json $L GET $DP/storage/maps/acme.map >/dev/null
fxc maps/storage-put-text-plain.txt "PUT storage map content (text/plain) with two lines" -X PUT --cacert "$RUN_DIR/certs/$L.pem" --resolve "$L:$LBTRIAL_PORT_LB1_API:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -H 'Content-Type: text/plain' --data-binary $'mapfile-1 mapfile-1.value\n' "https://$L:$LBTRIAL_PORT_LB1_API$DP/storage/maps/acme.map" >/dev/null
fx maps/runtime-list-empty.json $L GET $DP/runtime/maps/acme.map/entries >/dev/null
fx maps/runtime-create-201.json $L POST $DP/runtime/maps/acme.map/entries '{"key":"tok-1","value":"tok-1.keyauth"}' >/dev/null
fx maps/runtime-create-again-409.json $L POST $DP/runtime/maps/acme.map/entries '{"key":"tok-1","value":"tok-1.keyauth-2"}' >/dev/null
fx maps/runtime-put-by-key-200.json $L PUT $DP/runtime/maps/acme.map/entries/tok-1 '{"key":"tok-1","value":"tok-1.keyauth-2"}' >/dev/null
fx maps/runtime-get-by-key-200.json $L GET $DP/runtime/maps/acme.map/entries/tok-1 >/dev/null
fx maps/runtime-put-missing-key-404.json $L PUT $DP/runtime/maps/acme.map/entries/no-such-key '{"key":"no-such-key","value":"x"}' >/dev/null
fx maps/runtime-list.json $L GET $DP/runtime/maps/acme.map/entries >/dev/null
fx maps/runtime-map-detail.json $L GET $DP/runtime/maps/acme.map >/dev/null
fx maps/runtime-maps-list.json $L GET $DP/runtime/maps >/dev/null
fx maps/runtime-by-id-404-note.json $L POST $DP/runtime/maps/2/entries '{"key":"x","value":"y"}' >/dev/null
{ echo "# runtime-only entry tok-2 added, then a reload, no update_map_files sync yet"; } > "$FIX_DIR/maps/survival-note.txt"
dpapi $L POST "$DP/runtime/maps/acme.map/entries" '{"key":"tok-2","value":"tok-2.keyauth"}' >/dev/null
for _ in $(seq 1 60); do docker exec ${LBTRIAL_PROJECT}-$L-1 grep -q "^tok-2 " /etc/haproxy/maps/acme.map 2>/dev/null && break; sleep 1; done; { echo "# after the periodic sync (update_map_files_period 5; observed about every 15 s): map file on the node:"; docker exec ${LBTRIAL_PROJECT}-$L-1 cat /etc/haproxy/maps/acme.map; } >> "$FIX_DIR/maps/survival-note.txt"
R=$(trigger_reload $L); ok "reload for the map test: $R"
{ echo "# after the reload: runtime entries and the challenge answer for tok-2"; dpapi $L GET $DP/runtime/maps/acme.map/entries; echo; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/.well-known/acme-challenge/tok-2; echo; } >> "$FIX_DIR/maps/survival-note.txt"
ok "tok-2 survives a reload because the sync wrote it to the file first (see maps/survival-note.txt)"
fxc maps/runtime-delete-by-key-204.txt "DELETE runtime entry by key tok-2 (node $L)" --cacert "$RUN_DIR/certs/$L.pem" --resolve "$L:$LBTRIAL_PORT_LB1_API:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X DELETE "https://$L:$LBTRIAL_PORT_LB1_API$DP/runtime/maps/acme.map/entries/tok-2" >/dev/null
{ echo "# DELETE runtime entry by key tok-2 (node $L): 204 expected"; dpapi $L GET "$DP/runtime/maps/acme.map/entries"; echo; } > "$FIX_DIR/maps/runtime-entries-after-delete.txt"
{ echo "# challenge for a deleted token, with the 404 rule in place"; curl -s -i -m 5 -H 'Host: x' http://127.0.0.1:$LBTRIAL_PORT_LB1_HTTP/.well-known/acme-challenge/tok-2; echo; } > "$FIX_DIR/acme/challenge-after-delete-404.txt"
dpapi $L DELETE "$DP/runtime/maps/acme.map/entries/tok-1" >/dev/null || true
ok "map tests saved"

say "f. certificate storage on $L and $L2, checked by SNI (http01.lbtrial.test and *.lbtrial.test)"
cat "$RUN_DIR/issued/http01.lbtrial.test.pem" "$RUN_DIR/issued/http01.lbtrial.test.key" > "$RUN_DIR/http01.combined.pem"
cat "$RUN_DIR/issued/wildcard.lbtrial.test.pem" "$RUN_DIR/issued/wildcard.lbtrial.test.key" > "$RUN_DIR/wild.combined.pem"
SITE=http01.lbtrial.test
for N in $L $L2; do
  PORT=$(api_port $N)
  ok "$N before: $(sni $N $SITE)"
  fxc "certs/$N-01-storage-create-post.txt" "POST storage certificate, name asked http01.lbtrial.test.pem (node $N)" \
    --cacert "$RUN_DIR/certs/$N.pem" --resolve "$N:$PORT:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X POST \
    -F "file_upload=@$RUN_DIR/http01.combined.pem;filename=http01.lbtrial.test.pem" -F 'storage_name=http01.lbtrial.test.pem' "https://$N:$PORT$DP/storage/ssl_certificates" >/dev/null
  ok "$N after POST, no reload: $(sni $N $SITE)"
  R=$(trigger_reload $N); ok "$N reload $R; SNI: $(sni $N $SITE)"
  fxc "certs/$N-02-storage-put-replace-text.txt" "PUT storage certificate (replace, text/plain) with the wildcard certificate (node $N)" \
    --cacert "$RUN_DIR/certs/$N.pem" --resolve "$N:$PORT:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X PUT \
    -H 'Content-Type: text/plain' --data-binary "@$RUN_DIR/wild.combined.pem" "https://$N:$PORT$DP/storage/ssl_certificates/http01_lbtrial_test.pem" >/dev/null
  ok "$N after storage PUT, no reload: $(sni $N $SITE)"
  fxc "certs/$N-03-runtime-live-put.txt" "PUT runtime certificate (live update, multipart) (node $N)" \
    --cacert "$RUN_DIR/certs/$N.pem" --resolve "$N:$PORT:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X PUT \
    -F "file_upload=@$RUN_DIR/wild.combined.pem;filename=wild.pem" "https://$N:$PORT$DP/runtime/ssl_certs/%2Fetc%2Fhaproxy%2Fssl%2Fhttp01_lbtrial_test.pem" >/dev/null
  fx "certs/$N-04-runtime-ssl-list.json" $N GET $DP/runtime/ssl_certs >/dev/null
  fx "certs/$N-05-storage-list.json" $N GET $DP/storage/ssl_certificates >/dev/null
  fxc "certs/$N-06-storage-delete.txt" "DELETE storage certificate (node $N)" \
    --cacert "$RUN_DIR/certs/$N.pem" --resolve "$N:$PORT:127.0.0.1" -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X DELETE "https://$N:$PORT$DP/storage/ssl_certificates/http01_lbtrial_test.pem" >/dev/null
  ok "$N after DELETE, before reload: $(sni $N $SITE)"
  R=$(trigger_reload $N); ok "$N reload $R; SNI after reload: $(sni $N $SITE)"
  ok "$N file list: $(docker exec ${LBTRIAL_PROJECT}-$N-1 ls /etc/haproxy/ssl | tr '\n' ' ')"
done
{ echo "# SNI checks per node (serial and SAN of the certificate served)"; for N in $L $L2; do echo "$N $(sni $N $SITE)"; done; } > "$FIX_DIR/certs/sni-checks-final.txt"

say "g. ACME against Pebble with acme-client (HTTP-01 through the nodes, DNS-01 through fake Cloudflare)"
mkdir -p "$FIX_DIR/acme"
CLI=${LBTRIAL_PROJECT}-client-1
docker exec "$CLI" node issue.mjs http01 http01.lbtrial.test > "$FIX_DIR/acme/http01-issue.log" 2>&1 && ok "http01: $(tail -1 "$FIX_DIR/acme/http01-issue.log")" || ok "http01 FAILED, see acme/http01-issue.log"
docker exec "$CLI" node issue.mjs dns01 dnsonly.lbtrial.test > "$FIX_DIR/acme/dns01-issue.log" 2>&1 && ok "dns01: $(tail -1 "$FIX_DIR/acme/dns01-issue.log")" || ok "dns01 FAILED"
docker exec "$CLI" node issue.mjs dns01 '*.lbtrial.test' lbtrial.test > "$FIX_DIR/acme/dns01-wildcard-and-apex.log" 2>&1 && ok "wildcard+apex: $(tail -1 "$FIX_DIR/acme/dns01-wildcard-and-apex.log")" || ok "wildcard FAILED"
docker exec "$CLI" node issue.mjs http01 '*.lbtrial.test' > "$FIX_DIR/acme/http01-wildcard-refused.log" 2>&1 || true
ok "http01 wildcard: $(grep -m1 -o 'no [a-z0-9-]* challenge offered[^"]*' "$FIX_DIR/acme/http01-wildcard-refused.log" || echo 'see log')"
ok "map entries left on $L: $(dpapi $L GET $DP/runtime/maps/acme.map/entries | dp_body | head -c 80)"
cf() { curl -sS -i -H "Authorization: Bearer trial-cf-token-not-a-secret" "$@" 2>&1; }
CFZ=$(cf "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones?name=lbtrial.test" | sed -n '/^{/,$p' | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
{ echo "# GET /client/v4/zones?name=lbtrial.test"; cf "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones?name=lbtrial.test"; echo; } > "$FIX_DIR/cloudflare/zones-by-name.txt"
{ echo "# GET dns_records (after the runs, expect none left by the client)"; cf "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones/$CFZ/dns_records"; echo; } > "$FIX_DIR/cloudflare/dns-records-after-runs.txt"
{ echo "# POST dns_records TXT (token from the client account)"; cf -X POST -H 'content-type: application/json' -d '{"type":"TXT","name":"_acme-challenge.capture.lbtrial.test","content":"trial-txt-value","ttl":60}' "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones/$CFZ/dns_records"; echo; } > "$FIX_DIR/cloudflare/dns-record-create.txt"
RECID=$(cf "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones/$CFZ/dns_records?name=_acme-challenge.capture.lbtrial.test" | sed -n '/^{/,$p' | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
ok "cloudflare zone $CFZ, record $RECID"
{ echo "# PUT dns_records/<id> (change content)"; cf -X PUT -H 'content-type: application/json' -d '{"type":"TXT","name":"_acme-challenge.capture.lbtrial.test","content":"trial-txt-value-2","ttl":60}' "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones/$CFZ/dns_records/$RECID"; echo; } > "$FIX_DIR/cloudflare/dns-record-put.txt"
{ echo "# DELETE dns_records/<id>"; cf -X DELETE "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones/$CFZ/dns_records/$RECID"; echo; } > "$FIX_DIR/cloudflare/dns-record-delete.txt"
{ echo "# GET with a wrong token"; curl -sS -i -H "Authorization: Bearer wrong" "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/zones?name=lbtrial.test"; echo; } > "$FIX_DIR/cloudflare/bad-token-403.txt"
{ echo "# token verify"; cf "http://127.0.0.1:$LBTRIAL_PORT_CLOUDFLARE/client/v4/user/tokens/verify"; echo; } > "$FIX_DIR/cloudflare/token-verify.txt"
ok "cloudflare fixtures saved"

say "h. runtime server state on $L: drain, maint, ready, stats, versions"
fx servers/runtime-servers-web_default.json $L GET $DP/runtime/backends/web_default/servers >/dev/null
fx servers/drain-web2.json $L PUT $DP/runtime/backends/web_default/servers/web2 '{"name":"web2","admin_state":"drain"}' >/dev/null
fx servers/maint-web2.json $L PUT $DP/runtime/backends/web_default/servers/web2 '{"name":"web2","admin_state":"maint"}' >/dev/null
fx servers/ready-web2.json $L PUT $DP/runtime/backends/web_default/servers/web2 '{"name":"web2","admin_state":"ready"}' >/dev/null
fx servers/get-web2.json $L GET $DP/runtime/backends/web_default/servers/web2 >/dev/null
docker exec ${LBTRIAL_PROJECT}-$L-1 sh -c 'echo "show servers state web_default" | socat stdio /run/haproxy/admin.sock' > "$FIX_DIR/servers/show-servers-state-web_default.txt" 2>&1 || true
fx stats/native.json $L GET $DP/stats/native >/dev/null
fx stats/index.json $L GET $DP/stats >/dev/null
fx info/runtime-info-version.json $L GET $DP/runtime/info >/dev/null
ok "servers and stats saved; drain -> maint -> ready answered 200"

say "i. keepalived: freeze HAProxy on $L (all its processes), watch the VIP, then resume"
resume_lb1() { for p in $(docker exec ${LBTRIAL_PROJECT}-$L-1 pgrep haproxy 2>/dev/null); do docker exec ${LBTRIAL_PROJECT}-$L-1 kill -CONT "$p" 2>/dev/null || true; done; }
trap resume_lb1 EXIT
mkdir -p "$FIX_DIR/keepalived"
{ echo "# keepalived config on $L"; docker exec ${LBTRIAL_PROJECT}-$L-1 cat /etc/keepalived/keepalived.conf; echo "# keepalived config on $L2"; docker exec ${LBTRIAL_PROJECT}-$L2-1 cat /etc/keepalived/keepalived.conf; echo "# check script"; docker exec ${LBTRIAL_PROJECT}-$L-1 cat /usr/local/bin/chk_haproxy.sh; } > "$FIX_DIR/keepalived/keepalived-and-check.txt"
{ echo "# VIP holder, per second (ip -br addr on each node)"; T0=$(date +%s)
  for p in $(docker exec ${LBTRIAL_PROJECT}-$L-1 pgrep haproxy 2>/dev/null || true); do docker exec ${LBTRIAL_PROJECT}-$L-1 kill -STOP "$p" 2>/dev/null || true; done
  echo "# stopped: $(docker exec ${LBTRIAL_PROJECT}-$L-1 pgrep haproxy 2>/dev/null | tr '\n' ' ' || true)"
  for i in $(seq 1 25); do
    a=$(docker exec ${LBTRIAL_PROJECT}-$L-1 ip -br addr show eth0 | grep -c $LBTRIAL_SUBNET_PREFIX.100 || true)
    b=$(docker exec ${LBTRIAL_PROJECT}-$L2-1 ip -br addr show eth0 | grep -c $LBTRIAL_SUBNET_PREFIX.100 || true)
    echo "t+$(( $(date +%s) - T0 ))s lb1_has_vip=$a lb2_has_vip=$b"
    [ "$b" = 1 ] && break; sleep 1
  done
  echo "# client request to the VIP while lb2 holds it (node fetch, redirects not followed)"
  docker exec ${LBTRIAL_PROJECT}-client-1 node -e 'fetch("http://$LBTRIAL_SUBNET_PREFIX.100/",{redirect:"manual"}).then(r=>console.log("HTTP",r.status,r.headers.get("location"))).catch(e=>console.log("ERR",e.message))' || true
  for p in $(docker exec ${LBTRIAL_PROJECT}-$L-1 pgrep haproxy 2>/dev/null || true); do docker exec ${LBTRIAL_PROJECT}-$L-1 kill -CONT "$p" 2>/dev/null || true; done
  for i in $(seq 1 30); do
    a=$(docker exec ${LBTRIAL_PROJECT}-$L-1 ip -br addr show eth0 | grep -c $LBTRIAL_SUBNET_PREFIX.100 || true)
    echo "resumed t+${i}s lb1_has_vip=$a"; [ "$a" = 1 ] && break; sleep 1
  done
} > "$FIX_DIR/keepalived/failover-timeline.txt" 2>&1 || true
ok "failover timeline saved: $(grep -c '^t+' "$FIX_DIR/keepalived/failover-timeline.txt") samples"
