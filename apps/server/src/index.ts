import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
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

// Dashboard compilado (apps/dashboard/dist) servido en la misma URL.
const dashboard = join(here, "..", "..", "dashboard", "dist");
if (existsSync(join(dashboard, "index.html"))) {
  app.use("/*", serveStatic({ root: dashboard }));
  // Se lee en cada petición: tras recompilar el panel no hay que reiniciar el servidor.
  app.get("*", (c) => c.html(readFileSync(join(dashboard, "index.html"), "utf8")));
}

serve({ fetch: app.fetch, port }, () => console.log(`Pulso running at http://localhost:${port}  (db: ${dbPath})`));
