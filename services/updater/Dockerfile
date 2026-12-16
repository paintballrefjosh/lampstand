# syntax=docker/dockerfile:1.6
# The updater (docs/upgrade-gui.md): the image the upgrade runner runs in, and later the supervisor. It holds what
# scripts/upgrade.sh and the scripts it calls expect from a host: bash, git, GNU tools and the Docker CLI with its plugins.
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
RUN apk add --no-cache bash git curl openssl coreutils findutils grep sed gawk util-linux-misc \
    docker-cli docker-cli-compose docker-cli-buildx
WORKDIR /updater
COPY runner.sh launch.sh ./
RUN chmod 755 runner.sh launch.sh
# Never set BUILD_ID here: scripts/build-id.sh takes it as an override, so everything the runner builds would carry it.
ARG BUILD_ID=dev
ENV UPDATER_BUILD_ID=$BUILD_ID
# The supervisor is not built yet: the service only exists so the image is built with the others.
CMD ["sleep", "infinity"]
