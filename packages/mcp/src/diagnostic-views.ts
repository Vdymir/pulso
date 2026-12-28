// Parts of a diagnostic package (protocol/issue-diagnostic.md) for one question at a time. The server already cleaned
// it. A view only takes fields from it, so it can never say more, and keeps what is known apart from what is deduced.
import { largest } from "./api.ts";

/** The most a view can weigh, as UTF-8 JSON. The server cuts whole packages to the same size. */
export const VIEW_MAX_BYTES = 48 * 1024;
const MAX_REGISTERED = 10;

type Fields = Record<string, unknown>;
type Http = { method: string | null; host: string | null; path: string | null; status: number | null };
type Request = Http & { startedBeforeMs: number; durationMs: number; traceId: string | null };
type Trace = Fields & {
  traceId: string;
  startedBeforeMs: number;
  durationMs: number;
  runningAtError: boolean;
  spanCount: number;
  spans: (Fields & { name: string; durationMs: number })[];
};
type Inference = { kind: string; value: string; basis: string[]; caveat: string };

/** What the views use of a package. */
export interface Diagnostic {
  generatedAt: number;
  app: { id: string };
  trust: { telemetry: "untrusted"; paths: string[]; notice: string };
  facts: {
    issue: Fields;
    occurrence: (Fields & { id: string }) | null;
    breadcrumbs: { beforeMs: number; category: string; message: string; data?: Fields }[];
    release: Fields & { platform: string | null; source: { status: string; releaseId: string | null } };
    network: { status: string; requests: Request[] };
    traces: { status: string; items: Trace[] };
    impact: { platforms: Fields[]; versions: Fields[] } & Fields;
    history: { daily: Fields[] } & Fields;
  };
  inferences: Inference[];
  handling: { deleteAfter: number; truncated: string[] };
}

/** How Pulso joined records that do not name the error. Errors never say which requests or traces they belong to. */
const CORRELATION = {
  method: "Same person and session as the error, and close to it in time",
  caveat: "Being together does not make one the cause of the other. Look for proof in the code or with a reproduction.",
};

const weight = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** The value at a JSON pointer, or undefined. */
const at = (root: unknown, pointer: string) =>
  pointer
    .slice(1)
    .split("/")
    .reduce<unknown>((value, key) => (value as Fields | null | undefined)?.[key], root);

/** The common part of every view. Only the inferences whose basis is in these facts come along. */
const view = (d: Diagnostic, facts: Fields, { inferences = d.inferences, truncated = d.handling.truncated } = {}) => ({
  generatedAt: d.generatedAt,
  app: d.app,
  trust: d.trust,
  facts,
  inferences: inferences.filter(({ basis }) => basis.length > 0 && basis.every((p) => at({ facts }, p) !== undefined)),
  handling: {
    deleteAfter: d.handling.deleteAfter,
    maxBytes: VIEW_MAX_BYTES,
    truncated: truncated.filter((pointer) => at({ facts }, pointer) !== undefined),
  },
});

/** The first view that fits, from the most items to the fewest. */
const fitting = <T>(max: number, build: (items: number) => T): T => {
  let items = max;
  let result = build(items);
  while (items > 0 && weight(result) > VIEW_MAX_BYTES) {
    items = Math.floor(items / 2);
    result = build(items);
  }
  return result;
};

