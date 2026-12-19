# Single image: API and dashboard on one port. Data lives in /data (mount a volume).
FROM oven/bun:1.5@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile && bun run --filter @vdymirlabs/pulso-dashboard build

FROM oven/bun:1.5-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
WORKDIR /app
COPY --from=build /app/package.json /app/bun.lock ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/dashboard/package.json ./apps/dashboard/package.json
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
RUN rm -rf node_modules packages/*/node_modules apps/*/node_modules \
  && bun install --production --frozen-lockfile --filter @vdymirlabs/pulso-server
ENV NODE_ENV=production PORT=4318 DATABASE_PATH=/data/pulso.db
RUN mkdir -p /data && chown bun:bun /data && chmod 700 /data
USER bun
VOLUME /data
EXPOSE 4318
CMD ["bun", "apps/server/src/index.ts"]
