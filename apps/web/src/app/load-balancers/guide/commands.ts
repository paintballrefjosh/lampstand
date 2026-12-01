/**
 * The setup commands of the load balancer guide (docs/load-balancers.md, section 3.1). The guide page and that section show
 * these same texts. Every block was run in a throwaway Ubuntu 26.04 container (no systemd) unless its guide step says it has
 * not been tested on a real server. Addresses are documentation examples (192.0.2.0/24): change them.
 */

export const DPAPI_VERSION = "3.2.21";

/** Step 1: HAProxy from Ubuntu. It must be installed before the Data Plane API package. */
export const HAPROXY_INSTALL = `sudo apt update
sudo apt install -y haproxy
haproxy -v
# the run directory /run/haproxy (the admin and master sockets live there); tmpfiles also creates it at every boot
sudo systemd-tmpfiles --create /usr/lib/tmpfiles.d/haproxy.conf`;

/** Step 2a: download, check the SHA-256 against the release's own checksum file, and install only if it matches. */
export const DPAPI_INSTALL = `V=${DPAPI_VERSION}
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/dataplaneapi_\${V}_linux_amd64.deb"
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/checksums.txt"
grep " dataplaneapi_\${V}_linux_amd64.deb" checksums.txt | sha256sum -c - && sudo apt install -y ./dataplaneapi_\${V}_linux_amd64.deb
dataplaneapi --version`;

/** Step 2b: only if dpkg was run before HAProxy was installed. */
export const DPAPI_RECOVER = `sudo apt install -f
haproxy -v`;

/** Step 2c: this node's address, then the API's own TLS certificate. Lampstand pins the fingerprint printed last. */
export const DPAPI_CERTIFICATE = `NODE_ADDR=192.0.2.11                 # this node's own address, not the virtual IP
sudo mkdir -p /etc/dataplaneapi/tls
sudo openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \\
  -subj "/CN=$(hostname)" -addext "subjectAltName=DNS:$(hostname),IP:$NODE_ADDR" \\
  -keyout /etc/dataplaneapi/tls/server.key -out /etc/dataplaneapi/tls/server.pem
sudo chmod 600 /etc/dataplaneapi/tls/server.key
openssl x509 -in /etc/dataplaneapi/tls/server.pem -noout -fingerprint -sha256 | cut -d= -f2`;

/**
 * Step 2d: the API password (generated, shown once, typed into Lampstand) and its hash for haproxy.cfg. The two lines are
 * ADDED to the existing file; the original is copied first. master-worker goes in the global section.
 */
export const HAPROXY_CONFIG = `PW=$(openssl rand -hex 24)
echo "$PW"                                  # enter this in Lampstand as the node's password, and keep it
HASH=$(printf '%s' "$PW" | openssl passwd -6 -stdin)
sudo cp -a /etc/haproxy/haproxy.cfg /etc/haproxy/haproxy.cfg.orig
grep -q '^    master-worker$' /etc/haproxy/haproxy.cfg || sudo sed -i '/^global$/a\\    master-worker' /etc/haproxy/haproxy.cfg
sudo tee -a /etc/haproxy/haproxy.cfg >/dev/null <<EOF

userlist dataplaneapi
    user admin password $HASH
EOF
unset PW HASH
sudo haproxy -c -f /etc/haproxy/haproxy.cfg`;

/**
 * Step 2e: the master socket. The packaged unit already passes -S /run/haproxy-master.sock through EXTRAOPTS; the last line
 * of /etc/default/haproxy wins, so the Data Plane API finds the socket at the path in its configuration.
 */
export const HAPROXY_MASTER_SOCKET = `echo 'EXTRAOPTS="-S /run/haproxy/master.sock"' | sudo tee -a /etc/default/haproxy >/dev/null`;

/** Step 2f: storage folders for maps, certificates and transactions, and a default certificate for the HTTPS bind. */
export const STORAGE_AND_DEFAULT_CERT = `sudo mkdir -p /etc/haproxy/maps /etc/haproxy/ssl /etc/haproxy/general /etc/haproxy/spoe /etc/haproxy/dataplane \\
  /var/lib/dataplaneapi/transactions /var/lib/dataplaneapi/backups
sudo sh -c 'umask 077; cd /root && openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=lampstand-default" -keyout default.key -out default.crt && cat default.crt default.key > /etc/haproxy/ssl/default.pem && rm -f default.key default.crt'`;

