#!/usr/bin/env bash
# Phase 0 setup on each node, as the guide's step 4.1 will describe it: an HTTP-01 map and the
# challenge rule ahead of the HTTPS redirect, and an HTTPS frontend that loads certificates from a
# directory. Every change is one transaction. Run after `docker compose up`.
set -euo pipefail
. "$(dirname "$0")/lib.sh"
: > "$RUN_DIR/empty.map"
CH='{"type":"return","cond":"if","cond_test":"{ path_beg /.well-known/acme-challenge/ } { path,field(4,/),map_str(/etc/haproxy/maps/acme.map),length gt 0 }","return_status_code":200,"return_content_type":"text/plain","return_content_format":"lf-string","return_content":"%[path,field(4,/),map_str(/etc/haproxy/maps/acme.map)]"}'
NF='{"type":"return","cond":"if","cond_test":"{ path_beg /.well-known/acme-challenge/ }","return_status_code":404,"return_content_type":"text/plain","return_content_format":"string","return_content":"notfound"}'
RD='{"type":"redirect","cond":"unless","cond_test":"{ path_beg /.well-known/acme-challenge/ }","redir_type":"scheme","redir_value":"https","redir_code":301}'
for node in lb1 lb2; do
  port=$(api_port "$node")
  # 1. the map file the challenge rule reads (storage API, multipart)
  curl -sS -o /dev/null -w "$node storage map %{http_code}\n" --cacert "$RUN_DIR/certs/$node.pem" --resolve "$node:$port:127.0.0.1" \
    -u "$TRIAL_API_USER:$TRIAL_API_PASS" -X POST -F "file_upload=@$RUN_DIR/empty.map;filename=acme.map" \
    -F 'storage_name=acme.map' -F 'description=HTTP-01 tokens' "https://$node:$port$DP/storage/maps"
  # 2. challenge rule, unguarded HTTPS redirect after it, and the HTTPS frontend
  t=$(txn_begin "$node")
  dpapi "$node" PUT "$DP/configuration/frontends/http-in/http_request_rules?transaction_id=$t" "[$CH,$NF,$RD]" | tail -1 | sed "s/^/$node rules /"
  dpapi "$node" POST "$DP/configuration/frontends?transaction_id=$t" '{"name":"https-in","default_backend":"web_default"}' | tail -1 | sed "s/^/$node https-in /"
  dpapi "$node" POST "$DP/configuration/frontends/https-in/binds?transaction_id=$t" '{"name":"https","address":"*","port":443,"ssl":true,"ssl_certificate":"/etc/haproxy/ssl/"}' | tail -1 | sed "s/^/$node bind443 /"
  echo "$node commit: $(txn_commit "$node" "$t")"
done
