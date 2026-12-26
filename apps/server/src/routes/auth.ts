import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { z } from "zod";
import { createLimiter, describePrincipal, passwordSchema, type Principal, SESSION_COOKIE, SESSION_MAX_MS } from "../access.ts";
import type { AuditActor } from "../audit.ts";
import type { Services } from "../services.ts";
import { type Ctx, json, noContent, noStore } from "./http.ts";
import type { Router } from "./router.ts";

/** Sign-in and sessions (/api/auth). */
export const authRoutes = ({ add, get, post }: Router, { config, now, audit, access }: Services) => {
  const accountLimit = createLimiter(5, 15 * 60_000, now);
  const clientLimit = createLimiter(30, 15 * 60_000, now);

  const secureCookies = (c: Ctx) => config.publicUrl.startsWith("https:") || c.header("x-forwarded-proto") === "https";
  const sessionCookie = (c: Ctx, value: string, maxAgeMs: number) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secureCookies(c) ? "; Secure" : ""}`;

  const signedIn = (c: Ctx, principal: Principal, secret: string) =>
    json(describePrincipal(principal)).pipe(
      HttpServerResponse.setHeaders({ ...noStore, "set-cookie": sessionCookie(c, secret, SESSION_MAX_MS) }),
    );
  /** Rejects a sign-in attempt while the account or the client address has too many recent failures. */
  const throttled = (keys: string[]) => {
    const wait = Math.max(...keys.map((k) => (k.startsWith("client:") ? clientLimit : accountLimit).blockedFor(k)));
    return wait > 0
      ? json({ error: "Too many attempts. Try again later." }, 429).pipe(
          HttpServerResponse.setHeader("retry-after", String(Math.ceil(wait / 1000))),
        )
      : null;
  };
  const failed = (keys: string[]) => {
    for (const k of keys) (k.startsWith("client:") ? clientLimit : accountLimit).fail(k);
  };
  /** The owner as recorded when signing in to the dashboard (a session, not bearer use). */
  const ownerSession: AuditActor = { kind: "owner", id: "owner", name: "Owner", sessionHash: "session" };

  post(
    "/api/auth/login",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .union([
            z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(256) }),
            z.object({ token: z.string().trim().min(1).max(500) }),
          ])
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter your email and password" }, 400);
        const client = `client:${c.remote ?? "unknown"}`;
        if ("token" in body.data) {
          const keys = [client, "owner"];
          const blocked = throttled(keys);
          if (blocked) return blocked;
          // Only ADMIN_TOKEN opens a dashboard session; API tokens stay bearer-only.
          const principal = body.data.token.startsWith("pat_") ? null : access.fromBearer(body.data.token, false);
          if (!principal) {
            failed(keys);
            audit.record({ action: "auth.login_failed", actor: null, details: { method: "token" }, client: c.remote });
            return json({ error: "Invalid credentials" }, 401);
          }
          accountLimit.reset("owner");
          const secret = access.openSession(null);
          audit.record({ action: "auth.login", actor: ownerSession, details: { method: "token" }, client: c.remote });
          return signedIn(c, access.ownerPrincipal(), secret);
        }
        const { email, password } = body.data;
        const keys = [client, `email:${email}`];
        const blocked = throttled(keys);
        if (blocked) return blocked;
        const member = yield* Effect.promise(() => access.verifyPassword(email, password));
        if (!member) {
          failed(keys);
          audit.record({
            action: "auth.login_failed",
            actor: null,
            target: email,
            details: { method: "password" },
            client: c.remote,
          });
          return json({ error: "Invalid credentials" }, 401);
        }
        accountLimit.reset(`email:${email}`);
        const secret = access.openSession(member.id);
        const principal = access.memberPrincipal(member, "session");
        audit.record({ action: "auth.login", actor: principal, details: { method: "password" }, client: c.remote });
        return signedIn(c, principal, secret);
      }),
    { guard: "public", limit: 10_000 },
  );

  post(
    "/api/auth/logout",
    (c) => {
      if (c.principal?.sessionHash) access.closeSession(c.principal.sessionHash);
      return noContent().pipe(HttpServerResponse.setHeaders({ ...noStore, "set-cookie": sessionCookie(c, "", 0) }));
    },
    { guard: "session", audit: "auth.logout" },
  );

  get("/api/auth/me", (c) => json(describePrincipal(c.principal as Principal)).pipe(HttpServerResponse.setHeaders(noStore)), {
    guard: "session",
  });

  // The sessions and the password belong to someone signed in to the dashboard, not to a bearer credential.
  const dashboardOnly = () => json({ error: "Sign in to the dashboard to do this" }, 403);

  get(
    "/api/auth/sessions/others",
    (c) =>
      c.principal?.sessionHash
        ? json({ count: access.countOtherSessions(c.principal) }).pipe(HttpServerResponse.setHeaders(noStore))
        : dashboardOnly(),
    { guard: "session" },
  );

  add(
    "DELETE",
    "/api/auth/sessions/others",
    (c) => {
      if (!c.principal?.sessionHash) return dashboardOnly();
      const closed = access.closeOtherSessions(c.principal);
      c.audit.details = { closed };
      return json({ closed });
    },
    { guard: "session", audit: "auth.sessions_closed" },
  );

  post(
    "/api/auth/password",
    (c) =>
      Effect.gen(function* () {
        const { principal } = c;
        if (!principal?.sessionHash) return dashboardOnly();
        if (principal.kind !== "member") return json({ error: "The admin token has no password" }, 400);
        const body = z.object({ current: z.string().min(1).max(256), password: passwordSchema }).safeParse(yield* c.body);
        if (!body.success) {
          const issue = body.error.issues.find((i) => i.path[0] === "password");
          return json({ error: issue?.message ?? "Enter your current password" }, 400);
        }
        // The same limit as signing in, so an open session gives no extra guesses.
        const keys = [`client:${c.remote ?? "unknown"}`, `email:${principal.email}`];
        const blocked = throttled(keys);
        if (blocked) return blocked;
        const { current, password } = body.data;
        if (!(yield* Effect.promise(() => access.changePassword(principal, current, password)))) {
          failed(keys);
          audit.record({ action: "auth.password_failed", actor: principal, target: principal.id, client: c.remote });
          return json({ error: "The current password is wrong" }, 403);
        }
        accountLimit.reset(`email:${principal.email}`);
        audit.record({ action: "auth.password_changed", actor: principal, target: principal.id, client: c.remote });
        return noContent().pipe(HttpServerResponse.setHeaders(noStore));
      }),
    { guard: "session", limit: 10_000 },
  );

  const inviteBody = z.object({ token: z.string().trim().min(1).max(200) });
  post(
    "/api/auth/invite",
    (c) =>
      Effect.gen(function* () {
        const body = inviteBody.safeParse(yield* c.body);
        const member = body.success ? access.memberByInvite(body.data.token) : null;
        if (!member) return json({ error: "This invitation is invalid or has expired" }, 404);
        return json({ email: member.email, name: member.name }).pipe(HttpServerResponse.setHeaders(noStore));
      }),
    { guard: "public", limit: 10_000 },
  );

  post(
    "/api/auth/accept",
    (c) =>
      Effect.gen(function* () {
        const body = inviteBody.extend({ password: passwordSchema }).safeParse(yield* c.body);
        if (!body.success) {
          const issue = body.error.issues.find((i) => i.path[0] === "password");
          return json({ error: issue?.message ?? "This invitation is invalid or has expired" }, 400);
        }
        const member = yield* Effect.promise(() => access.acceptInvite(body.data.token, body.data.password));
        if (!member) return json({ error: "This invitation is invalid or has expired" }, 404);
        const secret = access.openSession(member.id);
        const principal = access.memberPrincipal(member, "session");
        audit.record({ action: "auth.invite_accepted", actor: principal, target: member.id, client: c.remote });
        return signedIn(c, principal, secret);
      }),
    { guard: "public", limit: 10_000 },
  );
};
