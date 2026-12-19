import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpStaticServer } from "effect/http";
import { resolveAdminToken } from "./admin-token.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { token } from "./util.ts";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4318);
const dbPath = process.env.DATABASE_PATH ?? join(here, "..", "pulso.db");
const { token: adminToken, source: adminTokenSource } = resolveAdminToken({
  env: process.env,
  readFile: (path) => readFileSync(path, "utf8"),
  generate: () => token("adm_"),
});
if (adminTokenSource === "temporary") {
  console.warn(`⚠️  ADMIN_TOKEN is unset. Using a temporary token for this run:\n   ${adminToken}`);
}

const db = openDb(dbPath);
const app = createApp(db, {
  adminToken,
  adminTokenSource,
  trustProxy: ["1", "true"].includes(process.env.TRUST_PROXY ?? ""),
  publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}`,
});

// Serve the built dashboard (apps/dashboard/dist) from the same origin, with SPA fallback.
const dashboard = join(here, "..", "..", "dashboard", "dist");
const routes = existsSync(join(dashboard, "index.html"))
  ? Layer.mergeAll(app.layer, HttpStaticServer.layer({ root: dashboard, spa: true }))
  : app.layer;

const ready = Layer.effectDiscard(Effect.log(`Pulso running at http://localhost:${port}  (db: ${dbPath})`));

// Apply each app's retention periods and the audit log's at start and then every hour.
const retention = Layer.effectDiscard(
  Effect.sync(() => {
    app.privacy.sweep();
    app.audit.prune();
  }).pipe(
    Effect.catchCause((cause) => Effect.logError("Retention sweep failed", cause)),
    Effect.andThen(Effect.sleep("1 hour")),
    Effect.forever,
    Effect.forkScoped,
  ),
);

HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.merge(ready),
  Layer.merge(retention),
  Layer.provide(BunHttpServer.layer({ port })),
  Layer.launch,
  BunRuntime.runMain,
);
