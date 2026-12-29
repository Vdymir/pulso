// Builds OTLP requests by hand, to send what no SDK would, and reads what the server answers.
import { afterEach } from "bun:test";
import { gzipSync } from "node:zlib";
import { createApp } from "../../src/app.ts";
import { backendTelemetrySchema } from "../../src/backend-trace-schemas.ts";
import type { Config } from "../../src/config.ts";
import { type DB, openDb } from "../../src/db.ts";

export const ADMIN = "adm_test";
/** A fixed moment, the one of the spans in fixtures/otlp. */
export const START = 1_798_455_600_000;
export const HOUR = 3_600_000;

type Bytes = Uint8Array;
const join = (...parts: Bytes[]): Bytes => new Uint8Array(Buffer.concat(parts));
export const varint = (value: number | bigint): Bytes => {
  const out: number[] = [];
  let rest = BigInt.asUintN(64, BigInt(value));
  do {
    out.push(Number(rest & 0x7fn) | (rest > 0x7fn ? 0x80 : 0));
    rest >>= 7n;
  } while (rest > 0n);
  return Uint8Array.from(out);
};
export const int = (field: number, value: number | bigint) => join(varint(field * 8), varint(value));
export const bytes = (field: number, value: string | Bytes) => {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return join(varint(field * 8 + 2), varint(data.length), data);
};
export const message = (field: number, ...parts: Bytes[]) => bytes(field, join(...parts));
export const fixed64 = (field: number, value: bigint) => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(value);
  return join(varint(field * 8 + 1), data);
};
const fixed32 = (field: number, value: number) => {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(value);
  return join(varint(field * 8 + 5), data);
};
export type Value = string | number | boolean | Bytes;
export const anyValue = (value: Value) =>
  typeof value === "string"
    ? bytes(1, value)
    : typeof value === "boolean"
      ? int(2, value ? 1 : 0)
      : typeof value === "number"
        ? int(3, value)
        : value;
export const attributes = (field: number, all: Record<string, Value>) =>
  Object.entries(all).map(([key, value]) => message(field, bytes(1, key), message(2, anyValue(value))));

export const hex = (id: string) => new Uint8Array(Buffer.from(id, "hex"));
export const traceId = (n: number) => n.toString(16).padStart(32, "a");
export const spanId = (n: number) => n.toString(16).padStart(16, "b");

export interface SpanInput {
  trace?: string;
  id?: string;
  parent?: string;
  name?: string;
  kind?: number;
  /** Milliseconds from START, and how long it took. */
  at?: number;
  ms?: number;
  startNano?: bigint;
  endNano?: bigint;
  error?: boolean;
  state?: string;
  flags?: number;
  attributes?: Record<string, Value>;
  extra?: Bytes[];
}
let next = 0;
export const span = (s: SpanInput = {}) => {
  const n = ++next;
  const start = s.startNano ?? BigInt(START + (s.at ?? 0)) * 1_000_000n;
  return message(
    2,
    bytes(1, hex(s.trace ?? traceId(n))),
    bytes(2, hex(s.id ?? spanId(n))),
    ...(s.state === undefined ? [] : [bytes(3, s.state)]),
    ...(s.parent === undefined ? [] : [bytes(4, hex(s.parent))]),
    bytes(5, s.name ?? "GET /"),
    int(6, s.kind ?? 2),
    fixed64(7, start),
    fixed64(8, s.endNano ?? start + BigInt(Math.round((s.ms ?? 10) * 1_000)) * 1_000n),
    ...attributes(9, s.attributes ?? {}),
    ...(s.extra ?? []),
    ...(s.error ? [message(15, bytes(2, "a message"), int(3, 2))] : []),
    ...(s.flags === undefined ? [] : [fixed32(16, s.flags)]),
  );
};
export const group = (resource: Record<string, Value>, spans: Bytes[]) =>
  message(1, message(1, ...attributes(1, resource)), message(2, ...spans));
export const SHOP = { "service.name": "shop", "deployment.environment.name": "production" };
export const request = (spans: Bytes[], resource: Record<string, Value> = SHOP) => group(resource, spans);
export const together = join;

