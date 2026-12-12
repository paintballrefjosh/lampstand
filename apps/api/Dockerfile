# syntax=docker/dockerfile:1.6
# 1.6 enables RUN --mount=type=cache so pnpm's content-addressed store survives
# across builds. Without it, every lockfile change re-downloads + re-extracts
# every dependency from scratch.

FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN corepack enable
WORKDIR /app
# Keep the pnpm store in a stable path so the build-time cache mount and the
# runner-stage prod install both target it.
ENV PNPM_HOME=/root/.local/share/pnpm
ENV PNPM_STORE_PATH=/root/.local/share/pnpm/store

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json ./
# pnpm patchedDependencies (see package.json) are applied at install time.
COPY patches patches
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# Production dependencies from the manifests alone. Nothing here reads the source, so this stage (and the
# 195 MB layer built from it) is rebuilt only when a package.json or the lockfile changes, never for a code
# edit. `pnpm deploy` collapses the workspace + transitive deps into a self-contained directory; @lampstand/shared
# lands in it as a package.json-only stub that the runner stage fills in with the built package.
FROM deps AS proddeps
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm deploy --filter @lampstand/api --prod /app/deploy

# The shared package is built in its own stage so an api-only edit does not recompile it.
FROM deps AS shared-build
COPY packages/shared packages/shared
RUN pnpm --filter @lampstand/shared build

FROM shared-build AS build
COPY apps/api apps/api
RUN pnpm --filter @lampstand/api build

FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app
# Layers run from the one that changes least to the one that changes most, and each holds one kind of thing, so
# a code edit rewrites only dist (a few MB) and a registry pull moves only that.
#   0. ffmpeg and yt-dlp for the livestream checks (docs/livestreams.md); they change only with this list
RUN apk add --no-cache ffmpeg python3
COPY apps/api/livestream-tools.txt /tmp/livestream-tools.txt
RUN python3 -m venv /opt/ytdlp \
  && /opt/ytdlp/bin/pip install --no-cache-dir --no-deps --require-hashes -r /tmp/livestream-tools.txt \
  && rm /tmp/livestream-tools.txt && /opt/ytdlp/bin/yt-dlp --version && ffmpeg -hide_banner -version | head -1
#   1. production dependencies (package.json + node_modules)
COPY --from=proddeps /app/deploy/package.json /app/package.json
COPY --from=proddeps /app/deploy/node_modules /app/node_modules
#   2. migrations, placed so the migrate script's `path.resolve(__dirname, "../../migrations")` still hits
#      the right directory (straight from the context: they do not depend on any build stage)
COPY apps/api/migrations /app/migrations
#      and the signage Pi agent, which the api packs into the bundle it installs on each Pi (agent-bundle.ts)
COPY services/signage-agent /app/signage-agent
#   3. the built @lampstand/shared, over the stub pnpm deploy left in node_modules (the directory name is what
#      pnpm derives from the workspace path; the check below fails the build if that ever stops being true)
COPY --from=shared-build /app/packages/shared/package.json /app/node_modules/.pnpm/@lampstand+shared@file+packages+shared/node_modules/@lampstand/shared/package.json
COPY --from=shared-build /app/packages/shared/dist /app/node_modules/.pnpm/@lampstand+shared@file+packages+shared/node_modules/@lampstand/shared/dist
RUN node -e "require.resolve('@lampstand/shared',{paths:['/app']});require.resolve('@lampstand/shared/db',{paths:['/app']})"
#   4. the api's own code
COPY --from=build /app/apps/api/dist /app/dist
# Declared last, after every RUN: the id changes with every commit, and an ARG invalidates the cache of each RUN
# that follows it. Shown as this node's version on the cluster heartbeat.
ARG BUILD_ID=dev
ENV BUILD_ID=$BUILD_ID
# Not root: the app writes nothing under /app, and the one thing that wants a privilege (the IPAM scanner's
# ping) gets it from the NET_RAW capability the compose files add, or from unprivileged ICMP sockets.
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
