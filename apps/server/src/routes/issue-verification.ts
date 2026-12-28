import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { FixProblem } from "../issue-fix.ts";
import { issueFixReviewSchema } from "../issue-verification-schemas.ts";
import type { Services } from "../services.ts";
import { issueOf, json, noStore } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);

/**
 * Whether a fix worked (protocol/issue-verification.md). Reading it changes nothing, and neither route touches the status
 * of the issue: the second one only keeps what people corrected of the evidence.
 */
export const issueVerificationRoutes = ({ add, requireApp, scoped }: Router, { issueVerification }: Services) => {
  scoped(
    "issues/:issueId/fixes/:fixId/verification",
    (c, a) => {
      const found = issueVerification.verify(a.id, c.param("issueId"), c.param("fixId"));
      return found ? json(found).pipe(HttpServerResponse.setHeaders(noStore)) : notFound();
    },
    { heavy: true },
  );

  add(
    "PATCH",
    "/api/apps/:appId/issues/:issueId/fixes/:fixId/verification",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const body = issueFixReviewSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = issueVerification.review(a.id, c.param("issueId"), c.param("fixId"), body.data);
        if (!result) return notFound();
        if (result instanceof FixProblem) {
          const { error, revision } = result;
          return json({ error, ...(revision === undefined ? {} : { revision }) }, 409);
        }
        const { review, changed } = result;
        c.audit.skip = !changed;
        // The names of the flows come from telemetry, so the audit log only keeps for which platforms they are.
        c.audit.details = {
          fixId: c.param("fixId"),
          revision: review.revision,
          flows: review.flows.map((f) => f.platform),
          dismissed: review.dismissed,
        };
        return json(review);
      }),
    { limit: 20_000, audit: "issue.fix.review", finishes: true },
  );
};
