# One HAProxy node: Ubuntu 26.04, HAProxy from apt (3.2 LTS), HAProxy Data Plane API 3.2.x from the
# GitHub .deb, verified against the pinned SHA-256 (from the release's checksums.txt) before dpkg.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

ARG DPAPI_VERSION=3.2.21
ARG DPAPI_DEB_SHA256=bc53be970565567d195444f0d118d1d906a622b4890ada3a57148e6338690c25

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends haproxy keepalived socat openssl ca-certificates curl procps iproute2 \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/dataplaneapi.deb \
      "https://github.com/haproxytech/dataplaneapi/releases/download/v${DPAPI_VERSION}/dataplaneapi_${DPAPI_VERSION}_linux_amd64.deb" \
 && echo "${DPAPI_DEB_SHA256}  /tmp/dataplaneapi.deb" | sha256sum -c - \
 && dpkg -i /tmp/dataplaneapi.deb \
 && rm -f /tmp/dataplaneapi.deb \
 && dataplaneapi --version

# Our configuration (the package's own file is replaced; the package's unit is not used in the container).
COPY dataplaneapi.yml /etc/dataplaneapi/dataplaneapi.yml
COPY haproxy.cfg /etc/haproxy/haproxy.cfg
COPY keepalived.conf.tmpl /etc/keepalived/keepalived.conf.tmpl
COPY chk_haproxy.sh /usr/local/bin/chk_haproxy.sh
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/chk_haproxy.sh /usr/local/bin/entrypoint.sh \
 && mkdir -p /etc/haproxy/maps /etc/haproxy/ssl /etc/haproxy/general /etc/haproxy/spoe /etc/haproxy/dataplane \
             /var/lib/dataplaneapi/transactions /var/lib/dataplaneapi/backups /run/haproxy

EXPOSE 5555 80 443
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
