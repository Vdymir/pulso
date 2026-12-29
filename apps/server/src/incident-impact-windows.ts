// When an outage is measured, and the same hours of which days before it. Nothing here looks at errors or requests, so the
// days are never chosen by what they would show.
import { IMPACT_LIMITS as LIMITS, type Limit } from "./incident-impact-schemas.ts";
import { DAY } from "./util.ts";

const MINUTE = 60_000;
export type Span = { from: number; to: number };
export type Phase = "outage" | "before" | "after";
export interface Windows {
  outage: Span[];
  before: Span | null;
  after: Span | null;
}
/** After the first success, requests that were waiting still fail. */
const GRACE_MS = 10 * MINUTE;
const SIDE_MS = { least: 15 * MINUTE, most: 60 * MINUTE };

export interface Outage {
  startedAt: number;
  startedExact: boolean;
  lastOkAt: number | null;
  /** The last moment that a check knows about, while it is open. */
  seenUntil: number;
  endedAt: number | null;
  recovered: boolean;
  upMs: number;
  unobservedMs: number;
  intervalMs: number;
  timeline: readonly { kind: string; at: number; from?: number | undefined }[];
}

/** Takes some time out of a list of spans. */
const without = (spans: readonly Span[], out: Span) =>
  spans.flatMap((x) =>
    out.to <= x.from || out.from >= x.to
      ? [x]
      : [
          { from: x.from, to: out.from },
          { from: out.to, to: x.to },
        ].filter((y) => y.to > y.from),
  );
const clip = (spans: readonly Span[], to: number) =>
  spans.filter((x) => x.from < to).map((x) => ({ from: x.from, to: Math.min(x.to, to) }));

/** The parts of an outage that checks saw, up to the first hours, and up to the last checkpoint while it is open. */
export const outageOf = (x: Outage): { spans: Span[]; limits: Limit[] } => {
  const limits: Limit[] = [];
  const end = x.endedAt ?? x.seenUntil;
  let until = end;
  if (x.endedAt === null) {
    const last = LIMITS.checkpointsMs.findLast((ms) => ms <= end - x.startedAt);
    if (last === undefined) return { spans: [], limits: ["too_soon"] };
    until = x.startedAt + last;
  }
  if (end - x.startedAt > LIMITS.outageMs) {
    limits.push("first_hours");
    until = Math.min(until, x.startedAt + LIMITS.outageMs);
  }
  let spans: Span[] = [{ from: x.startedAt, to: end }];
  let [upSince, left]: [number | null, number] = [null, 0];
  for (const entry of x.timeline) {
    if (entry.kind === "recovered") upSince = entry.at;
    const out =
      entry.kind === "reopened" && upSince !== null
        ? { from: upSince, to: entry.at }
        : entry.kind === "unobserved" && entry.from !== undefined
          ? { from: entry.from, to: entry.at }
          : null;
    if (!out) continue;
    spans = without(spans, out);
    left += out.to - out.from;
  }
  if (x.unobservedMs > 0) limits.push("not_observed");
  // The timeline forgets its oldest entries, and then some time up would count as an outage.
  if (!x.startedExact || left < x.upMs * 0.9) limits.push("imprecise_times");
  return { spans: clip(spans, until).filter((s) => s.to > s.from), limits };
};

/** What surrounds the outage. The time between the last good check and the first failure belongs to neither side. */
export const windowsOf = (x: Outage, spans: readonly Span[], cutMs: number, narrow: boolean, now: number): Windows => {
  const outage = clip(spans, x.startedAt + cutMs);
  const lasted = (outage.at(-1)?.to ?? x.startedAt) - x.startedAt;
  const side = Math.min(SIDE_MS.most, narrow ? Math.max(lasted, MINUTE) : Math.max(SIDE_MS.least, lasted));
  const good = Math.min(x.lastOkAt ?? Infinity, x.startedAt - x.intervalMs);
  // A success from long ago says little about when it began.
  const until = Math.max(good, x.startedAt - 3 * x.intervalMs);
  const from = (x.endedAt ?? Infinity) + GRACE_MS;
  return {
    outage,
    before: x.startedExact ? { from: until - side, to: until } : null,
    after: x.recovered && from + side <= now ? { from, to: from + side } : null,
  };
};

export const extentOf = (w: Windows): Span => ({
  from: w.before?.from ?? w.outage[0]!.from,
  to: w.after?.to ?? w.outage.at(-1)!.to,
});
export const shift = (x: Span, days: number): Span => ({ from: x.from - days * DAY, to: x.to - days * DAY });

/** Which part of a day a moment belongs to. `day` 0 is the one of the outage. */
export const phasesOf = (w: Windows) => {
  const isIn = (x: Span | null, from: number, to: number) => x !== null && from < x.to && to >= x.from;
  return (day: number, from: number, to = from): Phase[] => {
    const [a, b] = [from + day * DAY, to + day * DAY];
    const found: Phase[] = [];
    if (w.outage.some((x) => isIn(x, a, b))) found.push("outage");
    if (isIn(w.before, a, b)) found.push("before");
    if (isIn(w.after, a, b)) found.push("after");
    return found;
  };
};

/** The days before in the order that they are preferred: first the same day of the week, then the newest. */
export const candidateDays = () => {
  const days = Array.from({ length: LIMITS.candidateDays }, (_, i) => i + 1);
  return [...days.filter((d) => d % 7 === 0), ...days.filter((d) => d % 7 !== 0)];
};
