# HTTP-01 answerer for the ACME harness (server.js). Stands in for a load balancer node.
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
WORKDIR /app
COPY server.js /app/server.js
EXPOSE 80 8080
CMD ["node", "/app/server.js"]
