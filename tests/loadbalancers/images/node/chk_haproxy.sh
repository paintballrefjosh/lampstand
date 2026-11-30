#!/bin/sh
# keepalived check: HAProxy must answer on its runtime socket. Exit non-zero to give up the VIP.
echo "show info" | socat -t 2 stdio UNIX-CONNECT:/run/haproxy/admin.sock 2>/dev/null | grep -q '^Version:'
