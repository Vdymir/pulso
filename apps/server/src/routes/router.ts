import { ByteSize, Effect, Option } from "effect";
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { canAccessApp, type Permission, type Principal, SESSION_COOKIE } from "../access.ts";
import { pseudonym } from "../audit.ts";
import { json as toJson } from "../db.ts";
import type { HeavyRequest, HeavyResponse } from "../queries.ts";
import type { AppRow, Services } from "../services.ts";
import { shortId } from "../util.ts";
import { BodyLost, BodyTooLarge, type Ctx, decodeJson, type Handler, json, type Response } from "./http.ts";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "*";

/**
 * Who may call a route: a permission or any one of several, any signed-in principal ("session"), or anyone ("public").
 * Dashboard routes default to "read" for GET and "write" for every other method.
 */
type Guard = Permission | readonly Permission[] | "session" | "public";

/** Header the dashboard sends on state-changing requests. Cross-site forms cannot set it. */
const CSRF_HEADER = "x-requested-with";
const CSRF_VALUE = "pulso";

export const corsHeaders = { "access-control-allow-origin": "*" };

/** They come back in a minute or two, and not all at once. */
const noRoom = () =>
  json({ error: "no space left on the server" }, 503).pipe(
    HttpServerResponse.setHeaders({
      "retry-after": String(60 + (shortId().charCodeAt(0) % 60)),
      "access-control-expose-headers": "Retry-After",
    }),
  );

