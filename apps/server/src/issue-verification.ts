// Whether a fix worked, from what later telemetry says. Everything is computed on each read, in a query worker: a verdict
// is never stored, and it never changes the issue. It describes what was seen, not its cause: a release has other
// changes too. See protocol/issue-verification.md.
import { type DB, snapshot } from "./db.ts";
import type { ExternalIncident } from "./external-incidents.ts";
import { createKeptSince, NOTICE } from "./issue-diagnostic.ts";
import { createCleaner } from "./issue-diagnostic-privacy.ts";
import type { createIssueFixes } from "./issue-fix.ts";
import { type Basis, createFixCode, type FixCode, type Identity, IDENTITY, identityKey } from "./issue-verification-code.ts";
import { createIssueErrors, type ErrorRow, type Side } from "./issue-verification-errors.ts";
import { type Exposure, isSomebody, readExposure } from "./issue-verification-exposure.ts";
import { createFlows, type FlowProblem, MIN_FLOW_PEOPLE } from "./issue-verification-flow.ts";
import { judgePlatform } from "./issue-verification-platform.ts";
import { createFixReviews, type Review } from "./issue-verification-review.ts";
import {
  type CodeRow,
  type Flow,
  type IssueFixVerification,
  MAX_LISTED,
  type PlatformVerdict,
  type Reason,
} from "./issue-verification-schemas.ts";
import { createSuccessors, type FixedPlatform } from "./issue-verification-successors.ts";
import { reader, round } from "./metrics-base.ts";
import type { Privacy } from "./privacy.ts";
import { CONFIDENCE } from "./release-comparison-stats.ts";
import type { ReleaseRecommendations } from "./release-recommendation.ts";
import type { RecommendationSettings } from "./release-recommendation-schemas.ts";
import { DAY } from "./util.ts";

const HOUR = 3_600_000;
/** How long after it was registered a fix may be seen for the first time. */
const SEEN_DAYS = 90;
/** The most days that are read after that while people get the fix. */
const ROLLOUT_DAYS = 90;
const MAX_PLATFORMS = 10;

type Seen = Identity & { platform: string; first: number; sessions: number };
const EMPTY: Omit<PlatformVerdict, "platform" | "state" | "reasons" | "code"> = {
  basis: null,
  blockers: [],
  firstSeen: null,
  errorsWithFix: 0,
  verifiedAt: null,
  regressedAt: null,
  plan: null,
  exposure: null,
  flow: null,
  flowProblem: null,
  before: null,
  withFix: null,
  meanwhile: null,
  expected: null,
  difference: null,
  neededDays: null,
  incidents: [],
};
const KINDS = ["fix", "declared", "unknown", "later", "before"] as const satisfies CodeRow["kind"][];

