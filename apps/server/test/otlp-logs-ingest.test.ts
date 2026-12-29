// POST /v1/logs: who may send, which logs stay, and what a request that comes again does.
import { describe, expect, it } from "bun:test";
import { DEFAULT_LOGS } from "../src/backend-limits.ts";
import { BACKEND_LIMITS } from "../src/backend-trace-schemas.ts";
import { DEFAULT_PRIVACY } from "../src/privacy.ts";
import { DAY } from "../src/util.ts";
import { HOUR, message, request, span, SHOP, spanId, START, traceId } from "./helpers/otlp.ts";
import { BOTH, logs, logWorlds, together } from "./helpers/otlp-logs.ts";

const ready = logWorlds();
const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ at: from + i }));

describe("logs of a backend", () => {
  it("stay with what is known of them", async () => {
    const w = await ready();
    const sent = await w.sendLogs(
      logs([{ trace: traceId(1), span: spanId(2), attributes: { "exception.type": "TimeoutError" } }], {
        ...SHOP,
        "service.version": "1.2",
      }),
      { gzip: true },
    );
    expect(sent).toMatchObject({ status: 200, rejected: null, message: null });
    expect(await w.search()).toMatchObject({
      next: null,
      searchedFrom: null,
      logs: [
        {
          at: START,
          timeSource: "log",
          service: "shop",
          environment: "production",
          level: "error",
          severity: 17,
          logger: "payments",
          event: null,
          errorType: "TimeoutError",
          message: "payment failed for order [n]",
          messageKind: "template",
          version: "1.2",
          traceId: traceId(1),
          spanId: spanId(2),
        },
      ],
    });
  });

  it("under the level of the credential are counted, and are no problem for the sender", async () => {
    const w = await ready();
    const levels = [1, 5, 9, 12, 13, 17, 21, 0].map((severity) => ({ severity }));
    expect(await w.sendLogs(logs(levels))).toMatchObject({ status: 200, rejected: null });
    expect((await w.search()).logs.map((l) => l.level).toSorted()).toEqual(["error", "fatal", "warn"]);
    const { week, lastProblemAt } = await w.telemetry();
    expect(week).toMatchObject({ accepted: 3, filtered: { trace: 1, debug: 1, info: 2, unspecified: 1 }, rejected: {} });
    expect(lastProblemAt).toBeNull();
  });

  it("without a number take the level of its name, or error when they have one", async () => {
    const w = await ready();
    await w.write([
      { severity: 0, level: " Critical " },
      { severity: 0, level: "warning" },
      { severity: 0, level: "constructor" },
      { severity: 0, attributes: { "exception.type": "E", "exception.message": "it broke" }, body: null },
    ]);
    const { logs: found } = await w.search();
    expect(found.map((l) => [l.level, l.message])).toEqual([
      ["error", "it broke"],
      ["warn", "payment failed for order [n]"],
      ["fatal", "payment failed for order [n]"],
    ]);
  });

  it("keep the text that whoever manages the app chose", async () => {
    const body = "order 4512 failed for ana@example.invalid";
    const texts = [];
    for (const text of ["none", "template", "message"]) {
      const w = await ready({}, { logs: { text } });
      await w.write([{ body }]);
      expect(w.everything()).not.toContain("ana@");
      const { message, messageKind } = (await w.search()).logs[0]!;
      texts.push([message, messageKind]);
    }
    expect(texts).toEqual([
      [null, null],
      ["order [n] failed for [email]", "template"],
      ["order 4512 failed for [email]", "message"],
    ]);
  });

  it("leave nothing of the rest of the request in the database", async () => {
    const w = await ready({}, { logs: { text: "message", minLevel: "trace" } });
    await w.write(
      [
        {
          body: "boom\n  at secret-frame",
          level: "secret-level",
          attributes: { "exception.stacktrace": "secret-stack", "user.name": "secret-user", "http.request.body": "secret-body" },
        },
      ],
      { ...SHOP, "host.name": "secret-host", "process.command_line": "secret-command" },
    );
    expect(w.everything()).not.toContain("secret");
    expect((await w.search()).logs[0]!.message).toBe("boom");
  });

  it("keep the package that wrote them, and no address", async () => {
    const w = await ready();
    const scopes = [
      "@opentelemetry/instrumentation-pino",
      "com.example.Checkout",
      "ana@example.invalid",
      "@ana/4f9c1d2e3b4a5968",
    ];
    for (const [i, scope] of scopes.entries()) await w.write([{ at: i }], undefined, scope);
    const loggers = w.stored().map((l) => l.logger);
    expect(loggers.slice(0, 2)).toEqual(scopes.slice(0, 2));
    expect(loggers.join()).not.toMatch(/ana@|4f9c/);
  });

  it("follow the names that the app hides", async () => {
    const w = await ready({}, { logs: { text: "message" } });
    const changed = await w.api(`${w.base}/privacy`, {
      method: "PUT",
      body: { ...DEFAULT_PRIVACY, scrub: false, scrubKeys: ["tenant", "logger"] },
    });
    expect(changed.status).toBe(200);
    await w.write([{ body: "tenant=acme failed" }]);
    const [found] = (await w.search()).logs;
    expect(found!.message).not.toContain("acme");
    expect(found!.logger).toBeNull();
  });
});

