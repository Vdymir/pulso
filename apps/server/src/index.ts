import { fileURLToPath } from "node:url";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Console, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { resolveAdminToken } from "./admin-token.ts";
import { parseDestinations } from "./alerts.ts";
import { createApp } from "./app.ts";
import { parseBackendConfig, parseLogConfig } from "./backend-limits.ts";
import { createBackups, lostFiles, lostTelemetry, parseBackupConfig } from "./backup.ts";
import { dashboardLayer } from "./dashboard.ts";
import { databasePath, openDb } from "./db.ts";
import { createDisk, parseReserve } from "./disk.ts";
import { parseIngestLimit } from "./ingest-limits.ts";
import { createDestinations } from "./monitor-address.ts";
import { parseHistoryDays } from "./monitor-history.ts";
import { describeToolchain, resolveToolchain } from "./native.ts";
import { otaDirectory } from "./ota-files.ts";
import { createQueryPool } from "./queries.ts";
import { TELEMETRY_ADVICE, telemetryPath } from "./telemetry-file.ts";
import { noticeLostTelemetry } from "./telemetry-lost.ts";
import { hasOldTelemetry } from "./telemetry-move.ts";
import { createThreadWriter } from "./telemetry-writer.ts";
import { nowMillis, token } from "./util.ts";

const port = Number(process.env.PORT ?? 4318);
const dbPath = databasePath(process.env);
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

// Outbound alert destinations hold webhook URLs and API keys, so they come only from the server's environment.
const destinationsFile = process.env.PULSO_ALERT_DESTINATIONS_FILE?.trim();
if (destinationsFile && process.env.PULSO_ALERT_DESTINATIONS) {
  throw new Error("Set PULSO_ALERT_DESTINATIONS or PULSO_ALERT_DESTINATIONS_FILE, not both");
}
const alertDestinations = parseDestinations(
  destinationsFile ? await Bun.file(destinationsFile).text() : process.env.PULSO_ALERT_DESTINATIONS,
);

// Native symbolication uses R8 retrace and llvm-symbolizer or atos when the server can run them.
const toolchain = resolveToolchain(process.env);
const tools = describeToolchain(toolchain);
Effect.runSync(
  Effect.log(
    `Native symbolication: R8 retrace ${tools.retrace ? "available" : "not found"}, Apple symbolizer ${tools.symbolizer ?? "not found"}`,
  ),
);

// Monitors send requests to the addresses that app managers choose. Only whoever runs the server can open a private one.
const monitorSwitch = process.env.PULSO_MONITORS?.trim().toLowerCase() || "on";
if (!["on", "off"].includes(monitorSwitch)) throw new Error("PULSO_MONITORS must be on or off");
const monitors = { enabled: monitorSwitch === "on", allow: process.env.PULSO_MONITOR_ALLOW ?? "" };
// A typo must stop the server here, with its own message.
createDestinations(monitors.allow);
const monitorHistoryDays = parseHistoryDays(process.env.PULSO_MONITOR_HISTORY_DAYS);

// Backends only send spans and logs with a credential that somebody created for that, so nothing arrives until then.
const backend = parseBackendConfig(process.env);
const backendLogs = parseLogConfig(process.env);

const backupConfig = parseBackupConfig(process.env);
const otaDir = otaDirectory(process.env, dbPath);
const telemetryFile = telemetryPath(process.env, dbPath);
const backups = createBackups(dbPath, backupConfig, { otaDir, telemetryFile });

const publicUrl = process.env.PUBLIC_URL ?? `http://localhost:${port}`;
const db = openDb(dbPath);

// What backends send goes to its own file, which a thread of its own writes (telemetry-writer.ts).
const reserveBytes = parseReserve(process.env.PULSO_DISK_RESERVE_MB);
if (noticeLostTelemetry(db, telemetryFile, nowMillis()))
  Effect.runSync(
    Effect.logWarning(`The telemetry of the backends was in ${telemetryFile}, which is not there. A new file begins`),
  );
