# Single image: API and dashboard on one port. Data lives in /data (mount a volume).
FROM oven/bun:1.5@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile && bun run --filter @vdymirlabs/pulso-dashboard build

FROM oven/bun:1.5-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS server
WORKDIR /app
COPY --from=build /app/package.json /app/bun.lock ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/dashboard/package.json ./apps/dashboard/package.json
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
RUN rm -rf node_modules packages/*/node_modules apps/*/node_modules \
  && bun install --production --frozen-lockfile --filter @vdymirlabs/pulso-server
# Links the published image to this repository. Releases add the version and the commit.
LABEL org.opencontainers.image.title="Pulso" \
  org.opencontainers.image.description="Self-hosted app analytics: API and dashboard" \
  org.opencontainers.image.source="https://github.com/Vdymir/pulso" \
  org.opencontainers.image.documentation="https://pulso.vdymirlabs.com/docs/deploy/" \
  org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production PORT=4318 DATABASE_PATH=/data/pulso.db
RUN mkdir -p /data && chown bun:bun /data && chmod 700 /data
USER bun
VOLUME /data
EXPOSE 4318
# Inherited by the native and default stages. The slim image has no curl, so bun makes the request.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "apps/server/src/index.ts"]

# Optional image with the native symbolication toolchain: llvm-symbolizer for dSYMs and the official R8
# release jar (checked against its SHA-256) for Android mappings. Build it with --target native or set
# PULSO_IMAGE_TARGET=native for Compose. It is larger, so the default image leaves native stacks as sent.
FROM server AS native
USER root
ARG R8_VERSION=9.6.3
ARG R8_SHA256=1b6a1ae2e088c7821256c71e1e5df7b0d0b1e4ed397bede779bfe116754895ac
RUN apt-get update \
  && apt-get install -y --no-install-recommends llvm default-jre-headless curl ca-certificates \
  && mkdir -p /opt/r8 \
  && curl -fsSL -o /opt/r8/r8.jar "https://dl.google.com/dl/android/maven2/com/android/tools/r8/${R8_VERSION}/r8-${R8_VERSION}.jar" \
  && echo "${R8_SHA256}  /opt/r8/r8.jar" | sha256sum -c - \
  && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
# Debug files are copied here for the tools; the data volume has room for large dSYMs, /tmp may not.
ENV PULSO_R8_JAR=/opt/r8/r8.jar PULSO_SYMBOL_CACHE_DIR=/data/.symbols
USER bun

# The default image stays without the toolchain.
FROM server