export const createIssueVerification = (
  db: DB,
  {
    fixes,
    privacy,
    recommendations,
    now,
  }: {
    fixes: ReturnType<typeof createIssueFixes>;
    privacy: Privacy;
    recommendations: Pick<ReleaseRecommendations, "settings" | "incidents">;
    now: () => number;
  },
) => {
  const { get } = reader(db);
  const reviews = createFixReviews(db, now);
  const code = createFixCode(db);
  const errorsOf = createIssueErrors(db);
  const flows = createFlows(db);
  const successorsOf = createSuccessors(db);
  const keptSince = createKeptSince(privacy, now);
  // One row for each thing that ran, so that the rest can be told apart without reading any session again.
  const seenRows = db.prepare(
    `SELECT platform, ${IDENTITY}, MIN(started_at) first, COUNT(*) sessions FROM sessions
     WHERE app_id = ? AND started_at BETWEEN ? AND ? AND platform IS NOT NULL GROUP BY platform, ${IDENTITY}`,
  );

  interface Context {
    appId: string;
    issue: { id: string; first_seen: number };
    fix: FixCode;
    review: Review;
    settings: RecommendationSettings;
    kept: number;
    at: number;
    family: number;
    clean: ReturnType<typeof createCleaner>;
  }
  type Placed = {
    platform: string;
    basis: Basis;
    firstSeen: number;
    from: number;
    expired: boolean;
    errors: ErrorRow[];
    kindOf: (x: Identity, ts: number) => CodeRow["kind"];
    placeOf: ReturnType<FixCode["classifier"]>;
    code: CodeRow[];
  };

  /** What ran on the platform, and which of it has the fix. */
  const place = (c: Context, platform: string, seen: readonly Seen[]): Placed | PlatformVerdict => {
    const { fix, issue, settings, at } = c;
    const nothing = (reason: Reason): PlatformVerdict => ({
      ...EMPTY,
      platform: c.clean.identifier(platform) ?? "",
      state: "not_observed",
      reasons: [reason],
      code: [],
    });
    if (fix.since === null) return nothing(fix.contradicted ? "affected_commit" : "no_deployment");
    const placeOf = fix.classifier(platform, seen);
    const groups = errorsOf.groups(issue.id, platform, Math.max(c.kept, fix.since - DAY - settings.evaluationDays * DAY));
    const firstOf = (basis: Basis) =>
      Math.min(
        ...seen.filter((x) => placeOf(x) === basis).map((x) => x.first),
        ...groups.filter((x) => placeOf(x) === basis).map((x) => x.ts),
      );
    const basis = (["commit", "declared"] as const).find((b) => Number.isFinite(firstOf(b)));
    if (!basis) {
      if (fix.platforms.length > 0 && !fix.platforms.includes(platform)) return nothing("no_deployment");
      return nothing(fix.describes(platform) ? "not_seen" : "cannot_join");
    }
    // Nobody ran it long before it was registered: that is a clock that is behind.
    const firstSeen = Math.min(Math.max(firstOf(basis), fix.since - DAY), at);
    const wanted = firstSeen - settings.evaluationDays * DAY;
    // The first error is what opened the issue. Counting from it would find the rate too high.
    const from = Math.min(Math.max(wanted, issue.first_seen + 1, c.kept), firstSeen);

    const firsts = new Map(seen.map((x) => [identityKey(x), x.first]));
    const kindOf = (x: Identity, ts: number): CodeRow["kind"] => {
      const own = placeOf(x);
      if (own === "commit") return "fix";
      if (own === "declared") return "declared";
      if (ts < firstSeen) return "before";
      if (own === "unknown") return "unknown";
      return (firsts.get(identityKey(x)) ?? ts) < firstSeen ? "before" : "later";
    };
    const errors = groups.map((x): ErrorRow => {
      const kind = kindOf(x, x.ts);
      const isFix = kind === (basis === "commit" ? "fix" : "declared");
      const side: Side | null = isFix
        ? "withFix"
        : kind === "before" && x.ts < firstSeen
          ? x.ts >= from
            ? "before"
            : null
          : kind === "before"
            ? "meanwhile"
            : null;
      return { ...x, side };
    });

    const rows = new Map<string, CodeRow>();
    const rowOf = (x: Identity, ts: number) => {
      const key = identityKey(x);
      let row = rows.get(key);
      if (!row)
        rows.set(
          key,
          (row = {
            kind: kindOf(x, Math.max(ts, firstSeen)),
            appVersion: c.clean.identifier(x.app_version),
            buildNumber: c.clean.identifier(x.build_number),
            updateId: x.update_id === null ? null : x.update_id.slice(0, 80),
            releaseId: c.clean.identifier(x.release_id),
            deploymentId: c.clean.identifier(x.deployment_id),
            sessions: 0,
            errors: 0,
            lastError: null,
          }),
        );
      return row;
    };
    for (const x of seen) rowOf(x, x.first).sessions += x.sessions;
    for (const x of errors) {
      if (x.side !== "withFix" && x.ts < firstSeen) continue;
      const row = rowOf(x, x.ts);
      row.errors += x.n;
      row.lastError = Math.max(row.lastError ?? 0, x.last);
    }
    const listed = [...rows.values()].sort(
      (a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.errors - a.errors || b.sessions - a.sessions,
    );
    return { platform, basis, firstSeen, from, expired: c.kept > wanted, errors, kindOf, placeOf, code: listed };
  };

  const measure = (c: Context, p: Placed) => {
    const { appId, issue, settings, at } = c;
    const { platform, firstSeen, from } = p;
    const range = { from: p.from, to: firstSeen - 1, coverage: settings.minCoverage };
    const chosen = c.review.flows.find((f) => f.platform === platform);
    const found = chosen ? { flow: { kind: chosen.kind, name: chosen.name } } : flows.find(appId, issue.id, platform, range);
    const until = Math.min(at + HOUR, firstSeen + (ROLLOUT_DAYS + settings.evaluationDays) * DAY);
    const read = (flow: Flow | null): Exposure =>
      readExposure(flows.exposures(appId, platform, flow, from, until), p.errors, {
        sideOf: (x) => {
          const kind = p.kindOf(x, x.ts);
          if (kind === "fix") return p.basis === "commit" ? "withFix" : "later";
          if (kind === "declared") return p.basis === "declared" ? "withFix" : "later";
          return kind === "before" ? (x.ts < firstSeen ? "before" : "meanwhile") : kind;
        },
        firstSeen,
        minUsers: settings.minUsers,
        evaluationDays: settings.evaluationDays,
        now: at,
        general: flow === null,
      });

    let problem: FlowProblem | null = "problem" in found ? found.problem : null;
    let flow: PlatformVerdict["flow"] = null;
    if ("flow" in found) {
      const exposure = read(found.flow);
      const linked = exposure.linked.before;
      const own = [...linked, ...exposure.apart.before.filter((x) => isSomebody(x.person))];
      const precedes = own.length > 0 ? linked.length / own.length : null;
      flow = {
        kind: found.flow.kind,
        name: c.clean.text(found.flow.name, 120),
        source: chosen ? "chosen" : "found",
        precedes: round(precedes, 4),
      };
      if (new Set(own.map((x) => x.person)).size < MIN_FLOW_PEOPLE)
        problem = own.length === 0 ? "errors_without_person" : "few_errors";
      else if (precedes! < settings.minCoverage) problem = "misses_errors";
      else return { exposure, flow, problem: null };
    }
    return { exposure: read(null), flow, problem };
  };

  const verify = (appId: string, issueId: string, fixId: string): IssueFixVerification | null =>
    snapshot(db, () => {
      const attempt = fixes.list(appId, issueId)?.fixes.find((f) => f.fixId === fixId);
      if (!attempt) return null;
      const issue = get("SELECT id, type, message, culprit, first_seen FROM issues WHERE id = ?", issueId) as {
        id: string;
        type: string;
        message: string;
        culprit: string | null;
        first_seen: number;
      };
      const at = now();
      const settings = recommendations.settings(appId);
      const keeps = keptSince(appId);
      const kept = Math.max(keeps.analytics, keeps.errors);
      const fix = code.load(appId, attempt);
      const review = reviews.get(issueId, fixId);
      const clean = createCleaner({ extraKeys: privacy.settings(appId).scrubKeys });

      const happened = errorsOf.platforms(issueId, keeps.errors);
      const named = happened.flatMap((x) => (x.platform === null ? [] : [x.platform]));
      // Where the issue happened. When nothing of it is left, where the fix is.
      const names = (named.length > 0 ? named : fix.platforms).slice(0, MAX_PLATFORMS);
      const seen =
        fix.since === null
          ? []
          : (seenRows.all(
              appId,
              Math.max(kept, fix.since - (1 + settings.evaluationDays) * DAY),
              Math.min(at + HOUR, fix.since + SEEN_DAYS * DAY),
            ) as unknown as Seen[]);
      const context: Context = { appId, issue, fix, review, settings, kept, at, family: Math.max(names.length, 1), clean };
      const placed = names.map((platform) =>
        place(
          context,
          platform,
          seen.filter((x) => x.platform === platform),
        ),
      );

      const fixed = new Map<string, FixedPlatform>();
      for (const p of placed)
        if ("placeOf" in p)
          fixed.set(p.platform, {
            firstSeen: p.firstSeen,
            hasFix: (x) => p.placeOf(x) !== "other",
            isOther: (x) => p.placeOf(x) === "other",
          });
      const successors = successorsOf.find(appId, issue, fixed, review.dismissed, clean);
      const pending = successors.filter((s) => !s.dismissed);

      const platforms = placed.map((p): PlatformVerdict => {
        if (!("placeOf" in p)) return p;
        const { exposure, flow, problem } = measure(context, p);
        const withFix = p.errors.filter((x) => x.side === "withFix");
        const end = exposure.plan?.readUntil ?? at;
        const incidents = recommendations.incidents.during(appId, p.platform, p.from, end);
        const unknown = p.errors.filter((x) => p.kindOf(x, x.ts) === "unknown").map((x) => x.ts);
        const alike = pending.filter((s) => s.platforms.includes(p.platform)).map((s) => s.firstSeen);
        const first = (moments: number[]) => (moments.length > 0 ? Math.min(...moments) : null);
        const verdict = judgePlatform({
          basis: p.basis,
          firstSeen: p.firstSeen,
          from: p.from,
          expired: p.expired,
          exposure,
          isFlow: problem === null,
          errorsWithFix: {
            total: withFix.reduce((sum, x) => sum + x.n, 0),
            after: (moment) => first(withFix.filter((x) => x.last > moment).map((x) => (x.ts > moment ? x.ts : x.last))),
          },
          unknownErrorAt: first(unknown),
          successorAt: first(alike),
          incidents,
          settings,
          family: context.family,
          now: at,
        });
        return {
          platform: clean.identifier(p.platform) ?? "",
          basis: p.basis,
          firstSeen: p.firstSeen,
          errorsWithFix: withFix.reduce((sum, x) => sum + x.n, 0),
          exposure: problem === null ? "flow" : "general",
          flow,
          flowProblem: problem,
          incidents: incidents.slice(0, MAX_LISTED).map(incidentOf),
          code: p.code.slice(0, MAX_LISTED),
          ...verdict,
        };
      });

      return {
        issueId,
        fixId,
        generatedAt: at,
        trust: {
          telemetry: "untrusted",
          paths: ["/platforms", "/successors"],
          notice: NOTICE.replace("/facts and /inferences", "/platforms and /successors"),
        },
        confidence: CONFIDENCE,
        settings: {
          evaluationDays: settings.evaluationDays,
          minUsers: settings.minUsers,
          minHours: settings.minHours,
          minCoverage: settings.minCoverage,
        },
        review,
        platforms,
        successors: successors.slice(0, MAX_LISTED),
        pendingSuccessors: pending.length,
        errorsWithoutPlatform: happened.find((x) => x.platform === null)?.n ?? 0,
      };
    });

  return { verify, review: reviews.save };
};
const incidentOf = ({ title, startedAt, endedAt }: ExternalIncident) => ({ title, startedAt, endedAt });
