// Builds the logs that a backend sends, by hand, to also send what no SDK would. The clock is the one of otlp.ts.
import { anyValue, attributes, bytes, fixed64, hex, int, message, openWorld, SHOP, START, together, type Value } from "./otlp.ts";
import { afterEach } from "bun:test";
import {
  type BackendLogGroups,
  backendLogGroupsSchema,
  type BackendLogList,
  backendLogsSchema,
} from "../../src/backend-log-schemas.ts";
import { backendTelemetrySchema } from "../../src/backend-trace-schemas.ts";

export interface LogInput {
  /** Milliseconds from START. Null sends no time. */
  at?: number | null;
  /** When it was observed, in the same way. It is not sent by default. */
  observed?: number;
  severity?: number;
  level?: string;
  /** Null sends no body. */
  body?: Value | null;
  attributes?: Record<string, Value>;
  trace?: string | Uint8Array;
  span?: string;
  event?: string;
  extra?: Uint8Array[];
}
const nano = (ms: number) => BigInt(START + ms) * 1_000_000n;
export const map = (entries: Record<string, Value>) => message(6, ...attributes(1, entries));

export const log = (l: LogInput = {}) =>
  message(
    2,
    ...(l.at === null ? [] : [fixed64(1, nano(l.at ?? 0))]),
    ...(l.severity === 0 ? [] : [int(2, l.severity ?? 17)]),
    ...(l.level === undefined ? [] : [bytes(3, l.level)]),
    ...(l.body === null ? [] : [message(5, anyValue(l.body ?? "payment failed for order 4512"))]),
    ...attributes(6, l.attributes ?? {}),
    ...(l.trace === undefined ? [] : [bytes(9, typeof l.trace === "string" ? hex(l.trace) : l.trace)]),
    ...(l.span === undefined ? [] : [bytes(10, hex(l.span))]),
    ...(l.observed === undefined ? [] : [fixed64(11, nano(l.observed))]),
    ...(l.event === undefined ? [] : [bytes(12, l.event)]),
    ...(l.extra ?? []),
  );
export const logGroup = (all: Uint8Array[], resource: Record<string, Value> = SHOP, scope = "payments") =>
  message(1, message(1, ...attributes(1, resource)), message(2, message(1, bytes(1, scope)), ...all));
export const logs = (all: LogInput[], resource?: Record<string, Value>, scope?: string) =>
  logGroup(all.map(log), resource, scope);
export { together };

export const BOTH = ["traces", "logs"];
/** A server with an app and a credential that may write logs, for each test. */
export const logWorlds = () => {
  const open: ReturnType<typeof openWorld>[] = [];
  afterEach(() => {
    for (const { db } of open.splice(0)) db.close();
  });
  return async (
    over: Parameters<typeof openWorld>[0] = {},
    credential: Record<string, unknown> = {},
    db?: Parameters<typeof openWorld>[1],
  ) => {
    const w = openWorld(over, db);
    open.push(w);
    const { id, publicKey } = await w.newApp();
    const { secret, credential: made } = await w.newCredential(id, { signals: BOTH, ...credential });
    const base = `/api/apps/${id}`;
    const sendLogs = (body: Uint8Array | ReadableStream<Uint8Array>, options: Parameters<typeof w.send>[2] = {}, from = secret) =>
      w.send(from, body, { ...options, path: "/v1/logs" });
    /** Sends some that must all be stored or left out by their level. */
    const write = async (all: LogInput[], resource?: Record<string, Value>, scope?: string) => {
      const sent = await sendLogs(logs(all, resource, scope));
      if (sent.status !== 200 || sent.rejected !== null) throw new Error(`Not stored: ${sent.status} ${sent.message}`);
    };
    const query = (path: string, filters: Record<string, string | number>) =>
      w.api(
        `${base}/${path}?${new URLSearchParams(Object.entries(filters).map(([k, v]) => [k, String(v)] as [string, string]))}`,
      );
    const search = async (filters: Record<string, string | number> = {}): Promise<BackendLogList> =>
      backendLogsSchema.parse((await query("backend-logs", filters)).body);
    const groups = async (filters: Record<string, string | number> = {}): Promise<BackendLogGroups> =>
      backendLogGroupsSchema.parse((await query("backend-log-groups", filters)).body);
    const telemetry = async () => backendTelemetrySchema.parse((await w.api(`${base}/backend-telemetry`)).body).logs!;
    const stored = () =>
      w.telemetryDb
        .prepare(
          "SELECT l.*, g.text template, g.logger, g.event, g.error_type FROM backend_logs l JOIN backend_log_groups g ON g.id = l.group_id ORDER BY l.id",
        )
        .all() as Record<string, any>[];
    /** Everything that the tables of the logs have, to look for what must not be there. */
    const everything = () =>
      JSON.stringify(
        ["backend_logs", "backend_log_groups", "backend_log_sources", "backend_log_intake"].map((t) =>
          (t === "backend_log_intake" ? w.db : w.telemetryDb).prepare(`SELECT * FROM ${t}`).all(),
        ),
      );
    return Object.assign(w, {
      id,
      publicKey,
      secret,
      base,
      credentialId: made.id,
      sendLogs,
      write,
      query,
      search,
      groups,
      telemetry,
      stored,
      everything,
    });
  };
};
export type LogWorld = Awaited<ReturnType<ReturnType<typeof logWorlds>>>;
