// An app and its backends that sent spans of the same traces. The clock is fixed.
import { afterEach } from "bun:test";
import { type DistributedTrace, distributedTraceSchema } from "../../src/distributed-trace-schemas.ts";
import { HOUR, openWorld, request, SHOP, span, type SpanInput, START, type World } from "./otlp.ts";

export const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
/** Ids of spans of the app. The ones of the backends come from `spanId`. */
export const app = (n: number) => `a${n.toString(16).padStart(15, "0")}`;
export const STOCK = { ...SHOP, "service.name": "stock" };

export interface AppSpan {
  trace?: string;
  id?: string;
  parent?: string | null;
  name?: string;
  /** Milliseconds from START, by the clock of the phone, and how long it took. */
  at?: number;
  ms?: number;
  code?: number | null;
  status?: "ok" | "error";
  propagated?: boolean | null;
  user?: string | null;
  session?: string | null;
  host?: string;
}

export const shops = () => {
  const open: World[] = [];
  afterEach(() => {
    for (const { db } of open.splice(0)) db.close();
  });
  return async (over: Parameters<typeof openWorld>[0] = {}, db?: World["db"]) => {
    const w = openWorld(over, db);
    open.push(w);
    const { id, publicKey } = await w.newApp();
    const { secret } = await w.newCredential(id);
    let next = 0;
    const insert = w.db.prepare(
      `INSERT INTO perf (id, app_id, ts, name, value, unit, session_id, user_key, platform, app_version, attrs, trace_id, span_id,
         parent_span_id, status, propagated) VALUES (?, ?, ?, ?, ?, 'ms', ?, ?, 'ios', '2.0.0', ?, ?, ?, ?, ?, ?)`,
    );
    const phone = (s: AppSpan = {}, appId = id) => {
      const { name = "http.request", at = 0, ms = 100, code = 200, propagated = true, host = "api.example.invalid" } = s;
      const attrs =
        name === "http.request" ? { method: "GET", host, path: "/orders/:id", ...(code === null ? {} : { status: code }) } : {};
      const failed = code === 0 || (code ?? 0) >= 500;
      insert.run(
        `perf-${++next}`,
        appId,
        START + at + ms,
        name,
        ms,
        s.session === undefined ? "session-1" : s.session,
        s.user === undefined ? "ana" : s.user,
        JSON.stringify(attrs),
        s.trace ?? TRACE,
        s.id ?? app(1),
        s.parent ?? null,
        s.status ?? (failed ? "error" : "ok"),
        propagated === null ? null : Number(propagated),
      );
    };
    const backend = async (spans: SpanInput[], resource: Record<string, string> = SHOP, secretOf = secret) => {
      const sent = await w.send(
        secretOf,
        request(
          spans.map((s) => span({ trace: TRACE, ...s })),
          resource,
        ),
      );
      if (sent.status !== 200 || sent.rejected !== null) throw new Error(`Not stored: ${sent.message}`);
    };
    const base = `/api/apps/${id}`;
    const read = (trace = TRACE, appId = id) => w.api(`/api/apps/${appId}/distributed-traces/${trace}`);
    const joined = async (trace = TRACE): Promise<DistributedTrace> => distributedTraceSchema.parse((await read(trace)).body);
    return Object.assign(w, { id, publicKey, secret, base, phone, backend, read, joined });
  };
};
export type Shop = Awaited<ReturnType<ReturnType<typeof shops>>>;
export { HOUR, START };
