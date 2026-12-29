// Reads an ExportTraceServiceRequest of OTLP 1.x (opentelemetry/proto/collector/trace/v1), and of each span only what Pulso may
// keep (backend-span-fields.ts). The rest is stepped over before it becomes a value.
import { ATTRIBUTES, RESOURCE_ATTRIBUTES } from "./backend-span-fields.ts";
import { type Attributes, COMMON_LIMITS, isId, MAX_US, readAttribute, readRecords, toMicros } from "./otlp-common.ts";
import { BYTES, FIXED32, FIXED64, Malformed, VARINT, type WireReader } from "./otlp-wire.ts";

export const OTLP_LIMITS = {
  ...COMMON_LIMITS,
  /** Of one request. The rest of its spans are rejected. */
  spans: 20_000,
  /** Of a span. The rest are not read. */
  events: 128,
  traceStateBytes: 512,
} as const;

export interface Span {
  readonly traceId: Uint8Array;
  readonly spanId: Uint8Array;
  readonly parentId: Uint8Array | null;
  readonly name: string;
  readonly kind: number;
  /** Microseconds since 1970. */
  readonly startUs: number;
  readonly durationUs: number;
  readonly error: boolean;
  /** The parent is in another process. */
  readonly remoteParent: boolean;
  readonly traceState: string;
  readonly attributes: Attributes;
}
export type InvalidSpan = "invalid_id" | "invalid_time";
export interface SpanGroup {
  readonly resource: Attributes;
  readonly spans: Span[];
  /** Spans of the group that say nothing useful, by reason. */
  readonly invalid: Partial<Record<InvalidSpan, number>>;
}
export interface TraceRequest {
  readonly groups: SpanGroup[];
  /** Every span that came. */
  readonly spans: number;
  /** Those over the limit, which were not read. */
  readonly omitted: number;
}

const EXCEPTION = new Set(["exception.type"]);
/** Of an event, only the type of an exception. Its message and its stack are never read. */
const readEvent = (r: WireReader, into: Attributes) => {
  const outer = r.enter();
  const found: Attributes = new Map();
  let name = "";
  for (let attributes = 0; r.next();) {
    if (r.field === 2 && r.wire === BYTES) name = r.text(OTLP_LIMITS.keyBytes);
    else if (r.field === 3 && r.wire === BYTES && attributes++ < OTLP_LIMITS.attributes) readAttribute(r, EXCEPTION, found);
    else r.skip();
  }
  r.leave(outer);
  const type = found.get("exception.type");
  if (name === "exception" && type !== undefined) into.set("exception.type", type);
};

/** Status.message may quote an error, so only the code is read. */
const readStatus = (r: WireReader): boolean => {
  const outer = r.enter();
  let code = 0;
  while (r.next()) {
    if (r.field === 3 && r.wire === VARINT) code = r.varint();
    else r.skip();
  }
  r.leave(outer);
  return code === 2;
};

const TWO_32 = 4_294_967_296;
/** Longer than anything that a request or a job takes. */
const MAX_DURATION_US = 30 * 86_400_000_000;
/** Set together when the parent of a span is known to be in another process. */
const REMOTE = 0x300;

const readSpan = (r: WireReader): Span | InvalidSpan => {
  const outer = r.enter();
  let traceId: Uint8Array = new Uint8Array();
  let spanId: Uint8Array = traceId;
  let parentId: Uint8Array = traceId;
  let [name, traceState] = ["", ""];
  let [kind, flags, attributeCount, events] = [0, 0, 0, 0];
  let start = { high: 0, low: 0 };
  let end = start;
  let error = false;
  const attributes: Attributes = new Map();
  while (r.next()) {
    const { field, wire } = r;
    if (wire === BYTES) {
      if (field === 1) traceId = r.bytes();
      else if (field === 2) spanId = r.bytes();
      else if (field === 3) traceState = r.text(OTLP_LIMITS.traceStateBytes);
      else if (field === 4) parentId = r.bytes();
      else if (field === 5) name = r.text(OTLP_LIMITS.textBytes);
      else if (field === 9 && attributeCount++ < OTLP_LIMITS.attributes) readAttribute(r, ATTRIBUTES, attributes);
      else if (field === 11 && events++ < OTLP_LIMITS.events) readEvent(r, attributes);
      else if (field === 15) error = readStatus(r);
      else r.skip();
    } else if (field === 6 && wire === VARINT) kind = r.varint();
    else if (field === 7 && wire === FIXED64) start = r.fixed64();
    else if (field === 8 && wire === FIXED64) end = r.fixed64();
    else if (field === 16 && wire === FIXED32) flags = r.fixed32();
    else r.skip();
  }
  r.leave(outer);
  if (!isId(traceId, 16) || !isId(spanId, 8) || (parentId.length > 0 && !isId(parentId, 8))) return "invalid_id";
  const startUs = toMicros(start);
  // From the halves, because the whole nanoseconds do not fit in a number.
  const durationUs = Math.round(((end.high - start.high) * TWO_32 + (end.low - start.low)) / 1_000);
  if (startUs <= 0 || startUs > MAX_US || durationUs < 0 || durationUs > MAX_DURATION_US) return "invalid_time";
  return {
    traceId,
    spanId,
    parentId: parentId.length > 0 ? parentId : null,
    name,
    // What a newer version adds counts as what the specification says for an unknown one.
    kind: kind >= 1 && kind <= 5 ? kind : 1,
    startUs,
    durationUs,
    error,
    remoteParent: (flags & REMOTE) === REMOTE,
    traceState,
    attributes,
  };
};

/** Reads a whole request, a part at a time. Throws `Malformed` before anything is stored. */
export const readTraceRequest = function* (body: Uint8Array): Generator<void, TraceRequest> {
  const { groups, records, omitted } = yield* readRecords<Span, InvalidSpan>(body, {
    limit: OTLP_LIMITS.spans,
    resource: RESOURCE_ATTRIBUTES,
    record: readSpan,
  });
  return {
    groups: groups.map(({ resource, records: spans, invalid }) => ({ resource, spans, invalid })),
    spans: records,
    omitted,
  };
};

export { Malformed };
export type { Attributes, Value } from "./otlp-common.ts";