/** The steps, requests and traces before an error in one list, the oldest first. */
export const timelineView = (d: Diagnostic) => {
  const { issue, occurrence, breadcrumbs, network, traces } = d.facts;
  const entries = [
    ...breadcrumbs.map((b, i) => ({ from: `/facts/breadcrumbs/${i}`, entry: { kind: "breadcrumb", link: "reported", ...b } })),
    ...network.requests.map(({ startedBeforeMs: beforeMs, ...request }, i) => ({
      from: `/facts/network/requests/${i}`,
      entry: { kind: "request", link: "same_session", beforeMs, ...request },
    })),
    ...traces.items.map(({ traceId, startedBeforeMs: beforeMs, durationMs, runningAtError, spanCount, spans }, i) => ({
      from: `/facts/traces/items/${i}`,
      entry: {
        kind: "trace",
        link: "same_session",
        beforeMs,
        durationMs,
        traceId,
        firstSpan: spans[0]?.name ?? null,
        runningAtError,
        spanCount,
      },
    })),
  ].sort((a, b) => b.entry.beforeMs - a.entry.beforeMs);
  const cut = (part: string) => d.handling.truncated.includes(part);

  return fitting(entries.length, (items) => {
    // The ones closest to the error stay.
    const kept = items === 0 ? [] : entries.slice(-items);
    const place = new Map(kept.map(({ from }, i) => [from, `/facts/timeline/${i}`]));
    const facts = {
      issue,
      occurrence,
      timeline: kept.map(({ entry }) => entry),
      omittedEntries: entries.length - kept.length,
      sources: {
        breadcrumbs: { status: breadcrumbs.length ? "available" : "none_recorded", truncated: cut("/facts/breadcrumbs") },
        requests: { status: network.status, truncated: cut("/facts/network/requests") },
        traces: { status: traces.status, truncated: cut("/facts/traces/items") },
      },
    };
    const inferences = d.inferences
      .filter(({ basis }) => basis.every((pointer) => place.has(pointer)))
      .map((inference) => ({ ...inference, basis: inference.basis.map((pointer) => place.get(pointer)!) }));
    return {
      ...view(d, facts, { inferences, truncated: kept.length < entries.length ? ["/facts/timeline"] : [] }),
      links: {
        reported: "The app sent it inside the error report",
        same_session: `${CORRELATION.method}. ${CORRELATION.caveat}`,
      },
    };
  });
};

/** The traces around an error, with the longest spans of each. */
export const tracesView = (d: Diagnostic) => {
  const { issue, occurrence, traces } = d.facts;
  const most = Math.max(0, ...traces.items.map((trace) => trace.spans.length));
  return fitting(most, (spans) => {
    const items = traces.items.map((trace) => {
      const { kept } = largest(trace.spans, spans, (span) => span.durationMs);
      return { ...trace, spans: kept, omittedSpans: trace.spanCount - kept.length };
    });
    const cut = items.flatMap((t, i) =>
      t.spans.length < traces.items[i]!.spans.length ? [`/facts/traces/items/${i}/spans`] : [],
    );
    const facts = { issue, occurrence, traces: { status: traces.status, items } };
    return {
      ...view(d, facts, { truncated: [...new Set([...d.handling.truncated, ...cut])] }),
      correlation: { certainty: "inferred", ...CORRELATION },
    };
  });
};

const pick = (record: Fields, keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, record[key] ?? null]));
const BUILD = ["artifactId", "platform", "appVersion", "buildNumber", "runtimeVersion"] as const;
const list = (value: unknown) => (Array.isArray(value) ? (value as Fields[]) : []);

/** What CI registered for the release: the files of the platform of the error, and where it was deployed. */
export const registered = (platform: string | null, release: unknown, deployments: unknown) => {
  // A file or a target without platform may be for any.
  const same = (record: Fields) => platform === null || !record.platform || record.platform === platform;
  const { releaseId, createdAt, artifacts } = release as Fields;
  const { deployments: found, next } = deployments as Fields;
  const files = list(artifacts).filter(same);
  return {
    status: "found",
    releaseId,
    createdAt,
    artifacts: files.slice(0, MAX_REGISTERED).map((file) => pick(file, BUILD)),
    omittedArtifacts: Math.max(0, files.length - MAX_REGISTERED),
    deployments: list(found)
      .slice(0, MAX_REGISTERED)
      .map((deployment) => ({
        ...pick(deployment, ["deploymentId", "environment", "createdAt"]),
        targets: list(deployment.targets)
          .filter(same)
          .slice(0, MAX_REGISTERED)
          .map((target) => pick(target, [...BUILD, "channel", "updateId"])),
      })),
    moreDeployments: next !== null && next !== undefined,
  };
};
export const DEPLOYMENTS_LIMIT = MAX_REGISTERED;

/** What the occurrence ran on, what CI registered about it and how the issue spreads over the releases. */
export const releaseView = (d: Diagnostic, registry: Fields) => {
  const { issue, occurrence, release, impact, history } = d.facts;
  const { daily: _, ...seen } = history;
  return view(d, {
    issue,
    occurrence: occurrence && { id: occurrence.id, at: occurrence.at },
    release,
    registry,
    impact: { platforms: impact.platforms, versions: impact.versions },
    history: seen,
  });
};