const oldTelemetry = hasOldTelemetry(db);
const disk = createDisk({ database: dbPath, telemetry: telemetryFile, reserveBytes, now: nowMillis });
const writer = createThreadWriter({ dbPath, path: telemetryFile, backend, backendLogs, reserveBytes });
if (oldTelemetry)
  Effect.runSync(
    Effect.log(
      `Moving the spans and logs of the backends to ${telemetryFile}. Pulso works meanwhile, and goes on with it if it stops`,
    ),
  );

const app = createApp(db, {
  queries: createQueryPool({ dbPath, telemetryPath: telemetryFile, publicUrl, otaDir, monitorHistoryDays, backend, backendLogs }),
  toolchain,
  ...(process.env.PULSO_SYMBOL_CACHE_DIR?.trim() ? { symbolCacheDir: process.env.PULSO_SYMBOL_CACHE_DIR.trim() } : {}),
  otaDir,
  adminToken,
  adminTokenSource,
  trustProxy: ["1", "true"].includes(process.env.TRUST_PROXY ?? ""),
  publicUrl,
  alertDestinations,
  monitors,
  monitorHistoryDays,
  backend,
  backendLogs,
  telemetry: { path: telemetryFile, writer },
  disk,
  backupStatus: backups.status,
  ingestLimit: parseIngestLimit(process.env.PULSO_INGEST_LIMIT),
});

const dashboard = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));
const routes = (await Bun.file(`${dashboard}/index.html`).exists())
  ? Layer.mergeAll(app.layer, dashboardLayer(dashboard))
  : app.layer;

const ready = Layer.effectDiscard(
  Effect.log(`Pulso running at http://localhost:${port}  (db: ${dbPath}, telemetry: ${telemetryFile})`),
);

// Apply each app's retention periods and the audit log's at start and then every hour.
const retention = Layer.effectDiscard(
  Effect.suspend(() => app.privacy.sweep()).pipe(
    Effect.andThen(
      Effect.sync(() => {
        app.audit.prune();
        app.alerts.prune();
        app.noteStorage();
      }),
    ),
    Effect.catchCause((cause) => Effect.logError("Retention sweep failed", cause)),
    Effect.andThen(app.pruneTelemetry),
    Effect.catchTag("TelemetryUnavailable", ({ problem }) => Effect.logWarning(TELEMETRY_ADVICE[problem])),
    Effect.catchCause((cause) => Effect.logError("Sweep of the backend telemetry failed", cause)),
    Effect.andThen(app.pruneMonitors),
    Effect.catchCause((cause) => Effect.logError("Monitor history sweep failed", cause)),
    Effect.andThen(Effect.sleep("1 hour")),
    Effect.forever,
    Effect.forkScoped,
  ),
);

// Finish the erasures that a stop of the server, or a telemetry file that was not there, left in the middle.
const erasures = Layer.effectDiscard(
  Effect.suspend(() => app.erasures?.resume ?? Effect.succeed(0)).pipe(
    Effect.andThen((finished) => (finished > 0 ? Effect.log(`Erasures finished: ${finished}`) : Effect.void)),
    Effect.catchCause((cause) => Effect.logError("An erasure did not finish", cause)),
    Effect.andThen(Effect.sleep("10 minutes")),
    Effect.forever,
    Effect.forkScoped,
  ),
);