/** Registers routes with their authentication, CORS, body limits and audit entries. */
export const createRouter = ({ access, appById, audit, config, disk }: Services) => {
  const routes: HttpRouter.Route<never, never>[] = [];
  /** Handlers a query worker can run, by method and registered path. */
  const heavyHandlers = new Map<string, Handler>();

  /**
   * Resolves the caller of an /api route. A bearer header (ADMIN_TOKEN or an API token) wins over the
   * session cookie; a cookie alone must come with the CSRF header on state-changing requests.
   */
  const authenticate = (
    method: string,
    header: (name: string) => string | undefined,
    cookies: Readonly<Record<string, string>>,
  ): Principal | Response => {
    const authorization = header("authorization");
    if (authorization !== undefined) {
      const given = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
      return (given && access.fromBearer(given)) || json({ error: "unauthorized" }, 401);
    }
    const cookie = cookies[SESSION_COOKIE];
    const principal = cookie ? access.fromSession(cookie) : null;
    if (!principal) return json({ error: "unauthorized" }, 401);
    if (!["GET", "HEAD"].includes(method) && header(CSRF_HEADER) !== CSRF_VALUE) return json({ error: "forbidden" }, 403);
    return principal;
  };

  const createContext = (request: {
    url: URL;
    params: Readonly<Record<string, string | undefined>>;
    principal: Principal | null;
    remote: string | undefined;
    header: Ctx["header"];
    bytes: Ctx["bytes"];
    receive?: Ctx["receive"];
  }): Ctx => {
    const { url, params, principal, remote, header, bytes, receive = bytes } = request;
    const text = bytes.pipe(Effect.map((data) => new TextDecoder().decode(data)));
    return {
      path: url.pathname,
      principal,
      remote,
      audit: { details: {} },
      query: (name) => url.searchParams.get(name) ?? undefined,
      queries: Object.fromEntries(url.searchParams),
      header,
      param: (name) => params[name] ?? "",
      bytes,
      receive,
      text,
      body: text.pipe(Effect.flatMap((raw) => decodeJson(raw).pipe(Effect.orElseSucceed(() => undefined)))),
    };
  };

  /**
   * Register a route. Admin routes (/api) require a principal with the route's permission and access to
   * its `:appId`, SDK routes (/v1) allow any origin, and `limit` caps the body size in bytes.
   */
  const add = (
    method: Method,
    path: HttpRouter.PathInput,
    handler: Handler,
    options: {
      limit?: number;
      tooLarge?: () => Response;
      /** Checked before the body is read. A response ends the request. */
      admit?: (query: URLSearchParams, header: (name: string) => string | undefined) => Response | null;
      guard?: Guard;
      /** Audit action recorded when the request succeeds, such as "flag.update". */
      audit?: string;
      /**
       * Reads enough rows to delay other requests, so it runs in a query worker. The handler may only read the
       * database, and gets no headers, client address or audit details.
       */
      heavy?: boolean;
      /**
       * Runs in the server before the handler of a `heavy` route, for what a query worker cannot do, such as running a
       * tool or writing a cache. The handler gets its answer as the body, in place of whatever the client sent.
       */
      prepare?: (c: Ctx) => Effect.Effect<unknown>;
      /** The handler decides whether to read the body, with `receive`. In `bytes`, `text` and `body` there is nothing. */
      unread?: boolean;
      /** False for a /v1 route that no browser may use. */
      cors?: boolean;
      /**
       * Stores what somebody sends, so it waits while the disk has no room (disk.ts). A 503 makes the SDKs keep what they
       * have and send it again.
       */
      stores?: boolean;
      /** Runs to the end, audit entry included, when the client disconnects. Otherwise it stops at its next pause. */
      finishes?: boolean;
    } = {},
  ) => {
    const { limit = 10_000_000, tooLarge = () => json({ error: "payload too large" }, 413) } = options;
    const guard: Guard = options.guard ?? (method === "GET" ? "read" : "write");
    const needs = typeof guard === "object" ? guard : [guard as Permission];
    if (options.heavy) heavyHandlers.set(`${method} ${path}`, handler);
    const run = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const params = yield* HttpRouter.params;
      const url = new URL(request.url, "http://localhost");
      const header = (name: string) => request.headers[name.toLowerCase()];
      let principal: Principal | null = null;
      const forwarded = config.trustProxy ? header("x-forwarded-for")?.split(",").at(-1)?.trim() : undefined;
      const remote = forwarded || Option.getOrUndefined(request.remoteAddress);
      const denied = (reason: "permission" | "app", p: Principal) => {
        audit.record({
          action: "access.denied",
          actor: p,
          appId: params.appId ?? null,
          details: { method, route: String(path), reason, ...(reason === "permission" ? { needs: needs[0] } : {}) },
          client: remote,
        });
      };
      if (url.pathname.startsWith("/api/")) {
        if (guard === "public") {
          // Public routes set cookies, so they need the CSRF header too.
          if (method !== "GET" && header(CSRF_HEADER) !== CSRF_VALUE) return json({ error: "forbidden" }, 403);
        } else {
          const result = authenticate(request.method, header, request.cookies);
          if (HttpServerResponse.isHttpServerResponse(result)) return result;
          principal = result;
          if (guard !== "session" && !needs.some((permission) => principal?.permissions.has(permission))) {
            denied("permission", principal);
            return json({ error: "forbidden" }, 403);
          }
          // An app outside the principal's reach looks the same as an app that does not exist.
          if (params.appId !== undefined && !canAccessApp(principal, params.appId)) {
            denied("app", principal);
            return json({ error: "not found" }, 404);
          }
        }
      }
      if (options.stores && disk.refuses()) return noRoom();
      const refused = options.admit?.(url.searchParams, header);
      if (refused) return refused;
      if (!options.unread && Number(header("content-length") ?? 0) > limit) return tooLarge();
      const receive = request.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        // @effect-diagnostics-next-line unstableApiUsage:off -- MaxBodySize takes nothing else, and it stops a body without a length.
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limit)),
        Effect.mapError(({ reason }) =>
          reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge" ? new BodyTooLarge() : new BodyLost(),
        ),
      );
      const bytes = request.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.orElseSucceed(() => new Uint8Array()),
        Effect.filterOrFail(
          (data) => data.byteLength <= limit,
          () => new BodyTooLarge(),
        ),
        Effect.cached,
      );
      const sent = options.unread ? Effect.succeed(new Uint8Array()) : yield* bytes;
      const from = { url, params, principal, remote, header, ...(options.unread ? { receive } : {}) };
      const { prepare } = options;
      const read = prepare
        ? Effect.succeed(new TextEncoder().encode(toJson(yield* prepare(createContext({ ...from, bytes: sent }))) ?? "null"))
        : sent;
      const ctx = createContext({ ...from, bytes: read });
      const { queries } = config;
      const result =
        options.heavy && queries
          ? read.pipe(
              Effect.flatMap((body) =>
                Effect.promise((signal) => queries.run({ method, route: path, url: url.href, params, principal, body }, signal)),
              ),
              Effect.map(({ status, headers, body }) => HttpServerResponse.uint8Array(body, { status, headers })),
            )
          : handler(ctx);
      const response = HttpServerResponse.isHttpServerResponse(result) ? result : yield* result;
      if (options.audit && principal && response.status < 400 && !ctx.audit.skip) {
        // End-user IDs are pseudonymised; other path parameters name Pulso objects, never secrets.
        const target =
          ctx.audit.target ??
          (params.userKey !== undefined
            ? pseudonym(params.userKey)
            : (params.memberId ?? params.tokenId ?? params.key ?? params.issueId ?? params.id ?? null));
        audit.record({
          action: options.audit,
          actor: principal,
          appId: ctx.audit.appId ?? params.appId ?? null,
          target,
          details: ctx.audit.details,
          client: remote,
        });
      }
      return response;
    }).pipe(
      Effect.catchTag("BodyTooLarge", () => Effect.succeed(tooLarge())),
      Effect.catchDefect((defect) =>
        options.stores && disk.failed(defect)
          ? Effect.logError("The disk has no room for what was sent", defect).pipe(Effect.andThen(Effect.sync(noRoom)))
          : Effect.die(defect),
      ),
    );
    routes.push(
      HttpRouter.route(
        method,
        path,
        path.startsWith("/v1/") && options.cors !== false ? Effect.map(run, HttpServerResponse.setHeaders(corsHeaders)) : run,
        {
          uninterruptible: options.finishes === true,
        },
      ),
    );
  };
  const get = (path: HttpRouter.PathInput, handler: Handler, options?: Parameters<typeof add>[3]) =>
    add("GET", path, handler, options);
  const post = (path: HttpRouter.PathInput, handler: Handler, options?: Parameters<typeof add>[3]) =>
    add("POST", path, handler, options);

  const requireApp = (c: Ctx) => appById.get(c.param("appId")) as AppRow | undefined;

  type AppHandler = (c: Ctx, a: AppRow) => Response | Effect.Effect<Response, BodyTooLarge>;
  const scoped = (path: string, handler: AppHandler, options?: Parameters<typeof add>[3]) =>
    get(
      `/api/apps/:appId/${path}`,
      (c) => {
        const a = requireApp(c);
        return a ? handler(c, a) : json({ error: "not found" }, 404);
      },
      options,
    );
  /** A `scoped` route over events, sessions, errors or purchases, answered by a query worker. */
  const report = (path: string, handler: AppHandler) => scoped(path, handler, { heavy: true });

  /** Runs the handler of a heavy route. This is the query worker's side of `Config.queries`. */
  const answer = async ({ method, route, url, params, principal, body }: HeavyRequest): Promise<HeavyResponse> => {
    const handler = heavyHandlers.get(`${method} ${route}`);
    if (!handler) throw new Error(`${method} ${route} is not a heavy route`);
    const result = handler(
      createContext({
        url: new URL(url),
        params,
        principal,
        remote: undefined,
        header: () => undefined,
        bytes: Effect.succeed(body),
      }),
    );
    const response = HttpServerResponse.toWeb(
      HttpServerResponse.isHttpServerResponse(result) ? result : await Effect.runPromise(result),
    );
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: new Uint8Array(await response.arrayBuffer()),
    };
  };

  return { add, get, post, requireApp, scoped, report, routes, answer };
};

export type Router = ReturnType<typeof createRouter>;
