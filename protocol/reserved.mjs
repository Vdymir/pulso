/**
 * Reserved track events: names the SDKs send on their own and that ingest treats specially.
 *
 * For each reserved event the server keeps only the props listed here, with the listed types, and drops every other
 * prop. String values are trimmed and cut to 100 characters, and a value that looks like a URL or email is dropped
 * too. This module is pure (no I/O) so the tracking plan generator, the MCP server and tests share one catalog.
 * apps/server/test/reserved.test.ts checks it against the server's own rules (autocapture.ts and attribution.ts).
 */

/** @typedef {"string" | "number" | "boolean"} PropType */
/** @typedef {{ props: Record<string, PropType>, source: string, sentBy: string, note: string }} ReservedEvent */

/** @type {Readonly<Record<string, ReservedEvent>>} */
export const RESERVED_EVENTS = Object.freeze({
  campaign_open: {
    props: { source: "string", medium: "string", campaign: "string", term: "string", content: "string" },
    source: "campaign attribution",
    sentBy: "trackCampaign",
    note: "values that contain ://, @, ?, & or = are dropped, and attribution needs source, medium or campaign",
  },
  app_installed: {
    props: { version: "string", build: "string" },
    source: "lifecycle autocapture",
    sentBy: "the autocapture option",
    note: "values that contain @ or :// are dropped",
  },
  app_updated: {
    props: { version: "string", build: "string", previousVersion: "string", previousBuild: "string" },
    source: "lifecycle autocapture",
    sentBy: "the autocapture option",
    note: "values that contain @ or :// are dropped",
  },
  app_opened: {
    props: { fromBackground: "boolean" },
    source: "lifecycle autocapture",
    sentBy: "the autocapture option",
    note: "fromBackground must be a boolean",
  },
  app_backgrounded: {
    props: {},
    source: "lifecycle autocapture",
    sentBy: "the autocapture option",
    note: "every prop is dropped",
  },
  element_clicked: {
    props: { tag: "string", name: "string", id: "string", route: "string" },
    source: "web click autocapture",
    sentBy: "the autocapture option",
    note: "values that contain @ or :// are dropped",
  },
});

/** Maximum length of a string prop of a reserved event after trimming. */
export const RESERVED_VALUE_MAX = 100;

/** Whether `name` is a reserved track event. */
export const isReservedEvent = (name) => typeof name === "string" && Object.hasOwn(RESERVED_EVENTS, name);

const list = (names) => (names.length ? names.join(", ") : "none");
/** Event and property names a tracking plan accepts, as in generate-events.mjs. */
const planName = (key) => /^[a-z][a-z0-9_]{0,119}$/.test(key);

/**
 * Actionable warnings for the reserved events of a tracking plan in the protocol/events.json format: one for each
 * reserved name, one for each prop that ingest drops and one for each prop whose type ingest does not keep. They never
 * make a plan invalid; entries that are not objects and invalid prop names are left to the generator's own errors.
 *
 * @param {unknown} registry
 * @returns {string[]}
 */
export function reservedWarnings(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) return [];
  const warnings = [];
  for (const [name, props] of Object.entries(registry)) {
    if (!isReservedEvent(name)) continue;
    const reserved = RESERVED_EVENTS[name];
    const allowed = Object.keys(reserved.props);
    // Autocapture uses camelCase props such as fromBackground, which a plan cannot declare.
    const undeclarable = allowed.filter((k) => !planName(k));
    warnings.push(
      `${name}: reserved for ${reserved.source}, which SDKs send with ${reserved.sentBy}. Ingest keeps only ` +
        `${list(allowed.map((k) => `${k} (${reserved.props[k]})`))}; ${reserved.note}.` +
        (undeclarable.length ? ` A plan cannot declare ${list(undeclarable)}.` : "") +
        ` Rename the event (for example my_${name}) unless you mean to send this reserved event.`,
    );
    if (!props || typeof props !== "object" || Array.isArray(props)) continue;
    for (const [key, type] of Object.entries(props)) {
      if (!planName(key)) continue;
      const expected = reserved.props[key];
      if (!Object.hasOwn(reserved.props, key))
        warnings.push(`${name}.${key}: dropped at ingest, ${name} keeps only ${list(allowed)}. Remove it or rename the event.`);
      else if (type !== expected)
        warnings.push(
          `${name}.${key}: ingest keeps only ${expected} values, so a ${String(type)} is dropped. Declare it as ${expected}.`,
        );
    }
  }
  return warnings;
}
