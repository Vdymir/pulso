// Reads Protobuf from other people's servers. It only walks forward over the bytes that arrived, so its work and its memory
// grow with them and with nothing that a message says about itself: a length that goes past its end is an error, and what
// the caller does not ask for is stepped over without being read, however deep it is nested.

/** The bytes are not a valid message. */
export class Malformed extends Error {}

export const VARINT = 0;
export const FIXED64 = 1;
export const BYTES = 2;
export const FIXED32 = 5;

const TWO_32 = 4_294_967_296;

export class WireReader {
  private readonly buffer: Buffer;
  pos: number;
  /** Where the message that is being read ends. */
  end: number;
  /** Of the field that `next` found. */
  field = 0;
  wire = 0;

  constructor(bytes: Uint8Array) {
    this.buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = 0;
    this.end = bytes.byteLength;
  }

  /** Moves to the next field of the message. False at its end. */
  next(): boolean {
    if (this.pos >= this.end) return false;
    const tag = this.varint();
    this.field = Math.floor(tag / 8);
    this.wire = tag % 8;
    if (tag >= TWO_32 || this.field === 0) throw new Malformed("a field has no valid number");
    return true;
  }

  /** Whether that field is this one. */
  is(field: number, wire: number): boolean {
    return this.field === field && this.wire === wire;
  }

  /** An unsigned number. Those over 2^53 lose their last digits. */
  varint(): number {
    let low = 0;
    let high = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new Malformed("a number is cut");
      const byte = this.buffer[this.pos++]!;
      const bits = byte & 0x7f;
      if (i < 4) low += bits * 2 ** (7 * i);
      else if (i === 4) {
        low += (bits & 0x0f) * 2 ** 28;
        high += bits >> 4;
      } else if (i < 9) high += bits * 2 ** (7 * i - 32);
      else high += (bits & 1) * 2 ** 31;
      if (byte < 0x80) return high * TWO_32 + low;
    }
    throw new Malformed("a number is too long");
  }

  /** An `int64`, which goes as the unsigned number with the same bits. */
  int64(): number {
    const value = this.varint();
    return value >= 2 ** 63 ? value - 2 ** 64 : value;
  }

  private take(length: number): number {
    const from = this.pos;
    if (length > this.end - from) throw new Malformed("a field goes past the end of its message");
    this.pos = from + length;
    return from;
  }

  /** The two halves of a `fixed64`. A number cannot hold all of it, and times in nanoseconds need more than it holds. */
  fixed64(): { high: number; low: number } {
    const from = this.take(8);
    return { low: this.buffer.readUInt32LE(from), high: this.buffer.readUInt32LE(from + 4) };
  }

  fixed32(): number {
    return this.buffer.readUInt32LE(this.take(4));
  }

  double(): number {
    return this.buffer.readDoubleLE(this.take(8));
  }

  /** The bytes of the field. They are the ones of the request, not a copy. */
  bytes(): Buffer {
    const length = this.varint();
    const from = this.take(length);
    return this.buffer.subarray(from, from + length);
  }

  /** The text of the field, or its first `max` bytes. What is not UTF-8 becomes U+FFFD. */
  text(max: number): string {
    const length = this.varint();
    const from = this.take(length);
    return this.buffer.toString("utf8", from, from + Math.min(length, max));
  }

  /** Enters the message of the field. Give what it returns to `leave` when done. */
  enter(): number {
    const length = this.varint();
    const from = this.take(length);
    const outer = this.end;
    this.end = this.pos;
    this.pos = from;
    return outer;
  }

  leave(outer: number): void {
    this.pos = this.end;
    this.end = outer;
  }

  /** Steps over the field, whatever it is. */
  skip(): void {
    if (this.wire === VARINT) this.varint();
    else if (this.wire === FIXED64) this.take(8);
    else if (this.wire === BYTES) this.take(this.varint());
    else if (this.wire === FIXED32) this.take(4);
    // 3 and 4 are the groups of proto2, which OTLP never had. 6 and 7 do not exist.
    else throw new Malformed("a field has an unknown type");
  }
}

// ───────── Answers ─────────

const varintBytes = (value: number): number[] => {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
};
const field = (number: number, bytes: Uint8Array) =>
  Buffer.concat([Buffer.from([number * 8 + BYTES, ...varintBytes(bytes.length)]), bytes]);

/** A `google.rpc.Status` with only its message, which every answer that is not a 200 must have. */
export const encodeStatus = (message: string): Uint8Array => field(2, Buffer.from(message));

/** An `ExportTraceServiceResponse`. Without a message nothing was rejected, and it must be empty. */
export const encodeExportResponse = (rejected: number, message: string | null): Uint8Array =>
  message === null
    ? new Uint8Array()
    : field(1, Buffer.concat([Buffer.from([1 * 8 + VARINT, ...varintBytes(rejected)]), field(2, Buffer.from(message))]));
