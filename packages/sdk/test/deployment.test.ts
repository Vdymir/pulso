import { expect, it } from "bun:test";
import { createPulso } from "../src/index.js";
import { createErrors } from "../src/errors-only.js";
import type { Deployment } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const contextOf = async (deployment?: Deployment | null) => {
  const { fetch, events } = fakeServer();
  const client = createPulso(options({ fetch, deployment }));
  await client.ready;
  client.track("opened");
  await client.flush();
  client.close();
  return events().find((e) => e.name === "opened").ctx;
};

const app = { appVersion: "1.2.0", platform: "ios" };

it("sends the declared deployment beside the build", async () => {
  const deployment = { releaseId: " checkout-2.1.0 ", deploymentId: "deploy-7", environment: "Producción EU" };
  expect(await contextOf(deployment)).toEqual({ ...app, ...deployment, releaseId: "checkout-2.1.0" });
});

it("leaves out what cannot identify a deployment instead of shortening it", async () => {
  expect(await contextOf()).toEqual(app);
  expect(await contextOf({ releaseId: "x".repeat(81), deploymentId: "  ", environment: null })).toEqual(app);
  expect(await contextOf({ releaseId: "[redacted]", deploymentId: "a\nb", environment: "x".repeat(80) })).toEqual({
    ...app,
    environment: "x".repeat(80),
  });
});

it("gives a crash of an earlier process no deployment, and sends nothing extra without analytics consent", async () => {
  const { fetch, events } = fakeServer();
  const client = createErrors({
    ...options({ fetch }),
    consent: { analytics: false, crashes: true },
    deployment: { deploymentId: "deploy-7" },
  });
  await client.ready;
  client.captureException(new Error("now"));
  client.captureNativeCrash({ type: "Crash", ts: 1_700_000_000_000, version: "1.1.0" });
  await client.flush();
  client.close();
  expect(events().map((e) => [e.kind, e.message, e.ctx.deploymentId])).toEqual([
    ["error", "now", "deploy-7"],
    ["error", "Native crash", undefined],
  ]);
});
