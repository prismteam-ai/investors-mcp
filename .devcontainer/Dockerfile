ARG VARIANT=22-bullseye
FROM mcr.microsoft.com/devcontainers/javascript-node:${VARIANT}

# Keep the image minimal while ensuring git and TLS certs are available.
RUN apt-get update \
    && export DEBIAN_FRONTEND=noninteractive \
    && apt-get -y install --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
