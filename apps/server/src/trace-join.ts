// Puts the spans of the backends under the requests of the app. It only works with what was read before, so that both
// sides can live in different databases.
//
// The clock of a phone may be wrong by hours, so times of both sides are never compared: a span goes where its parent is.
import type { TraceAnswer } from "./distributed-trace-schemas.ts";

export interface ServerSpan {
  readonly sourceId: number;
  readonly spanId: string;
  readonly parentId: string | null;
  readonly kind: number;
  readonly startMs: number;
  readonly durationMs: number;
  readonly error: boolean;
}
export type Placing = "clock" | "centered" | "start";
export interface Placed<S extends ServerSpan> {
  readonly span: S;
  /** From the same moment as the offset of the span of the app. */
  readonly offsetMs: number;
  readonly placed: Placing;
}
export interface Joined<S extends ServerSpan> {
  /** Right under the span of the app, and then what is under them, parents first. */
  readonly entries: readonly S[];
  readonly spans: readonly Placed<S>[];
  /** What the entries took together. */
  readonly durationMs: number;
}
const CONSUMER = 5;

export const groupBy = <T>(items: Iterable<T>, keyOf: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
};

const place = (parentOffset: number, parentMs: number, ownMs: number): { offsetMs: number; placed: Placing } =>
  ownMs <= parentMs
    ? { offsetMs: parentOffset + (parentMs - ownMs) / 2, placed: "centered" }
    : { offsetMs: parentOffset, placed: "start" };

/** Time in which at least one of them was running. */
const covered = (spans: readonly ServerSpan[]) => {
  let [sum, until] = [0, Number.NEGATIVE_INFINITY];
  for (const { startMs, durationMs } of spans.toSorted((a, b) => a.startMs - b.startMs)) {
    sum += Math.max(0, startMs + durationMs - Math.max(startMs, until));
    until = Math.max(until, startMs + durationMs);
  }
  return sum;
};

const keyOf = (s: ServerSpan) => `${s.sourceId}:${s.spanId}`;

export const createJoiner = <S extends ServerSpan>(spans: readonly S[]) => {
  const byId = groupBy(spans, (s) => s.spanId);
  const children = new Map<string, S[]>();
  /** Under a parent that did not come from any backend: maybe one of the app. */
  const orphans = new Map<string, S[]>();
  const roots: S[] = [];
  const push = (into: Map<string, S[]>, key: string, s: S) => {
    const list = into.get(key);
    if (list) list.push(s);
    else into.set(key, [s]);
  };
  for (const s of spans) {
    if (s.parentId === null) roots.push(s);
    else {
      // A span of a backend goes before one of the app with the same id, which anybody with the public key can send.
      const parents = (byId.get(s.parentId) ?? []).filter((p) => p !== s);
      const parent = parents.find((p) => p.sourceId === s.sourceId) ?? parents[0];
      if (parent) push(children, keyOf(parent), s);
      else push(orphans, s.parentId, s);
    }
  }

  const seen = new Set<S>();
  const under = (first: readonly Placed<S>[]) => {
    const placed: Placed<S>[] = [];
    const stack = first.toReversed();
    for (let next = stack.pop(); next; next = stack.pop()) {
      const parent = next;
      if (seen.has(parent.span)) continue;
      seen.add(parent.span);
      placed.push(parent);
      const own = (children.get(keyOf(parent.span)) ?? []).map((span): Placed<S> => {
        const after = span.startMs - parent.span.startMs;
        const fits = after + span.durationMs <= parent.span.durationMs;
        // Work that was queued may begin once its parent is over.
        const agrees = after >= 0 && (fits || span.sourceId === parent.span.sourceId || span.kind === CONSUMER);
        return agrees
          ? { span, offsetMs: parent.offsetMs + after, placed: "clock" }
          : { span, ...place(parent.offsetMs, parent.span.durationMs, span.durationMs) };
      });
      stack.push(...own.sort((a, b) => a.offsetMs - b.offsetMs).reverse());
    }
    return placed;
  };

  /** What is under a span of the app. Null when nothing is. */
  const take = (spanId: string, offsetMs: number, durationMs: number): Joined<S> | null => {
    const entries = (orphans.get(spanId) ?? []).filter((s) => !seen.has(s)).sort((a, b) => a.startMs - b.startMs);
    if (entries.length === 0) return null;
    const start = entries[0]!.startMs;
    const whole = Math.max(...entries.map((s) => s.startMs + s.durationMs)) - start;
    // Attempts of one request keep the distance between them, unless their clocks say what cannot be.
    const together = whole <= durationMs;
    const block = place(offsetMs, durationMs, whole);
    const spans = under(
      entries.map((span) =>
        together
          ? { span, offsetMs: block.offsetMs + span.startMs - start, placed: "centered" }
          : { span, ...place(offsetMs, durationMs, span.durationMs) },
      ),
    );
    return { entries, spans, durationMs: together ? covered(entries) : Math.max(...entries.map((s) => s.durationMs)) };
  };

  /** Everything that no `take` took, by its own clock. */
  const rest = () => {
    const left = spans.filter((s) => !seen.has(s));
    if (left.length === 0) return null;
    const startMs = left.reduce((min, s) => Math.min(min, s.startMs), Infinity);
    const top = [...roots, ...[...orphans.values()].flat()].filter((s) => !seen.has(s));
    const first = (list: readonly S[]) =>
      under(
        list
          .toSorted((a, b) => a.startMs - b.startMs)
          .map((span) => ({ span, offsetMs: span.startMs - startMs, placed: "clock" })),
      );
    const placed = first(top);
    // Spans that are each other's parents have no top.
    for (const s of left) if (!seen.has(s)) placed.push(...first([s]));
    return { startMs, top, spans: placed };
  };

  return { take, rest };
};

/** Was it the network or the backend? What both sides say about one request, and never more than that. */
export const answerOf = (request: {
  readonly httpStatus: number | null;
  readonly durationMs: number;
  readonly backendMs: number;
  readonly backendFailed: boolean;
}): TraceAnswer => {
  const { httpStatus, durationMs, backendMs, backendFailed } = request;
  if (httpStatus === 0) return "lost_after_backend";
  if (httpStatus !== null && httpStatus >= 500) return backendFailed ? "backend_failed" : "failed_between";
  if (durationMs <= 0 || backendMs > durationMs) return "unknown";
  const share = backendMs / durationMs;
  return share >= 2 / 3 ? "mostly_backend" : share <= 1 / 3 ? "mostly_outside" : "both";
};
