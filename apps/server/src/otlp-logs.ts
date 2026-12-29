// Reads an ExportLogsServiceRequest of OTLP 1.x (opentelemetry/proto/collector/logs/v1), and of each log only what Pulso may
// keep. The rest is stepped over before it becomes a value: stack traces, attributes that nobody asked for, whole bodies.
import { RESOURCE_ATTRIBUTES } from "./backend-span-fields.ts";
import {
  type Attributes,
  COMMON_LIMITS,
  isId,
  MAX_US,
  readAttribute,
  readRecords,
  type RecordGroup,
  toMicros,
} from "./otlp-common.ts";
import { BYTES, FIXED64, VARINT, type WireReader } from "./otlp-wire.ts";

export const OTLP_LOG_LIMITS = {
  ...COMMON_LIMITS,
  /** Of one request. The rest of its logs are rejected. */
  logs: 20_000,
  /** Bytes of a body that are read. A text is cut much shorter before it is cleaned (backend-log-text.ts). */
  bodyBytes: 4_096,
} as const;

export interface LogRecord {
  /** Microseconds since 1970, or null without a time that can be one. */
  readonly timeUs: number | null;
  readonly observedUs: number | null;
  /** From 1 to 24, or 0 when the log does not say. */
  readonly severity: number;
  readonly severityText: string;
  /** Only a text, or the message of a structured body. */
  readonly body: string | null;
  readonly scope: { readonly name: string };
  readonly event: string;
  readonly attributes: Attributes;
  readonly traceId: Uint8Array | null;
  readonly spanId: Uint8Array | null;
}
export interface LogsRequest {
  readonly groups: RecordGroup<LogRecord, never>[];
  /** Every log that came. */
  readonly logs: number;
  /** Those over the limit, which were not read. */
  readonly omitted: number;
}

/** The message is only read when there is no body, which is how OpenTelemetry records an exception by itself. */
const ATTRIBUTES: ReadonlySet<string> = new Set(["exception.type", "exception.message", "error.type", "event.name"]);
const MESSAGE_KEYS = new Set(["message", "msg"]);

/** The text of an AnyValue, or null. Of a map only the text under `message` or `msg` is read, and of a list nothing. */
const readBody = (r: WireReader): string | null => {
  const outer = r.enter();
  let text: string | null = null;
  while (r.next()) {
    if (r.is(1, BYTES)) text = r.text(OTLP_LOG_LIMITS.bodyBytes);
    else if (r.is(6, BYTES)) {
      const outer = r.enter();
      for (let entries = 0; r.next();) {
        if (text === null && r.is(1, BYTES) && entries++ < COMMON_LIMITS.attributes) text = readEntry(r);
        else r.skip();
      }
      r.leave(outer);
    } else r.skip();
  }
  r.leave(outer);
  return text;
};
const readEntry = (r: WireReader): string | null => {
  const outer = r.enter();
  let [key, text]: [string, string | null] = ["", null];
  while (r.next()) {
    if (r.is(1, BYTES)) {
      key = r.text(COMMON_LIMITS.keyBytes);
      if (!MESSAGE_KEYS.has(key)) break;
    } else if (r.is(2, BYTES)) {
      const outer = r.enter();
      while (r.next()) {
        if (r.is(1, BYTES)) text = r.text(OTLP_LOG_LIMITS.bodyBytes);
        else r.skip();
      }
      r.leave(outer);
    } else r.skip();
  }
  r.leave(outer);
  return MESSAGE_KEYS.has(key) ? text : null;
};

const time = (r: WireReader) => {
  const us = toMicros(r.fixed64());
  return us > 0 && us <= MAX_US ? us : null;
};

const readLog = (r: WireReader, scope: { readonly name: string }): LogRecord => {
  const outer = r.enter();
  let [timeUs, observedUs]: (number | null)[] = [null, null];
  let [severity, attributeCount] = [0, 0];
  let [severityText, event] = ["", ""];
  let body: string | null = null;
  let traceId: Uint8Array = new Uint8Array();
  let spanId = traceId;
  const attributes: Attributes = new Map();
  while (r.next()) {
    const { field, wire } = r;
    if (wire === BYTES) {
      if (field === 3) severityText = r.text(COMMON_LIMITS.keyBytes);
      else if (field === 5) body = readBody(r);
      else if (field === 6 && attributeCount++ < COMMON_LIMITS.attributes) readAttribute(r, ATTRIBUTES, attributes);
      else if (field === 9) traceId = r.bytes();
      else if (field === 10) spanId = r.bytes();
      else if (field === 12) event = r.text(COMMON_LIMITS.textBytes);
      else r.skip();
    } else if (field === 1 && wire === FIXED64) timeUs = time(r);
    else if (field === 11 && wire === FIXED64) observedUs = time(r);
    else if (field === 2 && wire === VARINT) severity = r.varint();
    else r.skip();
  }
  r.leave(outer);
  const traced = isId(traceId, 16);
  return {
    timeUs: timeUs!,
    observedUs: observedUs!,
    // What a newer version adds counts as not said.
    severity: severity <= 24 ? severity : 0,
    severityText,
    body,
    scope,
    event,
    attributes,
    // Wrong IDs do not make a log wrong: the specification says to take it as one without a trace.
    traceId: traced ? traceId : null,
    spanId: traced && isId(spanId, 8) ? spanId : null,
  };
};

/** Reads a whole request, a part at a time. Throws `Malformed` before anything is stored. */
export const readLogsRequest = function* (body: Uint8Array): Generator<void, LogsRequest> {
  const { groups, records, omitted } = yield* readRecords<LogRecord, never>(body, {
    limit: OTLP_LOG_LIMITS.logs,
    resource: RESOURCE_ATTRIBUTES,
    scopes: true,
    record: readLog,
  });
  return { groups, logs: records, omitted };
};
