import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { FixProblem } from "../issue-fix.ts";
import { FACTS, fixIdSchema, issueFixSchema } from "../issue-fix-schemas.ts";
import type { Services } from "../services.ts";
import { issueOf, json, noContent, noStore } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);

/**
 * The attempts to fix an issue (protocol/issue-fix.md). They are information next to the issue: no route here changes its
 * status, and nothing that a request names is opened, fetched or run.
 */
export const issueFixRoutes = ({ add, requireApp, scoped }: Router, { issueFixes }: Services) => {
  const path = "/api/apps/:appId/issues/:issueId/fixes/:fixId";

  scoped(
    "issues/:issueId/fixes",
    (c, a) => {
      const found = issueFixes.list(a.id, c.param("issueId"));
      return found ? json(found).pipe(HttpServerResponse.setHeaders(noStore)) : notFound();
    },
    // Whoever reports can check what is there. It has nothing from devices.
    { guard: ["read", "write"] },
  );

  add(
    "PATCH",
    path,
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const id = fixIdSchema.safeParse(c.param("fixId"));
        if (!id.success) return json({ error: `fixId: ${issueOf(id.error)}` }, 400);
        const body = issueFixSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = issueFixes.report(a.id, c.param("issueId"), id.data, body.data);
        if (!result) return notFound();
        if (result instanceof FixProblem) {
          const { error, conflicts, revision } = result;
          return json({ error, ...(conflicts ? { conflicts } : {}), ...(revision ? { revision } : {}) }, 409);
        }
        const { fix, created, changed, replaced } = result;
        c.audit.skip = changed.length === 0;
        c.audit.details = { fixId: fix.fixId, revision: fix.revision, created, reported: changed, replaced };
        return json(fix, created ? 201 : 200);
      }),
    // `finishes`: what was stored must reach the audit log, also when CI hangs up.
    { limit: 20_000, audit: "issue.fix.report", finishes: true },
  );

  add(
    "DELETE",
    path,
    (c) => {
      const removed = issueFixes.remove(c.param("appId"), c.param("issueId"), c.param("fixId"));
      if (!removed) return notFound();
      const { fixId, revision, reported } = removed;
      c.audit.details = { fixId, revision, reported: FACTS.filter((name) => reported[name] !== null) };
      return noContent();
    },
    { guard: "manage", audit: "issue.fix.delete" },
  );
};
