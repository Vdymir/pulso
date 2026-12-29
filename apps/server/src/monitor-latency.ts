// Latencies kept as counts in bins that grow by a fixed ratio, like DDSketch. Adding the counts of two buckets gives
// exactly the counts of all their checks, so the percentiles of a long period are never averages of percentiles.
import { percentile } from "./util.ts";

/** How far a percentile may be from the same one over the raw values, as a share of it. Rounding adds up to 1 ms. */
export const LATENCY_ERROR = 0.025;
const RATIO = (1 + LATENCY_ERROR) / (1 - LATENCY_ERROR);
/** Enough for five minutes, and a check never takes more than half of one. */
const BINS = 256;
/** A bin takes a byte for its number and two for its count, which a day of checks every 15 seconds does not fill. */
const BYTES = 3;
const MAX_COUNT = 0xffff;

/** Checks by bin. Bin 0 holds up to 1 ms. */
export type Latencies = number[];
export const noLatencies = (): Latencies => Array.from({ length: BINS }, () => 0);

const binOf = (ms: number) => (ms <= 1 ? 0 : Math.min(Math.ceil(Math.log(ms) / Math.log(RATIO)), BINS - 1));
/** The value that is at most LATENCY_ERROR away from everything in the bin. */
const valueOf = (bin: number) => (bin === 0 ? 1 : (2 * RATIO ** bin) / (RATIO + 1));

export const addLatency = (counts: Latencies, ms: number) => {
  counts[binOf(ms)]! += 1;
};
export const mergeLatencies = (into: Latencies, from: Latencies) => {
  for (const [bin, count] of from.entries()) into[bin]! += count;
};

export const packLatencies = (counts: Latencies): Uint8Array | null => {
  const used = [...counts.entries()].filter(([, count]) => count > 0);
  if (used.length === 0) return null;
  const packed = Buffer.alloc(used.length * BYTES);
  for (const [i, [bin, count]] of used.entries()) {
    packed.writeUInt8(bin, i * BYTES);
    packed.writeUInt16LE(Math.min(count, MAX_COUNT), i * BYTES + 1);
  }
  return packed;
};
export const unpackLatencies = (packed: Uint8Array | null): Latencies => {
  const counts = noLatencies();
  if (packed) {
    const bytes = Buffer.from(packed);
    for (let at = 0; at + BYTES <= bytes.length; at += BYTES) counts[bytes.readUInt8(at)] = bytes.readUInt16LE(at + 1);
  }
  return counts;
};

/** A percentile as `percentile` (util.ts) defines it, in whole milliseconds. Null without values. */
export const latencyPercentile = (counts: Latencies, p: number): number | null => {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  /** The value in a position of the sorted list. */
  const at = (position: number) => {
    let seen = 0;
    return valueOf(counts.findIndex((count) => (seen += count) > position));
  };
  const position = (total - 1) * p;
  const [low, high] = [Math.floor(position), Math.ceil(position)];
  return Math.round(percentile([at(low), at(high)], position - low)!);
};