/** Reads the only messages that the server sends: numbers and texts, or one message in another. */
const readFields = (data: Bytes) => {
  const out = new Map<number, number | Bytes>();
  let at = 0;
  const number = () => {
    let [value, shift] = [0, 0];
    for (; ; shift += 7) {
      const byte = data[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < data.length) {
    const tag = number();
    if (tag % 8 === 0) out.set(Math.floor(tag / 8), number());
    else {
      const length = number();
      out.set(Math.floor(tag / 8), data.slice(at, (at += length)));
    }
  }
  return out;
};
const textOf = (value: number | Bytes | undefined) => (value === undefined ? null : new TextDecoder().decode(value as Bytes));

export const openWorld = (over: Partial<Config> = {}, db: DB = openDb(":memory:")) => {
  const w = { now: START + HOUR };
  const app = createApp(db, {
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => w.now,
    ...over,
  });
  const api = async (path: string, init: { method?: string; body?: unknown; bearer?: string } = {}) => {
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${init.bearer ?? ADMIN}` },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  const newApp = async (name = "Shop") => (await api("/api/apps", { body: { name } })).body as { id: string; publicKey: string };
  const newCredential = async (appId: string, over: Record<string, unknown> = {}) =>
    (await api(`/api/apps/${appId}/backend-credentials`, { body: { name: "Backend", environment: "production", ...over } }))
      .body as { credential: { id: string; prefix: string }; secret: string };
  const send = async (
    secret: string | null,
    body: Bytes | ReadableStream<Bytes>,
    {
      gzip = false,
      headers = {},
      path = "/v1/traces",
    }: { gzip?: boolean; headers?: Record<string, string>; path?: "/v1/traces" | "/v1/logs" } = {},
  ) => {
    const res = await app.request(path, {
      method: "POST",
      headers: {
        "content-type": "application/x-protobuf",
        ...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
        ...(gzip ? { "content-encoding": "gzip" } : {}),
        ...headers,
      },
      body: gzip ? gzipSync(body as Bytes) : (body as Uint8Array<ArrayBuffer>),
    } as RequestInit);
    const answer = readFields(new Uint8Array(await res.arrayBuffer()));
    const partial = res.status === 200 && answer.has(1) ? readFields(answer.get(1) as Bytes) : null;
    return {
      status: res.status,
      headers: res.headers,
      /** Null when everything was taken. */
      rejected: partial && (partial.get(1) as number),
      message: textOf(res.status === 200 ? partial?.get(2) : answer.get(2)),
    };
  };
  /** The file of the spans and the logs, which is in memory here. */
  const telemetryDb = app.telemetryDb()!;
  const rows = () =>
    telemetryDb
      .prepare(
        `SELECT s.*, o.name, o.kind, x.service, x.environment, x.app_id FROM backend_spans s
         JOIN backend_operations o ON o.id = s.operation_id JOIN backend_sources x ON x.id = s.source_id ORDER BY s.id`,
      )
      .all() as Record<string, any>[];
  return Object.assign(w, { db, telemetryDb, app, api, newApp, newCredential, send, rows });
};
export type World = ReturnType<typeof openWorld>;

/** A server with an app and a credential for each test, closed after it. */
export function worlds() {
  const open: World[] = [];
  const world = (over: Parameters<typeof openWorld>[0] = {}) => {
    const w = openWorld(over);
    open.push(w);
    return w;
  };
  afterEach(() => {
    for (const { db } of open.splice(0)) db.close();
  });
  const ready = async (over: Parameters<typeof openWorld>[0] = {}, credential: Record<string, unknown> = {}) => {
    const w = world(over);
    const { id, publicKey } = await w.newApp();
    const { secret, credential: made } = await w.newCredential(id, credential);
    const telemetry = async () => backendTelemetrySchema.parse((await w.api(`/api/apps/${id}/backend-telemetry`)).body);
    return Object.assign(w, { id, publicKey, secret, credentialId: made.id, telemetry });
  };
  return { world, ready };
}