describe("times", () => {
  it("fall back to when it was observed, and then to when it came", async () => {
    const w = await ready();
    const far = 3 * DAY;
    await w.write([{ at: 0 }, { at: null, observed: 5 }, { at: far, observed: 6 }, { at: null }, { at: far, observed: far }]);
    expect((await w.search()).logs.map((l) => [l.at - START, l.timeSource]).toReversed()).toEqual([
      [0, "log"],
      [5, "observed"],
      [6, "observed"],
      [HOUR, "received"],
      [HOUR, "received"],
    ]);
  });

  it("may be a little ahead, and not older than what is kept", async () => {
    const w = await ready();
    await w.write([{ at: HOUR + BACKEND_LIMITS.aheadMs }]);
    expect(await w.search()).toMatchObject({ logs: [{ timeSource: "log", at: w.now + BACKEND_LIMITS.aheadMs }] });
    const old = HOUR - DEFAULT_LOGS.days * DAY;
    const sent = await w.sendLogs(logs([{ at: old }, { at: old - 1 }]));
    expect(sent.rejected).toBe(1);
    expect(sent.message).toContain("too_old");
  });
});

describe("a request that comes again", () => {
  it("does not store its logs twice within an hour, however it is compressed", async () => {
    const w = await ready();
    const body = logs([...many(150), { severity: 9 }]);
    for (const gzip of [true, false, true]) expect((await w.sendLogs(body, { gzip })).rejected).toBeNull();
    expect(w.stored()).toHaveLength(150);
    expect((await w.telemetry()).week).toMatchObject({ requests: 3, accepted: 450, repeated: 300, filtered: { info: 1 } });
    w.now += HOUR + 1;
    await w.sendLogs(body);
    expect(w.stored()).toHaveLength(300);
  });

  it("is another one with other bytes, another credential, or no time at all", async () => {
    const w = await ready();
    await w.write([{ at: 1 }]);
    await w.write([{ at: 2 }]);
    const other = await w.newCredential(w.id, { signals: ["logs"] });
    await w.sendLogs(logs([{ at: 1 }]), {}, other.secret);
    expect(w.stored()).toHaveLength(3);
    await w.write([{ at: null }]);
    await w.write([{ at: null }]);
    expect(w.stored()).toHaveLength(5);
  });

  it("goes on after the last one that is stored when the database failed in the middle", async () => {
    const w = await ready();
    const body = logs([{ at: -10 * DAY }, ...many(250)]);
    w.telemetryDb.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON backend_logs WHEN NEW.time_us >= ${(START + 150) * 1_000} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );
    const failed = await w.sendLogs(body);
    expect(failed).toMatchObject({ status: 503, message: "Pulso could not store the logs" });
    expect(failed.headers.get("retry-after")).toBe("30");
    // The part that failed left nothing.
    expect(w.stored()).toHaveLength(99);
    w.telemetryDb.exec("DROP TRIGGER broken");
    expect((await w.sendLogs(body)).status).toBe(200);
    expect(new Set(w.stored().map((l) => l.time_us)).size).toBe(250);
    expect(w.stored()).toHaveLength(250);
  });
});

