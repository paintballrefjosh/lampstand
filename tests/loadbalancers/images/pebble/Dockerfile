# Let's Encrypt test CA. Only the config differs from upstream: HTTP-01 goes to port 80 of the
# address DNS returns, which is where the HAProxy nodes listen.
FROM ghcr.io/letsencrypt/pebble:latest
COPY pebble-config.json /test/config/pebble-config.json
