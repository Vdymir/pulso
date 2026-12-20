import { fileURLToPath } from "node:url";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Console, Effect, Layer } from "effect";
import { HttpRouter, HttpStaticServer } from "effect/http";
import { resolveAdminToken } from "./admin-token.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { token } from "./util.ts";

const port = Number(process.env.PORT ?? 4318);
const dbPath = process.env.DATABASE_PATH ?? fileURLToPath(new URL("../pulso.db", import.meta.url));
// Load the file asynchronously, keeping validation and sanitized errors in resolveAdminToken.
const tokenPath = process.env.ADMIN_TOKEN_FILE?.trim();
const readFile =
  tokenPath && !process.env.ADMIN_TOKEN
    ? await Bun.file(tokenPath)
        .text()
        .then(
          (contents) => () => contents,
          (error: unknown) => () => {
            throw error;
          },
        )
    : () => {
        throw new Error("No token file configured");
      };
const { token: adminToken, source: adminTokenSource } = resolveAdminToken({
  env: process.env,
  readFile,
  generate: () => token("adm_"),
});
if (adminTokenSource === "temporary") {
  Effect.runSync(Console.warn(`⚠️  ADMIN_TOKEN is unset. Using a temporary token for this run:\n   ${adminToken}`));
}

const db = openDb(dbPath);
const app = createApp(db, {
  adminToken,
  adminTokenSource,
  trustProxy: ["1", "true"].includes(process.env.TRUST_PROXY ?? ""),
  publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}`,
});

// Serve the built dashboard (apps/dashboard/dist) from the same origin, with SPA fallback.
const dashboard = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));
const routes = (await Bun.file(`${dashboard}/index.html`).exists())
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