// Check crash-free thresholds, queue a due digest, tell what happened to the monitored services and send pending alerts
// every 30 seconds. Retries wait in the outbox. What fails to compute is logged without holding back the rest.
const digests = Effect.sync(() => app.digests.tick()).pipe(Effect.catchCause((cause) => Effect.logError("Digest failed", cause)));
// Each task that finishes a round says so, for the probes that ask GET /health whether alerts and monitors go on.
app.background.expect("alerts", "service_alerts", ...(monitors.enabled ? (["monitors"] as const) : []));
const serviceAlerts = Effect.sync(() => {
  app.serviceAlerts.tick();
  app.background.beat("service_alerts");
}).pipe(Effect.catchCause((cause) => Effect.logError("Service alerts failed", cause)));
const probeAlerts = Effect.suspend(() => app.probeAlerts.tick()).pipe(
  Effect.catchCause((cause) => Effect.logError("Probe alerts failed", cause)),
);
const alerts = Layer.effectDiscard(
  digests.pipe(
    Effect.andThen(serviceAlerts),
    Effect.andThen(probeAlerts),
    Effect.andThen(
      Effect.suspend(() => {
        app.alerts.evaluate();
        return app.alerts.dispatch();
      }),
    ),
    Effect.andThen(Effect.sync(() => app.background.beat("alerts"))),
    Effect.catchCause((cause) => Effect.logError("Alert dispatch failed", cause)),
    Effect.andThen(Effect.sleep("30 seconds")),
    Effect.forever,
    Effect.forkScoped,
  ),
);

// Ask what to do with the updates that are being rolled out, once per check. Apart from the alerts above, which must
// not wait for a slow report. First the policies, which pause a rollout only where somebody approved it, so that the
// notifications tell what is already done.
const automation = Effect.suspend(() => app.otaAutomation.tick()).pipe(
  Effect.catchCause((cause) => Effect.logError("Rollout policy failed", cause)),
);
const releases = Layer.effectDiscard(
  automation.pipe(
    Effect.andThen(Effect.suspend(() => app.releaseAlerts.tick())),
    Effect.catchCause((cause) => Effect.logError("Release recommendation failed", cause)),
    Effect.andThen(Effect.sleep("1 minute")),
    Effect.forever,
    Effect.forkScoped,
  ),
);
if (alertDestinations.length > 0) {
  Effect.runSync(Effect.log(`Outbound alerts: ${alertDestinations.map((d) => `${d.id} (${d.type})`).join(", ")}`));
}

// Back the database up when the newest copy is older than the interval. The directory remembers it across restarts.
const backupSchedule = Layer.effectDiscard(
  Effect.promise(() => backups.tick()).pipe(
    Effect.andThen((result) => {
      if (!result) return Effect.void;
      if (!result.ok) return Effect.logError(`Backup failed: ${result.message}`);
      const removed = result.removed.length > 0 ? `, ${result.removed.length} old removed` : "";
      const { path, bytes, ota, telemetry } = result.file;
      const files = ota.files > 0 ? `, ${ota.copied} of ${ota.files} OTA files copied` : "";
      const created = Effect.log(`Backup created: ${path} (${bytes} bytes${files}${removed})`);
      const lost = [
        ...(ota.missing > 0 ? [lostFiles(ota.missing)] : []),
        ...(telemetry?.problem ? [lostTelemetry(telemetry.problem)] : []),
      ];
      return lost.length > 0 ? Effect.andThen(created, Effect.logWarning(`Backup incomplete: ${lost.join(". ")}`)) : created;
    }),
    Effect.catchCause((cause) => Effect.logError("Backup failed", cause)),
    Effect.andThen(Effect.sleep("1 minute")),
    Effect.forever,
    Effect.forkScoped,
  ),
);
// Check the services that somebody asked to monitor. Each check runs apart, so a slow one holds back nothing else.
const monitorChecks = Layer.effectDiscard(Effect.forkScoped(app.monitorRunner.start));

if (backupConfig) {
  Effect.runSync(
    Effect.log(`Backups: every ${backupConfig.intervalMs / 3_600_000} h in ${backupConfig.dir}, keeping ${backupConfig.keep}`),
  );
}

HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }).pipe(
  Layer.merge(ready),
  Layer.merge(retention),
  Layer.merge(erasures),
  Layer.merge(alerts),
  Layer.merge(releases),
  Layer.merge(monitors.enabled ? monitorChecks : Layer.empty),
  Layer.merge(backupConfig ? backupSchedule : Layer.empty),
  Layer.provide(BunHttpServer.layer({ port })),
  Layer.launch,
  BunRuntime.runMain,
);
