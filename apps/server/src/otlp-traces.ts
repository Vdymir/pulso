// Reads an ExportTraceServiceRequest of OTLP 1.x (opentelemetry/proto/collector/trace/v1), and of each span only what Pulso may
// keep (backend-span-fields.ts). The rest is stepped over before it becomes a value.
import { ATTRIBUTES, RESOURCE_ATTRIBUTES } from "./backend-span-fields.ts";
import { BYTES, FIXED32, FIXED64, Malformed, VARINT, WireReader } from "./otlp-wire.ts";

export const OTLP_LIMITS = {
  /** Of one request. The rest of its spans are rejected. */
  spans: 20_000,
  /** Of a span, an event or a resource. The rest are not read. SDKs send 128 at most by default. */
  attributes: 256,
  /** Of a span. The rest are not read. */
  events: 128,
  /** Bytes of a text that are read, to be cleaned and cut later. */
  textBytes: 1_024,
  keyBytes: 64,
  traceStateBytes: 512,
  /** Parts of the request, most of them spans, between two pauses. */
  pauseEvery: 250,
} as const;

export type Value = string | number | boolean;
export type Attributes = Map<string, Value>;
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

/** The scalar of an AnyValue, or undefined: lists, maps and bytes are never kept. */
const readValue = (r: WireReader): Value | undefined => {
  const outer = r.enter();
  let value: Value | undefined;
  while (r.next()) {
    if (r.field === 1 && r.wire === BYTES) value = r.text(OTLP_LIMITS.textBytes);
    else if (r.field === 2 && r.wire === VARINT) value = r.varint() !== 0;
    else if (r.field === 3 && r.wire === VARINT) value = r.int64();
    else if (r.field === 4 && r.wire === FIXED64) value = r.double();
    else {
      r.skip();
      value = undefined;
    }
  }
  r.leave(outer);
  return value;
};

/** Reads a KeyValue into `into` when its key is one of `wanted`. */
const readAttribute = (r: WireReader, wanted: ReadonlySet<string>, into: Attributes) => {
  const outer = r.enter();
  let key = "";
  let value: Value | undefined;
  while (r.next()) {
    if (r.field === 1 && r.wire === BYTES) {
      key = r.text(OTLP_LIMITS.keyBytes);
      // The key goes first in every known encoder. Nothing else of an attribute that nobody wants is looked at.
      if (!wanted.has(key)) break;
    } else if (r.field === 2 && r.wire === BYTES) value = readValue(r);
    else r.skip();
  }
  r.leave(outer);
  if (value !== undefined && wanted.has(key)) into.set(key, value);
};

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
/** The last microsecond that a date can have. */
const MAX_US = 8_640_000_000_000_000 * 1_000;
const isId = (id: Uint8Array, length: number) => id.length === length && id.some((byte) => byte !== 0);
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
  // 2^32 is 4,294,967 thousands and 296, so nothing here goes over 2^53 and loses a digit.
  const startUs = start.high * 4_294_967 + Math.floor((start.high * 296 + start.low) / 1_000);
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

/**
 * Reads a whole request, and pauses every few hundred spans so that others get their turn. Throws `Malformed`, before
 * anything is stored, when any part that it walks over is not valid.
 */
export const readTraceRequest = function* (body: Uint8Array): Generator<void, TraceRequest> {
  const r = new WireReader(body);
  const groups: SpanGroup[] = [];
  let [spans, omitted, parts] = [0, 0, 0];
  while (r.next()) {
    if (++parts % OTLP_LIMITS.pauseEvery === 0) yield;
    if (!r.is(1, BYTES)) {
      r.skip();
      continue;
    }
    const outer = r.enter();
    const group: SpanGroup = { resource: new Map(), spans: [], invalid: {} };
    while (r.next()) {
      if (++parts % OTLP_LIMITS.pauseEvery === 0) yield;
      if (r.is(1, BYTES)) {
        const outer = r.enter();
        for (let attributes = 0; r.next();) {
          if (r.is(1, BYTES) && attributes++ < OTLP_LIMITS.attributes) readAttribute(r, RESOURCE_ATTRIBUTES, group.resource);
          else r.skip();
        }
        r.leave(outer);
      } else if (r.is(2, BYTES)) {
        const outer = r.enter();
        while (r.next()) {
          if (++parts % OTLP_LIMITS.pauseEvery === 0) yield;
          if (!r.is(2, BYTES)) {
            r.skip();
            continue;
          }
          if (++spans > OTLP_LIMITS.spans) {
            omitted++;
            r.skip();
            continue;
          }
          const span = readSpan(r);
          if (typeof span === "string") group.invalid[span] = (group.invalid[span] ?? 0) + 1;
          else group.spans.push(span);
        }
        r.leave(outer);
      } else r.skip();
    }
    r.leave(outer);
    // A request may be nothing but empty groups, by the million.
    if (group.spans.length > 0 || Object.keys(group.invalid).length > 0) groups.push(group);
  }
  return { groups, spans, omitted };
};

export { Malformed };
