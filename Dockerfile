# Imagen única: API + dashboard en el mismo puerto. Datos en /data (monta un volumen).
FROM node:26-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @pulso/dashboard build

FROM node:26-slim
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/sdk/package.json packages/sdk/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/server ./apps/server
RUN pnpm install --prod --frozen-lockfile --filter @pulso/server
COPY --from=build /app/apps/dashboard/dist ./apps/dashboard/dist
ENV NODE_ENV=production PORT=4318 DATABASE_PATH=/data/pulso.db
VOLUME /data
EXPOSE 4318
CMD ["node", "apps/server/src/index.ts"]
