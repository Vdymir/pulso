// Reads what Pulso recommends for one OTA update, and checks after an approval that it still holds. It changes nothing.
//
//   node scripts/ota-review.mjs UPDATE_ID > review.json   # what to approve, as JSON. The summary goes to stderr
//   node scripts/ota-review.mjs UPDATE_ID review.json     # fails if anything is different now
//
// Needs PULSO_ENDPOINT, PULSO_APP and PULSO_API_TOKEN, a token with only the `read` scope.
import { readFileSync } from "node:fs";

const [updateId, approved] = process.argv.slice(2);
const { PULSO_ENDPOINT, PULSO_APP, PULSO_API_TOKEN } = process.env;
if (!updateId || !PULSO_ENDPOINT || !PULSO_APP || !PULSO_API_TOKEN)
  throw Error("Usage: PULSO_ENDPOINT=… PULSO_APP=… PULSO_API_TOKEN=… node scripts/ota-review.mjs UPDATE_ID [review.json]");

const url = `${PULSO_ENDPOINT.replace(/\/+$/, "")}/api/apps/${encodeURIComponent(PULSO_APP)}/release-recommendations`;
const response = await fetch(url, { headers: { authorization: `Bearer ${PULSO_API_TOKEN}` } });
if (!response.ok) throw Error(`Pulso answered ${response.status}`);
const { recommendations } = await response.json();
const found = recommendations.find((x) => x.update?.id === updateId.toLowerCase());
if (!found) throw Error(`Pulso is not evaluating update ${updateId}: it is not the newest one, or its evaluation is over`);

const { action, reasons, holds, platform, plan, update, rollback } = found;
const { rollout } = update;
/** The only two steps that this example can prepare. A person approves both. Anything else is left to people. */
const step =
  action === "continue" && rollout?.status === "active"
    ? "raise"
    : action === "consider_rollback" && rollback?.verified
      ? "rollback"
      : "none";
const review = {
  updateId: update.id,
  action,
  step,
  status: rollout?.status ?? null,
  percentage: rollout?.percentage ?? 100,
  revision: rollout?.revision ?? null,
  rollbackTo: rollback?.verified ? rollback.updateId : null,
};

if (approved) {
  const before = readFileSync(approved, "utf8");
  if (JSON.stringify(JSON.parse(before)) !== JSON.stringify(review))
    throw Error(`This is not what was approved. Start again.\nApproved: ${before.trim()}\nNow: ${JSON.stringify(review)}`);
  console.error("Nothing changed since the approval");
} else {
  const why = reasons.map(({ code, metric, verdict }) => [code, metric, verdict].filter(Boolean).join(" ")).join(", ");
  console.error(`### ${platform} update ${update.id}

- Recommendation: **${action}** (${why})
- Held back by: ${holds.join(", ") || "nothing"}
- Rollout: ${review.status ?? "everyone at once"}, ${review.percentage}%
- Check ${plan.check} of ${plan.checks}, with data until ${new Date(plan.readUntil).toISOString()}
- Verified update to go back to: ${review.rollbackTo ?? "none"}
- Step to approve: **${step}**

This is a difference between two groups of people, not its cause.
`);
  console.log(JSON.stringify(review));
}
