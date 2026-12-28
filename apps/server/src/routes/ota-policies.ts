import { Effect } from "effect";
import type { Principal } from "../access.ts";
import { otaPolicySchema } from "../ota-policy-schemas.ts";
import { OtaProblem } from "../ota-problem.ts";
import { channelSchema } from "../ota-schemas.ts";
import type { Services } from "../services.ts";
import { issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

const notFound = () => json({ error: "not found" }, 404);
const nameOf = (principal: Principal | null) => principal?.name ?? "?";

/** Who lets Pulso pause rollouts by itself, and what it decided (protocol/ota-policies.md). */
export const otaPolicyRoutes = ({ add, requireApp, scoped }: Router, { otaPolicies }: Services) => {
  scoped("ota/policies", (_c, a) => json(otaPolicies.describe(a.id)));
  scoped("ota/policies/decisions", (c, a) => json({ decisions: otaPolicies.decisions(a.id, c.query("updateId") ?? null) }));

  add(
    "PUT",
    "/api/apps/:appId/ota/policies/:channel",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return notFound();
        const channel = channelSchema.safeParse(c.param("channel"));
        if (!channel.success) return json({ error: issueOf(channel.error) }, 400);
        const body = otaPolicySchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = otaPolicies.approve(a.id, channel.data, body.data, nameOf(c.principal));
        if (result instanceof OtaProblem) return json({ error: result.error }, result.status);
        const { changed, policy } = result;
        c.audit.skip = !changed;
        c.audit.target = policy.channel;
        c.audit.details = { mode: policy.mode, revision: policy.revision, settingsId: body.data.settingsId };
        return json(policy);
      }),
    { guard: "manage", audit: "ota.policy.approve", limit: 10_000, finishes: true },
  );

  add(
    "DELETE",
    "/api/apps/:appId/ota/policies/:channel",
    (c) => {
      const a = requireApp(c);
      const result = a && otaPolicies.revoke(a.id, c.param("channel"), nameOf(c.principal));
      if (!result) return notFound();
      const { changed, policy } = result;
      c.audit.skip = !changed;
      c.audit.target = policy.channel;
      c.audit.details = { mode: policy.mode, revision: policy.revision };
      return json(policy);
    },
    // Whoever may pause a rollout may also stop Pulso from doing it.
    { guard: ["ota", "manage"], audit: "ota.policy.revoke", finishes: true },
  );
};
