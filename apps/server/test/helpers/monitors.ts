// A server whose monitors live in a made-up network, with a clock that only moves when a test says so.
import { Effect } from "effect";
import { createApp } from "../../src/app.ts";
import { parseDestinations } from "../../src/alerts.ts";
import type { Config } from "../../src/config.ts";
import { type DB, openDb } from "../../src/db.ts";
import { type Answer, CheckFailure, type Exchange } from "../../src/monitor-http.ts";
import type { CheckReason } from "../../src/monitor-schemas.ts";
import { NO_DATES } from "../../src/monitor-tls.ts";

export const ADMIN = "adm_test";
export const URL_OK = "https://api.example.invalid/health";
export const START = Date.UTC(2026, 11, 28, 12);
export const SECOND = 1_000;
export const MINUTE = 60_000;

export type Serve = (exchange: Exchange) => Effect.Effect<Answer, CheckFailure>;
export const status = (code: number): Effect.Effect<Answer> => Effect.succeed({ status: code, location: null, body: null });
export const fails = (reason: CheckReason) => Effect.fail(new CheckFailure({ reason }));

export const monitorServer = async (
  options: {
    db?: DB;
    monitors?: Config["monitors"];
    clock?: { now: number };
    historyDays?: number;
    destinations?: object[];
  } = {},
) => {
  const db = options.db ?? openDb(":memory:");
  const clock = options.clock ?? { now: START };
  const network = {
    serve: (() => status(200)) as Serve,
    dns: ["93.184.216.34"] as string[],
    random: 0.5,
    sent: [] as { url: string; at: number }[],
  };
  /** What would have been sent, and what each destination answers: an HTTP status, or no answer at all. */
  const mail = { sent: [] as { url: string; body: any; raw: string }[], answer: (_url: string): number | "hang up" => 200 };
  const app = createApp(db, {
    alertDestinations: parseDestinations(JSON.stringify(options.destinations ?? [])),
    alertFetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      const answer = mail.answer(request.url);
      if (answer === "hang up") throw new Error("connection reset");
      const raw = await request.text();
      if (answer < 300) mail.sent.push({ url: request.url, body: JSON.parse(raw), raw });
      return new Response(null, { status: answer });
    },
    adminToken: ADMIN,
    publicUrl: "https://pulso.example.invalid",
    now: () => clock.now,
    ...(options.historyDays === undefined ? {} : { monitorHistoryDays: options.historyDays }),
    monitors: {
      enabled: true,
      inject: {
        resolve: () => Effect.succeed(network.dns),
        transport: (exchange) => {
          network.sent.push({ url: exchange.url.href, at: clock.now });
          return network.serve(exchange);
        },
        inspect: () => Effect.succeed(NO_DATES),
        hasNetwork: () => true,
        random: () => network.random,
      },
      ...options.monitors,
    },
  });
  const call = async (path: string, method = "GET", body?: unknown, token = ADMIN) => {
    const res = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as any) : null, text, headers: res.headers };
  };
  const createApplication = async (name: string) => (await call("/api/apps", "POST", { name })).body.id as string;
  const service = async (appId: string, name = "api", environment = "production") =>
    (await call(`/api/apps/${appId}/services`, "POST", { name, environment })).body.id as string;
  const monitor = async (appId: string, serviceId: string, settings: object = {}) =>
    (await call(`/api/apps/${appId}/services/${serviceId}/monitors`, "POST", { name: "health", url: URL_OK, ...settings }))
      .body as any;
  const show = async (appId: string, id: string) => (await call(`/api/apps/${appId}/monitors/${id}`)).body;
  const tick = () => Effect.runPromise(app.monitorRunner.tick);
  /** Lets time pass as the server does, looking once per second. */
  const pass = async (ms: number) => {
    await tick();
    for (const end = clock.now + ms; clock.now < end;) {
      clock.now += SECOND;
      await tick();
    }
  };
  return { db, app, clock, network, mail, call, createApplication, service, monitor, show, tick, pass };
};
