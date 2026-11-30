# HTTP-01 answerer for the ACME harness (server.js). Stands in for a load balancer node.
FROM node:22-alpine
WORKDIR /app
COPY server.js /app/server.js
EXPOSE 80 8080
CMD ["node", "/app/server.js"]
