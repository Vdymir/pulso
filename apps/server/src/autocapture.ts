/**
 * Autocapture.
 *
 * SDKs with autocapture turned on send app lifecycle and web click events as reserved `track` events. Their props
 * may hold only the fields below, with the listed types. Ingest keeps those fields and drops every other prop, so a
 * URL, text content, input value or super property is never stored with them. Automatic screens are ordinary
 * `screen` events and need no special handling.
 */
export const AUTOCAPTURE_EVENTS = {
  app_installed: { version: "string", build: "string" },
  app_updated: { version: "string", build: "string", previousVersion: "string", previousBuild: "string" },
  app_opened: { fromBackground: "boolean" },
  app_backgrounded: {},
  element_clicked: { tag: "string", name: "string", id: "string", route: "string" },
} as const satisfies Record<string, Record<string, "string" | "boolean">>;

export type AutocaptureEvent = keyof typeof AUTOCAPTURE_EVENTS;
export const AUTOCAPTURE_VALUE_MAX = 100;

export const isAutocaptureEvent = (name: string): name is AutocaptureEvent => Object.hasOwn(AUTOCAPTURE_EVENTS, name);

/** A string value after trimming and truncation, or undefined when it is empty or looks like an email or URL. */
export const autocaptureValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const clean = value.trim();
  if (!clean || /@|:\/\//.test(clean)) return undefined;
  return clean.slice(0, AUTOCAPTURE_VALUE_MAX).trim();
};

/** Keeps only the props allowed for a reserved autocapture event, with their listed types. */
export const sanitizeAutocapture = (
  name: AutocaptureEvent,
  props: Record<string, unknown> | undefined,
): Record<string, string | boolean> => {
  const out: Record<string, string | boolean> = {};
  if (!props) return out;
  for (const [field, type] of Object.entries(AUTOCAPTURE_EVENTS[name]) as [string, "string" | "boolean"][]) {
    const value = props[field];
    if (type === "boolean") {
      if (typeof value === "boolean") out[field] = value;
    } else {
      const clean = autocaptureValue(value);
      if (clean !== undefined) out[field] = clean;
    }
  }
  return out;
};
