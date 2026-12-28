// Reads the recommendations of an app outside a request, in a query worker when the server has them, so that a slow
// report does not hold back the SDKs that are sending data.
import { Effect } from "effect";
import type { Config } from "./config.ts";
import { parse } from "./db.ts";
import type { Recommendation, RecommendationList, ReleaseRecommendations } from "./release-recommendation.ts";

const LIST = "/api/apps/:appId/release-recommendations";

export const createReleaseReader = (
  recommendations: ReleaseRecommendations,
  { queries, publicUrl }: Pick<Config, "publicUrl" | "queries">,
) => {
  const read = Effect.fn("releases.read")(function* (appId: string) {
    if (!queries) return yield* recommendations.list(appId);
    const path = LIST.replace(":appId", encodeURIComponent(appId));
    const answer = yield* Effect.promise((signal) =>
      queries.run(
        {
          method: "GET",
          route: LIST,
          url: new URL(path, publicUrl).href,
          params: { appId },
          principal: null,
          body: new Uint8Array(),
        },
        signal,
      ),
    );
    if (answer.status !== 200) return yield* Effect.die(new Error(`The recommendations answered ${answer.status}`));
    const body = parse<RecommendationList>(new TextDecoder().decode(answer.body));
    return body ?? (yield* Effect.die(new Error("The recommendations could not be read")));
  });

  /** While the report ran, somebody may have changed the rollout, and then it speaks of something else. */
  const isCurrent = (appId: string, { update }: Recommendation) => {
    if (!update) return false;
    const stored = recommendations.update(appId, update.id);
    return (stored?.revision ?? null) === (update.rollout?.revision ?? null);
  };
  return { read, isCurrent };
};
export type ReleaseReader = ReturnType<typeof createReleaseReader>;
