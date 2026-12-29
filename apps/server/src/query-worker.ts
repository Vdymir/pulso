// Worker thread for heavy dashboard queries. See queries.ts.
import { createApp } from "./app.ts";
import { openReadOnly } from "./db.ts";
import type { QueryJob, QueryResult } from "./queries.ts";
import { token } from "./util.ts";

declare const self: Worker;

let app: ReturnType<typeof createApp> | undefined;

self.onmessage = async (event: MessageEvent<QueryJob>) => {
  const { options, request } = event.data;
  let result: QueryResult;
  try {
    // Requests arrive already authenticated, so the token is never used here.
    app ??= createApp(openReadOnly(options.dbPath), {
      adminToken: token("adm_"),
      publicUrl: options.publicUrl,
      ...(options.telemetryPath ? { telemetry: { path: options.telemetryPath } } : {}),
      ...(options.otaDir ? { otaDir: options.otaDir } : {}),
      ...(options.monitorHistoryDays ? { monitorHistoryDays: options.monitorHistoryDays } : {}),
      ...(options.backend ? { backend: options.backend } : {}),
      ...(options.backendLogs ? { backendLogs: options.backendLogs } : {}),
      readOnly: true,
    });
    result = { ok: true, response: await app.answer(request) };
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(result);
};
