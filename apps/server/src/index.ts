import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpStaticServer } from "effect/http";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { token } from "./util.ts";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4318);
const dbPath = process.env.DATABASE_PATH ?? join(here, "..", "pulso.db");
let adminToken = process.env.ADMIN_TOKEN;
if (!adminToken) {
  if (process.env.NODE_ENV === "production") throw new Error("Missing ADMIN_TOKEN");
  adminToken = token("adm_");
  console.warn(`⚠️  ADMIN_TOKEN is unset. Using a temporary token for this run:\n   ${adminToken}`);
}

const db = openDb(dbPath);
const app = createApp(db, { adminToken, publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}` });

// Serve the built dashboard (apps/dashboard/dist) from the same origin, with SPA fallback.
const dashboard = join(here, "..", "..", "dashboard", "dist");
const routes = existsSync(join(dashboard, "index.html"))
  ? Layer.mergeAll(app.layer, HttpStaticServer.layer({ root: dashboard, spa: true }))
  : app.layer;

const ready = Layer.effectDiscard(Effect.log(`Pulso running at http://localhost:${port}  (db: ${dbPath})`));

HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.merge(ready),
  Layer.provide(NodeHttpServer.layer(createServer, { port })),
  Layer.launch,
  NodeRuntime.runMain,
);