/** Step 2g: the Data Plane API configuration. It replaces the package's default file (HTTPS only, the userlist above). */
export const DPAPI_CONFIG = `sudo tee /etc/dataplaneapi/dataplaneapi.yml >/dev/null <<'EOF'
# HAProxy Data Plane API. HTTPS only: there is no plain HTTP listener.
# Basic auth comes from the userlist "dataplaneapi" in /etc/haproxy/haproxy.cfg.
dataplaneapi:
  host: 0.0.0.0
  scheme:
    - https
  tls:
    tls_host: 0.0.0.0
    tls_port: 5555
    tls_certificate: /etc/dataplaneapi/tls/server.pem
    tls_key: /etc/dataplaneapi/tls/server.key
  userlist:
    userlist: dataplaneapi
  resources:
    maps_dir: /etc/haproxy/maps
    ssl_certs_dir: /etc/haproxy/ssl
    general_storage_dir: /etc/haproxy/general
    spoe_dir: /etc/haproxy/spoe
    dataplane_storage_dir: /etc/haproxy/dataplane
    # Runtime map entries are copied into their map files every 5 seconds, so they survive a reload.
    update_map_files: true
    update_map_files_period: 5
  transaction:
    transaction_dir: /var/lib/dataplaneapi/transactions
    backups_dir: /var/lib/dataplaneapi/backups
    backups_number: 10
    max_open_transactions: 20
haproxy:
  config_file: /etc/haproxy/haproxy.cfg
  haproxy_bin: /usr/sbin/haproxy
  # The API talks to HAProxy through the master socket (set in /etc/default/haproxy).
  master_worker_mode: true
  master_runtime: /run/haproxy/master.sock
  reload:
    reload_strategy: custom
    # Not used in master-worker mode (tested): the API reloads through the master socket.
    reload_cmd: "kill -s USR2 $(cat /run/haproxy.pid)"
    restart_cmd: "kill -s USR2 $(cat /run/haproxy.pid)"
    # GET /v3/health runs this script (no shell). It must exit 0 while HAProxy answers.
    status_cmd: /usr/local/bin/chk_haproxy.sh
    reload_delay: 1
    reload_retention: 1
log_targets:
  - log_to: stdout
    log_level: info
    log_types:
      - access
      - app
EOF`;

/**
 * Step 2h: the health and VRRP check. It asks worker 1 through the MASTER socket: the master answers "show info" only with a
 * refusal, so the command is "@1 show info". Exit 0 while HAProxy serves; keepalived and the API both use it.
 */
export const CHECK_SCRIPT = `sudo tee /usr/local/bin/chk_haproxy.sh >/dev/null <<'EOF'
#!/bin/sh
# Exit 0 while worker 1 answers, asked through the master socket (a plain command on the master is refused).
printf '@1 show info\\n' | socat -t 2 - UNIX-CONNECT:/run/haproxy/master.sock 2>/dev/null | grep -q '^Version:'
EOF
sudo chmod 0755 /usr/local/bin/chk_haproxy.sh
sudo apt install -y socat`;

/** Step 2i: start HAProxy, then the Data Plane API, then ask the API. curl asks for the API password (it is not echoed). */
export const START_AND_TEST = `sudo systemctl restart haproxy
# the check script prints nothing itself: this line reports its result
sudo /usr/local/bin/chk_haproxy.sh && echo "OK: HAProxy answers on its master socket" || echo "FAILED: no answer on the master socket (see step 2d)"
sudo systemctl enable --now dataplaneapi
curl -sS -u admin --cacert /etc/dataplaneapi/tls/server.pem https://$NODE_ADDR:5555/v3/info
curl -sS -u admin --cacert /etc/dataplaneapi/tls/server.pem https://$NODE_ADDR:5555/v3/health
# the fingerprint Lampstand asks you to compare (the same value as step 2c)
openssl x509 -in /etc/dataplaneapi/tls/server.pem -noout -fingerprint -sha256 | cut -d= -f2`;

/** Step 3: the firewall (ufw). Keep SSH open before enabling it. Add one rule per Lampstand host and per other node. */
export const UFW = `sudo ufw allow 22/tcp                                  # SSH: use your own port
sudo ufw allow from 192.0.2.50 to any port 5555 proto tcp  # a Lampstand host (repeat for each)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow from 192.0.2.12 proto vrrp                  # the other node (repeat for each peer)
sudo ufw enable
sudo ufw status verbose`;

