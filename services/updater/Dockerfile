# syntax=docker/dockerfile:1.6
# The updater (docs/upgrade-gui.md): the supervisor, and the image the upgrade runner runs in. It holds what
# scripts/upgrade.sh and the scripts it calls expect from a host: bash, git, GNU tools and the Docker CLI with its plugins.
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS base
RUN corepack enable
WORKDIR /app
ENV PNPM_HOME=/root/.local/share/pnpm
ENV PNPM_STORE_PATH=/root/.local/share/pnpm/store

FROM base AS build
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json ./
COPY patches patches
COPY services/updater/package.json services/updater/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @lampstand/updater --filter @lampstand/shared
COPY packages/shared packages/shared
RUN pnpm --filter @lampstand/shared build
COPY services/updater services/updater
RUN pnpm --filter @lampstand/updater build

FROM base AS runner
ENV NODE_ENV=production
RUN apk add --no-cache bash git curl openssl coreutils findutils grep sed gawk util-linux-misc \
    docker-cli docker-cli-compose docker-cli-buildx
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches patches
COPY services/updater/package.json services/updater/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile --filter @lampstand/updater --filter @lampstand/shared
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/services/updater/dist services/updater/dist
COPY services/updater/runner.sh services/updater/launch.sh /updater/
RUN chmod 755 /updater/runner.sh /updater/launch.sh
# Never set BUILD_ID here: scripts/build-id.sh takes it as an override, so everything the runner builds would carry it.
ARG BUILD_ID=dev
ENV UPDATER_BUILD_ID=$BUILD_ID
WORKDIR /app/services/updater
CMD ["node", "dist/main.js"]
