# Trial ACME client: acme-client (see package.json) plus Pebble's test root for TLS to the test CA.
FROM ghcr.io/letsencrypt/pebble:latest AS pebble
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=pebble /test/certs/pebble.minica.pem /usr/local/share/pebble-minica.pem
COPY issue.mjs ./issue.mjs
ENV NODE_EXTRA_CA_CERTS=/run/lbtrial/ca-bundle.pem
CMD ["sleep", "infinity"]
