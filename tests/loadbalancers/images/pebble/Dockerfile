# Let's Encrypt test CA. Only the config differs from upstream: HTTP-01 goes to port 80 of the
# address DNS returns, which is where the HAProxy nodes listen.
FROM ghcr.io/letsencrypt/pebble:latest@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef
COPY pebble-config.json /test/config/pebble-config.json