describe("what a credential may write", () => {
  it("is only traces unless somebody chose logs", async () => {
    const w = await ready();
    const { secret, credential } = await w.newCredential(w.id, { signals: undefined });
    expect(await w.sendLogs(logs([{}]), {}, secret)).toMatchObject({
      status: 403,
      message: "This credential may not write logs. Whoever manages the app can allow it in Pulso",
    });
    const path = `${w.base}/backend-credentials/${credential.id}`;
    const change = async (body: unknown) => (await w.api(path, { method: "PATCH", body })).status;
    expect(await change({ signals: ["logs"], logs: { minLevel: "info" } })).toBe(200);
    expect((await w.sendLogs(logs([{ severity: 9 }]), {}, secret)).status).toBe(200);
    expect((await w.send(secret, request([span()]))).status).toBe(403);
    expect(w.stored()).toHaveLength(1);
    expect(await change({ signals: ["traces"] })).toBe(200);
    expect((await w.sendLogs(logs([{}]), {}, secret)).status).toBe(403);
    for (const wrong of [{}, { signals: [] }, { signals: ["logs", "logs"] }, { signals: ["metrics"] }, { logs: { text: "all" } }])
      expect(await change(wrong)).toBe(400);
    const { entries } = (await w.api("/api/audit")).body as { entries: { action: string; details: object }[] };
    expect(entries.filter((e) => e.action === "backend_credential.update")).toHaveLength(2);
  });

  it("stops in the middle of a request when it is taken away", async () => {
    const w = await ready();
    const large = w.sendLogs(logs(many(3_000)));
    while (w.stored().length === 0) await new Promise((resolve) => setImmediate(resolve));
    await w.api(`${w.base}/backend-credentials/${w.credentialId}`, { method: "PATCH", body: { signals: ["traces"] } });
    expect((await large).status).toBe(401);
    expect(w.stored().length).toBeLessThan(3_000);
  });

  it("is one app, one environment and maybe one service", async () => {
    const w = await ready({}, { service: "shop" });
    const sent = await w.sendLogs(
      together(
        logs([{}]),
        logs([{}, {}], { ...SHOP, "service.name": "other" }),
        logs([{}], { ...SHOP, "deployment.environment.name": "staging" }),
      ),
    );
    expect(sent.rejected).toBe(3);
    expect((await w.telemetry()).week.rejected).toEqual({ other_service: 2, other_environment: 1 });
    const elsewhere = (await w.newApp("Other")).id;
    expect((await w.api(`/api/apps/${elsewhere}/backend-logs`)).body.logs).toEqual([]);
    const [mine] = (await w.search()).logs;
    expect((await w.api(`/api/apps/${elsewhere}/backend-logs?group=${mine!.group}`)).body.logs).toEqual([]);
  });

  it("is nothing without a good secret, or when the operator turned it off", async () => {
    const w = await ready();
    for (const secret of [null, "otlp_wrong", w.publicKey])
      expect((await w.send(secret, logs([{}]), { path: "/v1/logs" })).status).toBe(401);
    expect((await w.app.request("/v1/logs", { method: "OPTIONS" })).status).toBe(405);
    const off = await ready({ backendLogs: { ...DEFAULT_LOGS, enabled: false } });
    expect(await off.sendLogs(logs([{}]))).toMatchObject({ status: 403, message: expect.stringContaining("PULSO_LOGS=off") });
    expect((await off.send(off.secret, request([span()]))).status).toBe(200);
    expect((await off.telemetry()).enabled).toBe(false);
  });
});

describe("limits", () => {
  it("answers what cannot be taken like the traces do", async () => {
    const w = await ready();
    const statuses = [
      await w.sendLogs(logs([{}]), { headers: { "content-type": "application/json" } }),
      await w.sendLogs(logs([{}]), { headers: { "content-encoding": "zstd" } }),
      await w.sendLogs(new TextEncoder().encode("nonsense")),
      // 20 MiB of nothing in some KB.
      await w.sendLogs(message(9, new Uint8Array(BACKEND_LIMITS.decompressedBytes + 1)), { gzip: true }),
    ].map((r) => r.status);
    expect(statuses).toEqual([415, 415, 400, 413]);
    expect((await w.telemetry()).week.refused).toEqual({ unsupported: 2, malformed: 1, too_large: 1 });
    expect(w.stored()).toEqual([]);
  });

  it("one signal that sends too much leaves the other as it was", async () => {
    const w = await ready({ backendLogs: { ...DEFAULT_LOGS, logsPerMinute: 1_000 } });
    expect((await w.sendLogs(logs(many(300)))).status).toBe(200);
    const wait = await w.sendLogs(logs([{}]));
    expect(wait.status).toBe(429);
    expect(Number(wait.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await w.send(w.secret, request([span()]))).status).toBe(200);
    // And a request of logs that does not end does not stop the traces either.
    const slow = await ready();
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const waiting = Array.from({ length: BACKEND_LIMITS.requestsPerCredential }, () =>
      slow.sendLogs(new ReadableStream<Uint8Array>({ start: (c) => void controllers.push(c) })),
    );
    await Bun.sleep(5);
    expect((await slow.sendLogs(logs([{}]))).status).toBe(503);
    expect((await slow.send(slow.secret, request([span()]))).status).toBe(200);
    for (const c of controllers) c.close();
    expect((await Promise.all(waiting)).every((r) => r.status === 200)).toBe(true);
  });

  it("answers the apps between two parts of a large batch", async () => {
    const w = await ready({}, { signals: BOTH });
    let [done, between] = [false, 0];
    const large = w.sendLogs(logs(many(3_000))).then((sent) => {
      done = true;
      return sent;
    });
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      const res = await w.app.request(`/v1/ingest?key=${w.publicKey}`, { method: "POST", body: '{"events":[]}' });
      expect(res.status).toBe(200);
      between++;
    }
    expect((await large).status).toBe(200);
    expect(between).toBeGreaterThan(2);
  });
});
