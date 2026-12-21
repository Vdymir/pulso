/** Límites del servidor: superarlos hace que rechace el evento. */
export const LIMITS = {
  name: 120,
  type: 200,
  message: 4000,
  stack: 32_000,
  userId: 200,
  fingerprint: 200,
  tag: 200,
  context: 80,
  email: 200,
  feedbackMessage: 10_000,
  breadcrumb: 300,
} as const;

/** Tamaño máximo (caracteres JSON) de `props`, `extra`, `traits`, `device` y `metadata`. */
export const MAX_PROPS_CHARS = 16_000;
export const MAX_METADATA_CHARS = 64_000;
const MAX_DEPTH = 6;
const MAX_KEYS = 100;

export const clip = (value: string, max: number): string => (value.length > max ? value.slice(0, max) : value);
export const clipOptional = (value: unknown, max: number): string | undefined =>
  typeof value === "string" && value !== "" ? clip(value, max) : undefined;

/**
 * Copia apta para JSON de cualquier valor: corta ciclos, profundidad y claves; convierte
 * BigInt, NaN, Date y Error; nunca lanza (un getter que falla se omite).
 */
export const toJsonSafe = (value: unknown): unknown => {
  const ancestors = new Set<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : String(v);
    if (typeof v === "bigint") return v.toString();
    if (typeof v !== "object") return undefined;
    if (ancestors.has(v)) return "[Circular]";
    if (depth >= MAX_DEPTH) return "[MaxDepth]";
    ancestors.add(v);
    try {
      if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
      if (v instanceof Error) return { name: String(v.name), message: String(v.message) };
      if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return `[${v.constructor.name} ${v.byteLength} bytes]`;
      if (Array.isArray(v)) return v.slice(0, MAX_KEYS).map((item) => walk(item, depth + 1) ?? null);
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const key in v) {
        if (!Object.hasOwn(v, key)) continue;
        if (count++ >= MAX_KEYS) break;
        let item: unknown;
        try {
          item = (v as Record<string, unknown>)[key];
        } catch {
          continue;
        }
        const safe = walk(item, depth + 1);
        if (safe !== undefined) out[key] = safe;
      }
      return out;
    } catch {
      return "[Unserializable]";
    } finally {
      ancestors.delete(v);
    }
  };
  return walk(value, 0);
};

/** Objeto apto para JSON y acotado; si se pasa del límite queda `{ truncated: true }`. */
export const safeRecord = (value: unknown, maxChars = MAX_PROPS_CHARS): Record<string, unknown> | undefined => {
  if (value === undefined || value === null) return undefined;
  const safe = toJsonSafe(value);
  if (typeof safe !== "object" || safe === null || Array.isArray(safe)) return undefined;
  if (Object.keys(safe).length === 0) return undefined;
  return JSON.stringify(safe).length > maxChars ? { truncated: true } : (safe as Record<string, unknown>);
};

/** Tags `string → string`, recortadas. */
export const safeTags = (tags: Record<string, unknown> | undefined): Record<string, string> | undefined => {
  if (!tags) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags).slice(0, MAX_KEYS)) {
    if (value === undefined || value === null) continue;
    // eslint-disable-next-line @typescript-eslint/no-base-to-string -- tags are documented as strings; anything else is coerced as before
    out[clip(key, LIMITS.tag)] = clip(String(value), LIMITS.tag);
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const safeAttrs = (attrs: Record<string, unknown> | undefined): Record<string, string | number | boolean> | undefined => {
  if (!attrs) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attrs).slice(0, 30)) {
    if (typeof value === "number" && Number.isFinite(value)) out[clip(key, LIMITS.tag)] = value;
    else if (typeof value === "boolean") out[clip(key, LIMITS.tag)] = value;
    else if (typeof value === "string") out[clip(key, LIMITS.tag)] = clip(value, LIMITS.tag);
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * A prop of a reserved autocapture event: trimmed and cut to 100 characters. Undefined when it is not a string, is
 * empty, or contains `@` or `://`, so an email or URL is never sent.
 */
export const reservedValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const clean = value.trim();
  return clean && !/@|:\/\//.test(clean) ? clean.slice(0, 100).trim() : undefined;
};

/** Props of a reserved autocapture event, without the values that {@link reservedValue} drops. */
export const reservedProps = (props: Record<string, string | null | undefined>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    const clean = reservedValue(value);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
};
