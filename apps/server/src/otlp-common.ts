// What the requests of every OTLP signal have in common: attributes, IDs, times, and records in scopes in resources.
import { BYTES, FIXED64, Malformed, VARINT, WireReader } from "./otlp-wire.ts";

export const COMMON_LIMITS = {
  /** Of a record or a resource. The rest are not read. SDKs send 128 at most by default. */
  attributes: 256,
  /** Bytes of a text that are read, to be cleaned and cut later. */
  textBytes: 1_024,
  keyBytes: 64,
  /** Parts of the request, most of them records, between two pauses. */
  pauseEvery: 250,
} as const;

export type Value = string | number | boolean;
export type Attributes = Map<string, Value>;

/** The scalar of an AnyValue, or undefined: lists, maps and bytes are never kept. */
const readValue = (r: WireReader): Value | undefined => {
  const outer = r.enter();
  let value: Value | undefined;
  while (r.next()) {
    if (r.field === 1 && r.wire === BYTES) value = r.text(COMMON_LIMITS.textBytes);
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
export const readAttribute = (r: WireReader, wanted: ReadonlySet<string>, into: Attributes) => {
  const outer = r.enter();
  let key = "";
  let value: Value | undefined;
  while (r.next()) {
    if (r.field === 1 && r.wire === BYTES) {
      key = r.text(COMMON_LIMITS.keyBytes);
      // The key goes first in every known encoder. Nothing else of an attribute that nobody wants is looked at.
      if (!wanted.has(key)) break;
    } else if (r.field === 2 && r.wire === BYTES) value = readValue(r);
    else r.skip();
  }
  r.leave(outer);
  if (value !== undefined && wanted.has(key)) into.set(key, value);
};

export const isId = (id: Uint8Array, length: number) => id.length === length && id.some((byte) => byte !== 0);

/** The microseconds of a time in nanoseconds. 2^32 is 4,294,967 thousands and 296, so nothing here loses a digit. */
export const toMicros = ({ high, low }: { high: number; low: number }) =>
  high * 4_294_967 + Math.floor((high * 296 + low) / 1_000);
/** The last microsecond that a date can have. */
export const MAX_US = 8_640_000_000_000_000 * 1_000;

export interface RecordGroup<T, Invalid extends string> {
  readonly resource: Attributes;
  readonly records: T[];
  /** Records of the group that say nothing useful, by reason. */
  readonly invalid: Partial<Record<Invalid, number>>;
}

/**
 * Reads the records of a whole request, and pauses every few hundred so that others get their turn. Throws `Malformed`,
 * before anything is stored, when any part that it walks over is not valid. `record` answers a text for an invalid one.
 */
export const readRecords = function* <T extends object, Invalid extends string>(
  body: Uint8Array,
  {
    limit,
    resource: wanted,
    scopes = false,
    record,
  }: {
    limit: number;
    /** Whether anybody wants the names of the scopes. Otherwise they are stepped over. */
    scopes?: boolean;
    resource: ReadonlySet<string>;
    /** `scope` gets its name when the scope is read, which is before its records in every known encoder. */
    record: (r: WireReader, scope: { readonly name: string }) => T | Invalid;
  },
): Generator<void, { groups: RecordGroup<T, Invalid>[]; records: number; omitted: number }> {
  const r = new WireReader(body);
  const groups: RecordGroup<T, Invalid>[] = [];
  let [records, omitted, parts] = [0, 0, 0];
  while (r.next()) {
    if (++parts % COMMON_LIMITS.pauseEvery === 0) yield;
    if (!r.is(1, BYTES)) {
      r.skip();
      continue;
    }
    const outer = r.enter();
    const group: RecordGroup<T, Invalid> = { resource: new Map(), records: [], invalid: {} };
    while (r.next()) {
      if (++parts % COMMON_LIMITS.pauseEvery === 0) yield;
      if (r.is(1, BYTES)) {
        const outer = r.enter();
        for (let attributes = 0; r.next();) {
          if (r.is(1, BYTES) && attributes++ < COMMON_LIMITS.attributes) readAttribute(r, wanted, group.resource);
          else r.skip();
        }
        r.leave(outer);
      } else if (r.is(2, BYTES)) {
        const outer = r.enter();
        const scope = { name: "" };
        while (r.next()) {
          if (++parts % COMMON_LIMITS.pauseEvery === 0) yield;
          if (scopes && r.is(1, BYTES)) {
            const outer = r.enter();
            while (r.next()) {
              if (r.is(1, BYTES)) scope.name = r.text(COMMON_LIMITS.textBytes);
              else r.skip();
            }
            r.leave(outer);
            continue;
          }
          if (!r.is(2, BYTES)) {
            r.skip();
            continue;
          }
          if (++records > limit) {
            omitted++;
            r.skip();
            continue;
          }
          const read = record(r, scope);
          if (typeof read === "string") group.invalid[read] = (group.invalid[read] ?? 0) + 1;
          else group.records.push(read);
        }
        r.leave(outer);
      } else r.skip();
    }
    r.leave(outer);
    // A request may be nothing but empty groups, by the million.
    if (group.records.length > 0 || Object.keys(group.invalid).length > 0) groups.push(group);
  }
  return { groups, records, omitted };
};

export { Malformed };
