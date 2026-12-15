# Trial ACME client: acme-client (see package.json) plus Pebble's test root for TLS to the test CA.
FROM ghcr.io/letsencrypt/pebble:latest@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef AS pebble
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=pebble /test/certs/pebble.minica.pem /usr/local/share/pebble-minica.pem
COPY issue.mjs ./issue.mjs
ENV NODE_EXTRA_CA_CERTS=/run/lbtrial/ca-bundle.pem
CMD ["sleep", "infinity"]
