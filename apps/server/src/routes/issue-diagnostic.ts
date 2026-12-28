import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import type { Preparation } from "../issue-diagnostic.ts";
import { DIAGNOSTIC_MAX_BYTES, DIAGNOSTIC_MIN_BYTES } from "../issue-diagnostic-schemas.ts";
import { OCCURRENCES_MAX } from "../issue-occurrences-schemas.ts";
import { rangeOf } from "../metrics.ts";
import type { Services } from "../services.ts";
import { type Ctx, days, json, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** The most days of daily figures in a package. */
const MAX_DAYS = 90;
const DEFAULT_OCCURRENCES = 5;

/** A whole number of the query, taken to the nearest one allowed. */
const between = (c: Ctx, name: string, min: number, max: number, fallback: number) =>
  Math.min(Math.max(Math.round(Number(c.query(name) ?? fallback)) || fallback, min), max);

/**
 * The diagnostic package of an issue (protocol/issue-diagnostic.md), to investigate it outside Pulso. Everyone who can
 * read the issue can take it, since it says less than the issue itself, but each copy is in the audit log.
 */
export const issueDiagnosticRoutes = ({ get, requireApp, scoped }: Router, { issueDiagnostics, issueOccurrences }: Services) => {
  get(
    "/api/apps/:appId/issues/:issueId/diagnostic",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const preparation = (yield* c.body) as Preparation | null;
        const found =
          a &&
          issueDiagnostics.build(a.id, c.param("issueId"), {
            range: rangeOf(Math.min(days(c), MAX_DAYS)),
            preparation,
            occurrence: c.query("occurrence"),
            maxBytes: between(c, "maxBytes", DIAGNOSTIC_MIN_BYTES, DIAGNOSTIC_MAX_BYTES, DIAGNOSTIC_MAX_BYTES),
          });
        if (!found) return json({ error: "not found" }, 404);
        const name = `pulso-diagnostic-${a.id}-${found.facts.issue.id}.json`;
        return json(found).pipe(
          HttpServerResponse.setHeaders({ ...noStore, "content-disposition": `attachment; filename="${name}"` }),
        );
      }),
    {
      audit: "issue.export",
      heavy: true,
      prepare: (c) => Effect.promise(() => issueDiagnostics.prepare(c.param("appId"), c.param("issueId"), c.query("occurrence"))),
    },
  );

  /** Which occurrences of an issue are worth a diagnostic. It takes telemetry out of Pulso too, so it is audited the same. */
  scoped(
    "issues/:issueId/occurrences",
    (c, a) => {
      const limit = between(c, "limit", 1, OCCURRENCES_MAX, DEFAULT_OCCURRENCES);
      const found = issueOccurrences.list(a.id, c.param("issueId"), limit);
      return found ? json(found).pipe(HttpServerResponse.setHeaders(noStore)) : json({ error: "not found" }, 404);
    },
    { audit: "issue.export", heavy: true },
  );
};
