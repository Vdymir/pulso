import type { Destination, Fetch } from "./alerts.ts";
import type { BackendConfig, LogConfig } from "./backend-limits.ts";
import type { BackupStatus } from "./backup.ts";
import type { RunnerOptions } from "./monitor-runner.ts";
import type { Toolchain } from "./native.ts";
import type { Disk } from "./disk.ts";
import type { QueryRunner } from "./queries.ts";
import type { TelemetryWriter } from "./telemetry-writer.ts";

export interface Config {
  adminToken: string;
  /** Public server URL, used to show the RevenueCat webhook URL and to mark session cookies Secure over HTTPS. */
  publicUrl: string;
  /** Clock for sessions, invites and tokens. Injected by tests. */
  now?: () => number;
  /** Milliseconds that never go back, for the work in the background. Injected by tests. */
  elapsed?: () => number;
  /** Where ADMIN_TOKEN came from, for the Security Center. */
  adminTokenSource?: "env" | "file" | "temporary";
  /**
   * Behind one reverse proxy that appends to X-Forwarded-For, take the client address from its last entry.
   * Leave it off when clients reach Pulso directly: they could forge the header.
   */
  trustProxy?: boolean;
  /** Outbound alert destinations from PULSO_ALERT_DESTINATIONS. Only their ID, name and type reach the API. */
  alertDestinations?: readonly Destination[];
  /** HTTP client for outbound alerts. Injected by tests so nothing is really sent. */
  alertFetch?: Fetch;
  /** Native symbolication tools (see native.ts resolveToolchain). Without them native stacks stay as sent. */
  toolchain?: Toolchain;
  /** Private directory for the debug files the tools read (PULSO_SYMBOL_CACHE_DIR). Defaults to a temporary one. */
  symbolCacheDir?: string;
  /** Directory of the published OTA assets (PULSO_OTA_DIR). Apps cannot use OTA updates without it. */
  otaDir?: string;
  /** Monitors of backend services. Without it they are on, and reach only public addresses. */
  monitors?: {
    /** False with PULSO_MONITORS=off. */
    enabled: boolean;
    /** Hosts and networks that are not public and may still be monitored (PULSO_MONITOR_ALLOW). */
    allow?: string;
    /** Replaces the network. Injected by tests. */
    inject?: Partial<Pick<RunnerOptions, "resolve" | "transport" | "inspect" | "hasNetwork" | "random">>;
  };
  /** Days of history that monitors keep (PULSO_MONITOR_HISTORY_DAYS). A year without it. */
  monitorHistoryDays?: number;
  /** What backends may send with OTLP (PULSO_TRACES and PULSO_TRACE_*). Without it, the defaults. */
  backend?: BackendConfig;
  /** The logs that they may send (PULSO_LOGS and PULSO_LOG_*). Without it, the defaults. */
  backendLogs?: LogConfig;
  /**
   * The file of the spans and logs of the backends, and who writes it. Without it they are in memory, and without a writer
   * this thread writes them.
   */
  telemetry?: { readonly path: string; readonly writer?: TelemetryWriter };
  /** The space on the disks. Without it nothing is refused for lack of space. */
  disk?: Disk;
  /** State of the scheduled backups, for the Security Center. Without it they count as off. */
  backupStatus?: () => BackupStatus;
  /** Events per minute for apps without their own limit (PULSO_INGEST_LIMIT). Null or missing means no limit. */
  ingestLimit?: number | null;
  /** Runs heavy routes on other threads (see queries.ts). Without it they run here, as in tests. */
  queries?: QueryRunner;
  /** Set in query workers, whose connection cannot write. */
  readOnly?: boolean;
}
