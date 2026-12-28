import { Effect } from "effect";
import { z } from "zod";
import { type Principal, ROLES, TOKEN_SCOPES } from "../access.ts";
import type { Services } from "../services.ts";
import { type Ctx, json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** Members and API tokens (/api/access, admins only). */
export const memberRoutes = ({ add, get }: Router, { db, reports, access, appById }: Services) => {
  const knownApps = (ids: string[]) => ids.every((id) => appById.get(id) !== undefined);
  /** Members cannot lock themselves out: another admin or the owner changes their access. */
  const isSelf = (c: Ctx) => c.principal?.kind === "member" && c.principal.id === c.param("memberId");
  const selfChange = () => json({ error: "You cannot change your own access" }, 409);
  const appIdList = z.array(z.string().min(1).max(100)).max(500).nullable();

  get("/api/access/members", () => json(access.listMembers()), { guard: "admin" });

  add(
    "POST",
    "/api/access/members",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
            name: z.string().trim().min(1).max(80),
            role: z.enum(ROLES),
            appIds: appIdList.default(null),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter a name, a valid email and a role" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        if (db.prepare("SELECT 1 FROM members WHERE email = ?").get(body.data.email))
          return json({ error: "That email already has access" }, 409);
        const created = access.createMember(body.data);
        c.audit.target = created.member.id;
        c.audit.details = { email: body.data.email, role: body.data.role, appIds: body.data.appIds };
        return json(created, 201);
      }),
    { guard: "admin", audit: "member.invite" },
  );

  add(
    "PATCH",
    "/api/access/members/:memberId",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            name: z.string().trim().min(1).max(80).optional(),
            role: z.enum(ROLES).optional(),
            appIds: appIdList.optional(),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid data" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        if (isSelf(c) && (body.data.role !== undefined || body.data.appIds !== undefined)) return selfChange();
        const member = access.updateMember(c.param("memberId"), body.data);
        c.audit.details = { ...body.data, email: member?.email };
        return member ? json(member) : json({ error: "not found" }, 404);
      }),
    { guard: "admin", audit: "member.update" },
  );

  add(
    "POST",
    "/api/access/members/:memberId/invite",
    (c) => {
      if (isSelf(c)) return selfChange();
      const result = access.resetMember(c.param("memberId"));
      c.audit.details = { email: result?.member.email };
      return result ? json(result) : json({ error: "not found" }, 404);
    },
    { guard: "admin", audit: "member.reset" },
  );

  add(
    "DELETE",
    "/api/access/members/:memberId",
    (c) => {
      if (isSelf(c)) return selfChange();
      c.audit.details = { email: access.findMember(c.param("memberId"))?.email };
      if (!access.deleteMember(c.param("memberId"))) return json({ error: "not found" }, 404);
      // Nobody else can open a removed member's private reports, so they go with the member.
      c.audit.details.privateReports = reports.dropPrivate(c.param("memberId"));
      return noContent();
    },
    { guard: "admin", audit: "member.remove" },
  );

  get("/api/access/tokens", () => json(access.listTokens()), { guard: "admin" });

  add(
    "POST",
    "/api/access/tokens",
    (c) =>
      Effect.gen(function* () {
        const body = z
          .object({
            name: z.string().trim().min(1).max(80),
            scopes: z.array(z.enum(TOKEN_SCOPES)).min(1),
            appIds: appIdList.default(null),
            expiresInDays: z.number().int().min(1).max(3650).nullable().default(90),
          })
          .safeParse(yield* c.body);
        if (!body.success) return json({ error: "Enter a name and at least one scope" }, 400);
        if (body.data.appIds && !knownApps(body.data.appIds)) return json({ error: "Unknown app" }, 400);
        // These tokens live in CI. One that reached every app would also publish to the apps created later.
        if (body.data.scopes.includes("ota") && !body.data.appIds?.length)
          return json({ error: "Choose the apps that a token with the ota scope can publish to" }, 400);
        if (body.data.scopes.includes("releases") && !body.data.appIds?.length)
          return json({ error: "Choose the apps that a token with the releases scope can register releases of" }, 400);
        const principal = c.principal as Principal;
        const created = access.createToken({ ...body.data, createdBy: principal.email ?? principal.id });
        c.audit.target = created.token.id;
        c.audit.details = {
          name: body.data.name,
          scopes: created.token.scopes,
          appIds: body.data.appIds,
          expiresAt: created.token.expiresAt,
        };
        return json(created, 201);
      }),
    { guard: "admin", audit: "token.create" },
  );

  add(
    "DELETE",
    "/api/access/tokens/:tokenId",
    (c) => {
      const name = access.listTokens().find((t) => t.id === c.param("tokenId"))?.name;
      c.audit.details = { name };
      return access.revokeToken(c.param("tokenId")) ? noContent() : json({ error: "not found" }, 404);
    },
    { guard: "admin", audit: "token.revoke" },
  );
};
