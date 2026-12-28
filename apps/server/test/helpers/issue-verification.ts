import { expect } from "bun:test";
import { type IssueFixVerification, issueFixVerificationSchema } from "../../src/issue-verification-schemas.ts";
import { nowMillis } from "../../src/util.ts";
import { call, COMMIT, DAY, db, issueId, OTHER_COMMIT, reset, send, shop } from "./issue-diagnostic.ts";

export const HOUR = 3_600_000;
export const FIX = "pr-412";
export let now: number;
/** Noon, `days` before today, so that a day of use never falls on two. */
export const noon = (days: number) => Math.floor(now / DAY) * DAY + 12 * HOUR - days * DAY;

type Ctx = Partial<
  Record<
    "platform" | "app_version" | "build_number" | "runtime_version" | "update_id" | "release_id" | "deployment_id",
    string | null
  >
>;
export const OLD: Ctx = { platform: "ios", app_version: "2.4.0", build_number: "241" };
export const NEW: Ctx = { platform: "ios", app_version: "2.4.1", build_number: "242" };

let serial = 0;
const insert = (table: string, row: Record<string, unknown>) => {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(
    ...(Object.values(row) as string[]),
  );
};
/** One person who opens the app at a moment and may reach a screen. */
export const visit = (user: string, ts: number, ctx: Ctx, { screen = "Checkout" as string | null } = {}) => {
  const session = `s${serial++}`;
  insert("sessions", { app_id: shop.id, id: session, user_key: user, started_at: ts, last_seen: ts, ...ctx });
  const event = (kind: string, name: string, at: number) =>
    insert("events", {
      ...{ id: `e${serial++}`, app_id: shop.id, kind, name, ts: at, received_at: at },
      ...{ session_id: session, user_key: user, ...ctx },
    });
  event("track", "app_opened", ts);
  event("screen", "Home", ts + 1000);
  if (screen) event("screen", screen, ts + 2000);
  return session;
};
export const fail = (issue: string, ts: number, ctx: Ctx, over: Record<string, unknown> = {}) =>
  insert("errors", {
    ...{ id: `x${serial++}`, app_id: shop.id, issue_id: issue, ts, type: "TypeError", message: "m", fatal: 1, handled: 0 },
    ...ctx,
    ...over,
  });
export interface Use {
  ctx: Ctx;
  /** Days ago of the first and of the last day. */
  from: number;
  to: number;
  people?: number;
  /** How many of them have the error on each day. They are different people each day. */
  errors?: number;
  prefix?: string;
  screen?: string | null;
  issue?: string;
  error?: Record<string, unknown>;
}
/** The same people every day. */
export const use = ({ ctx, from, to, people = 200, errors = 0, prefix = "u", screen, issue = issueId(), error }: Use) => {
  db.exec("BEGIN");
  for (let day = from; day >= to; day--)
    for (let i = 0; i < people; i++) {
      const session = visit(`${prefix}${i}`, noon(day), ctx, screen === undefined ? {} : { screen });
      if ((i + (from - day) * errors) % people < errors)
        fail(issue, noon(day) + 5000, ctx, { user_key: `${prefix}${i}`, session_id: session, ...error });
    }
  db.exec("COMMIT");
};

export const fixes = (issue = issueId()) => `/api/apps/${shop.id}/issues/${issue}/fixes/${FIX}`;
export const report = async (body: object) => expect((await call(fixes(), { method: "PATCH", body })).status).toBeLessThan(300);
export const correct = (body: object, token?: string) =>
  call(`${fixes()}/verification`, { method: "PATCH", body, ...(token ? { token } : {}) });
export const verify = async (): Promise<IssueFixVerification> => {
  const { status, body } = await call(`${fixes()}/verification`);
  expect(status).toBe(200);
  expect(issueFixVerificationSchema.parse(body)).toEqual(body);
  return body;
};
export const ios = async () => (await verify()).platforms.find((p) => p.platform === "ios")!;

export const register = async (
  releaseId: string,
  commitSha: string,
  targets: object[],
  { deploymentId = `prod-${releaseId}`, days = 10 } = {},
) => {
  const app = `/api/apps/${shop.id}`;
  expect((await call(`${app}/releases`, { method: "POST", body: { releaseId, commitSha } })).status).toBe(201);
  const deployment = { deploymentId, releaseId, environment: "production", targets };
  expect((await call(`${app}/deployments`, { method: "POST", body: deployment })).status).toBe(201);
  const at = noon(days) - HOUR;
  for (const table of ["releases", "deployments"])
    db.prepare(`UPDATE ${table} SET created_at = ? WHERE app_id = ?`).run(at, shop.id);
};
export const BUILD = { platform: "ios", appVersion: "2.4.1", buildNumber: "242" };

/**
 * An issue on the checkout of 2.4.0, 20 of 200 people a day for 14 days, and an attempt whose commit is in 2.4.1, which
 * was registered 10 days ago. Nobody uses it yet.
 */
export const start = async ({ registered = true, errors = 20, people = 200 } = {}) => {
  await reset();
  now = nowMillis();
  await send([
    {
      kind: "error",
      type: "TypeError",
      message: "Cannot read total",
      stack: STACK,
      fatal: true,
      handled: false,
      fingerprint: "checkout",
      ctx: { platform: "ios", appVersion: "2.4.0", buildNumber: "241" },
    },
  ]);
  db.prepare("UPDATE issues SET first_seen = ?").run(noon(60));
  db.prepare("DELETE FROM errors").run();
  use({ ctx: OLD, from: 24, to: 11, errors, people });
  await report({ affectedCommit: COMMIT, fixCommit: OTHER_COMMIT });
  if (registered) await register("shop-2.4.1", OTHER_COMMIT, [BUILD]);
};
export const STACK = "TypeError: Cannot read total\n    at pay (app/screens/Checkout.tsx:41:9)";
