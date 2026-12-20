import { DateTime } from "effect";

export const nowMillis = () => DateTime.toEpochMillis(DateTime.nowUnsafe());
const randomBytes = (size: number) => crypto.getRandomValues(Buffer.alloc(size));
export const sha256 = (value: string) => Bun.CryptoHasher.hash("sha256", value, "hex");

export const token = (prefix: string, bytes = 18): string => `${prefix}${randomBytes(bytes).toString("base64url")}`;
export const shortId = (): string => randomBytes(9).toString("base64url");
export const sha1 = (text: string): string => Bun.CryptoHasher.hash("sha1", text, "hex");

export const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};

/** Hash estable 0-99 para repartir rollouts. */
export const bucket = (seed: string): number => {
  const h = Bun.CryptoHasher.hash("sha256", seed);
  return h.readUInt32BE(0) % 100;
};

export const DAY = 86_400_000;

/** Percentil (interpolación lineal) de una lista ordenada ascendente. */
export const percentile = (sorted: number[], p: number): number | null => {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return Math.round((a + (b - a) * (idx - lo)) * 100) / 100;
};

/** Compara versiones semver simples ("1.2.10" > "1.2.9"). */
export const compareVersions = (a: string, b: string): number => {
  const pa = a.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};
