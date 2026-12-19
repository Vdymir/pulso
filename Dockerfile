# Single image: API and dashboard on one port. Data lives in /data (mount a volume).
FROM oven/bun:1.5 AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile && bun run --filter @pulso/dashboard build

FROM oven/bun:1.5-slim
WORKDIR /app
COPY --from=build /app/package.json /app/bun.lock ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/dashboard/package.json ./apps/dashboard/package.json
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
RUN rm -rf node_modules packages/*/node_modules apps/*/node_modules \
  && bun install --production --frozen-lockfile --filter @pulso/server
ENV NODE_ENV=production PORT=4318 DATABASE_PATH=/data/pulso.db
VOLUME /data
EXPOSE 4318
CMD ["bun", "apps/server/src/index.ts"]
