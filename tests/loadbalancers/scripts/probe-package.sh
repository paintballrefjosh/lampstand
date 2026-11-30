#!/usr/bin/env bash
# Phase 0 question a): does the Data Plane API .deb install with dpkg on clean Ubuntu 26.04, what
# does it ship, and does its unit file verify? Runs in throwaway containers (ubuntu:26.04).
# The .deb is downloaded and its SHA-256 checked first (same pin as images/node/Dockerfile).
set -euo pipefail
. "$(dirname "$0")/lib.sh"
VER=3.2.21
SHA=bc53be970565567d195444f0d118d1d906a622b4890ada3a57148e6338690c25
DEB="$RUN_DIR/dataplaneapi_${VER}_linux_amd64.deb"
mkdir -p "$RUN_DIR" "$FIX_DIR/package"
if [ ! -s "$DEB" ]; then
  curl -fsSL -o "$DEB" "https://github.com/haproxytech/dataplaneapi/releases/download/v${VER}/dataplaneapi_${VER}_linux_amd64.deb"
fi
echo "$SHA  $DEB" | sha256sum -c -
OUT="$FIX_DIR/package/install-on-ubuntu-26.04.txt"
: > "$OUT"
run() { # run <title> <script>: one throwaway ubuntu:26.04 container per route
  local title=$1 script=$2
  { echo "### $title"; docker run --rm -v "$DEB:/root/dp.deb:ro" ubuntu:26.04 bash -c "$script" 2>&1; echo; } >> "$OUT" || true
}
PREP='. /etc/os-release; echo "OS: $PRETTY_NAME"; apt-get update -qq >/dev/null 2>&1; echo "apt-get update exit=$?"'
run "route A: dpkg -i BEFORE haproxy, then apt install haproxy" "$PREP
dpkg -i /root/dp.deb; echo \"dpkg -i exit=\$?\"
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq haproxy >/tmp/apt.log 2>&1; echo \"apt install haproxy exit=\$?\"; tail -3 /tmp/apt.log
dpkg -s dataplaneapi | grep -E '^(Status|Version)'"
run "route B (recommended): apt install haproxy, then dpkg -i" "$PREP
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq haproxy >/dev/null 2>&1; echo \"apt install haproxy exit=\$?\"; haproxy -v | head -1
dpkg -i /root/dp.deb; echo \"dpkg -i exit=\$?\"
dpkg -s dataplaneapi | grep -E '^(Status|Version|Depends)'
dataplaneapi --version 2>&1 | grep -v maxprocs
id dataplaneapi 2>&1 || true
ls -l /etc/dataplaneapi/ /etc/systemd/system/dataplaneapi.service /var/lib/dataplaneapi
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd >/tmp/apt2.log 2>&1; echo \"apt install systemd exit=\$?\"
systemd-analyze verify /etc/systemd/system/dataplaneapi.service; echo \"systemd-analyze verify exit=\$?\"
systemd-analyze verify /etc/systemd/system/dataplaneapi.service 2>&1 | head -0"
run "route C: apt install ./deb (apt resolves haproxy itself)" "$PREP
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq /root/dp.deb >/tmp/apt3.log 2>&1; echo \"apt install ./deb exit=\$?\"; tail -2 /tmp/apt3.log
dpkg -s dataplaneapi | grep -E '^(Status|Version)'; haproxy -v | head -1"
run "route D: after route A (dpkg left half-configured): can apt still run?" "$PREP
dpkg -i /root/dp.deb >/dev/null 2>&1; echo \"dpkg -i exit=\$?\"
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq haproxy >/dev/null 2>&1; echo \"apt install haproxy after failed dpkg exit=\$?\"
apt-get install -f -y -qq >/dev/null 2>&1; echo \"apt-get install -f exit=\$?\"; dpkg -s dataplaneapi | grep -E '^Status'"
echo "saved $OUT ($(wc -l < "$OUT") lines)"
mkdir -p "$FIX_DIR/package/files"
dpkg-deb -e "$DEB" "$RUN_DIR/pkg-control" 2>/dev/null || true
dpkg-deb -x "$DEB" "$RUN_DIR/pkg-tree"
cp "$RUN_DIR/pkg-tree/etc/dataplaneapi/dataplaneapi.yml" "$FIX_DIR/package/files/dataplaneapi.yml.package-default"
cp "$RUN_DIR/pkg-tree/etc/systemd/system/dataplaneapi.service" "$FIX_DIR/package/files/dataplaneapi.service.package"
cp "$RUN_DIR/pkg-tree/etc/default/dataplaneapi" "$FIX_DIR/package/files/default-dataplaneapi.package"
cp "$RUN_DIR/pkg-control/postinst" "$FIX_DIR/package/files/postinst.package" 2>/dev/null || true
cp "$RUN_DIR/pkg-control/prerm" "$FIX_DIR/package/files/prerm.package" 2>/dev/null || true
cp "$RUN_DIR/pkg-control/postrm" "$FIX_DIR/package/files/postrm.package" 2>/dev/null || true
echo "package files saved"