/** Step 4: keepalived. Installs and writes the MASTER configuration; the BACKUP one is the next block. */
export const KEEPALIVED_INSTALL = `sudo apt install -y keepalived socat`;

export const KEEPALIVED_MASTER = `sudo tee /etc/keepalived/keepalived.conf >/dev/null <<'EOF'
global_defs {
    router_id LAMPSTAND_LB
    enable_script_security
    script_user root
}

vrrp_script chk_haproxy {
    script "/usr/local/bin/chk_haproxy.sh"
    interval 2
    fall 2
    rise 2
    weight -60
}

vrrp_instance VI_1 {
    state MASTER
    interface eth0                 # the interface with the node's address (ip -brief address)
    virtual_router_id 51           # must match on every node of the cluster
    priority 150                   # the BACKUP has a lower number
    advert_int 1
    authentication {
        auth_type PASS
        auth_pass CHANGEME         # 8 characters at most; the same on every node; replace it
    }
    virtual_ipaddress {
        192.0.2.10/24              # the cluster's virtual IP
    }
    track_script {
        chk_haproxy
    }
}
EOF
sudo keepalived -t -f /etc/keepalived/keepalived.conf && echo "configuration ok"`;

export const KEEPALIVED_BACKUP = `sudo tee /etc/keepalived/keepalived.conf >/dev/null <<'EOF'
global_defs {
    router_id LAMPSTAND_LB
    enable_script_security
    script_user root
}

vrrp_script chk_haproxy {
    script "/usr/local/bin/chk_haproxy.sh"
    interval 2
    fall 2
    rise 2
    weight -60
}

vrrp_instance VI_1 {
    state BACKUP
    interface eth0                 # the interface with the node's address (ip -brief address)
    virtual_router_id 51           # must match on every node of the cluster
    priority 100                   # lower than the MASTER's 150
    advert_int 1
    authentication {
        auth_type PASS
        auth_pass CHANGEME         # the same as on the MASTER
    }
    virtual_ipaddress {
        192.0.2.10/24              # the same virtual IP as on the MASTER
    }
    track_script {
        chk_haproxy
    }
}
EOF
sudo keepalived -t -f /etc/keepalived/keepalived.conf && echo "configuration ok"`;

/** Step 4 (continued): start keepalived and see which node holds the virtual IP. Only needed if frontends bind it on a node that does not hold it. */
export const KEEPALIVED_START = `# only if frontends bind the virtual IP on a node that does not hold it:
echo 'net.ipv4.ip_nonlocal_bind = 1' | sudo tee /etc/sysctl.d/90-lampstand-vrrp.conf && sudo sysctl --system
sudo systemctl enable --now keepalived
ip -brief address show dev eth0      # the virtual IP appears on the MASTER only`;

/** Step 5: failover. Run the first two lines on the MASTER, the rest on the BACKUP. */
export const FAILOVER_TEST = `# on the MASTER: stop HAProxy
sudo systemctl stop haproxy
# on the BACKUP: the virtual IP appears (about 7 seconds in the containers)
ip -brief address show dev eth0
# on the MASTER: start HAProxy again; the virtual IP moves back (about 3 seconds in the containers)
sudo systemctl start haproxy`;

/** Before the first change Lampstand makes: a copy of the file the API will rewrite (comments are not kept). */
export const BACKUP_BEFORE_FIRST_CHANGE = `sudo cp -a /etc/haproxy/haproxy.cfg /root/haproxy.cfg.before-lampstand
sudo cp -a /etc/dataplaneapi/dataplaneapi.yml /root/dataplaneapi.yml.before-lampstand`;

/** Upgrading the Data Plane API: the same checksum and install steps as step 2a, then a restart. */
export const UPGRADE_API = `V=3.2.x                                    # the newest 3.2 release: see the releases page
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/dataplaneapi_\${V}_linux_amd64.deb"
curl -fsSLO "https://github.com/haproxytech/dataplaneapi/releases/download/v$V/checksums.txt"
grep " dataplaneapi_\${V}_linux_amd64.deb" checksums.txt | sha256sum -c - && sudo apt install -y ./dataplaneapi_\${V}_linux_amd64.deb
# apt asks about /etc/dataplaneapi/dataplaneapi.yml: answer N to keep your file
sudo systemctl restart dataplaneapi`;
