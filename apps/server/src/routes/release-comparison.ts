import { Effect } from "effect";
import { rangeOf } from "../metrics.ts";
import { comparisonInput } from "../release-comparison-schemas.ts";
import type { Services } from "../services.ts";
import { days, issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

/** Two releases side by side (protocol/release-comparison.md). Both routes only read. */
export const releaseComparisonRoutes = ({ add, requireApp, report }: Router, { releaseComparison }: Services) => {
  report("release-comparison/options", (c, a) => json(releaseComparison.options(a.id, rangeOf(days(c)))));

  add(
    "POST",
    "/api/apps/:appId/release-comparison",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const input = comparisonInput.safeParse(yield* c.body);
        if (!input.success) return json({ error: "Invalid release comparison", detail: issueOf(input.error) ?? null }, 400);
        if (releaseComparison.startsLater(input.data))
          return json({ error: "Invalid release comparison", detail: "window: it has not started yet" }, 400);
        return json(releaseComparison.compare(a.id, input.data));
      }),
    { guard: "read", heavy: true, limit: 100_000 },
  );
};
