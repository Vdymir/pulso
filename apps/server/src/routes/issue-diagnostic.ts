import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import type { Preparation } from "../issue-diagnostic.ts";
import { rangeOf } from "../metrics.ts";
import type { Services } from "../services.ts";
import { days, json, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** The most days of daily figures in a package. */
const MAX_DAYS = 90;

/**
 * The diagnostic package of an issue (protocol/issue-diagnostic.md), to investigate it outside Pulso. Everyone who can
 * read the issue can take it, since it says less than the issue itself, but each copy is in the audit log.
 */
export const issueDiagnosticRoutes = ({ get, requireApp }: Router, { issueDiagnostics }: Services) => {
  get(
    "/api/apps/:appId/issues/:issueId/diagnostic",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        const preparation = (yield* c.body) as Preparation | null;
        const found = a && issueDiagnostics.build(a.id, c.param("issueId"), rangeOf(Math.min(days(c), MAX_DAYS)), preparation);
        if (!found) return json({ error: "not found" }, 404);
        const name = `pulso-diagnostic-${a.id}-${found.facts.issue.id}.json`;
        return json(found).pipe(
          HttpServerResponse.setHeaders({ ...noStore, "content-disposition": `attachment; filename="${name}"` }),
        );
      }),
    {
      audit: "issue.export",
      heavy: true,
      prepare: (c) => Effect.promise(() => issueDiagnostics.prepare(c.param("appId"), c.param("issueId"))),
    },
  );
};
