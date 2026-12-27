import { afterEach, describe, expect, it } from "bun:test";
import { gzipSync } from "node:zlib";
import { createErrors } from "../src/errors-only.js";
import { createPulso } from "../src/index.js";
import {
  analytics,
  createClient,
  errors,
  feedback,
  flags,
  memoryStorage,
  type ModularOptions,
  performance,
  type PulsoModule,
} from "../src/modules.js";
import { fakeServer, options as shared } from "./helpers.js";

const open: { close: () => void }[] = [];
const keep = <C extends { close: () => void }>(client: C): C => {
  open.push(client);
  return client;
};
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});

const server = () => fakeServer((path) => ({ json: path === "/v1/flags" ? { flags: { beta: true } } : { ok: true } }));
const base = (fetch: typeof globalThis.fetch) => ({
  endpoint: "https://pulso.test",
  publicKey: "pk_test_123",
  storage: memoryStorage(),
  app: { version: "1.2.0", platform: "ios" },
  fetch,
});
const compose = <const M extends readonly PulsoModule[]>(
  fetch: typeof globalThis.fetch,
  modules: M,
  more: Partial<ModularOptions<M>> = {},
) => keep(createClient({ ...base(fetch), ...more, modules }));

describe("createErrors", () => {
  it("sends errors and nothing else: no flags, sessions or timers", async () => {
    const { fetch, calls, events } = server();
    const pulso = keep(createErrors({ ...base(fetch), captureUnhandled: false, user: { id: "ana" } }));
    pulso.addBreadcrumb({ category: "ui", message: "Tapped pay" });
    pulso.captureException(new Error("boom"));
    await pulso.flush();
    expect(calls.map((c) => c.path)).toEqual(["/v1/ingest"]);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ kind: "error", message: "boom", userId: "ana", ctx: { appVersion: "1.2.0" } });
    expect(events()[0].breadcrumbs).toMatchObject([{ message: "Tapped pay" }]);
    // The server would take it for a session without crashes.
    expect(events()[0]).not.toHaveProperty("sessionId");
    expect(pulso.getConsent()).toEqual({ analytics: false, crashes: true, performance: false });
  });

  it("does not have the methods of other modules, in types nor at run time", () => {
    const pulso = keep(createErrors({ ...base(server().fetch), captureUnhandled: false }));
    // @ts-expect-error -- `track` belongs to analytics()
    expect(pulso.track).toBeUndefined();
    // @ts-expect-error -- `getFlag` belongs to flags()
    expect(pulso.getFlag).toBeUndefined();
    // Granting a consent that no module acts on starts nothing.
    pulso.setConsent({ analytics: true, performance: true });
    expect(pulso.getConsent()).toEqual({ analytics: false, crashes: true, performance: false });
  });

  it("sends sessions only when asked, and never without consent", async () => {
    const run = async (more: object) => {
      const { fetch, events } = server();
      const pulso = keep(createErrors({ ...base(fetch), captureUnhandled: false, sessions: true, ...more }));
      await pulso.ready;
      pulso.captureException(new Error("boom"));
      await pulso.flush();
      return events();
    };
    const [start, error] = await run({});
    expect([start.kind, error.kind]).toEqual(["session_start", "error"]);
    expect(error.sessionId).toBe(start.sessionId);
    const refused = await run({ consent: { analytics: false } });
    expect(refused.map((e) => [e.kind, e.sessionId])).toEqual([["error", undefined]]);
  });

  it("stops and resumes with crash consent", async () => {
    const { fetch, events } = server();
    const pulso = keep(createErrors({ ...base(fetch), captureUnhandled: false, consent: { crashes: false } }));
    pulso.captureException(new Error("before"));
    pulso.setConsent({ crashes: true });
    pulso.captureException(new Error("after"));
    await pulso.flush();
    expect(events().map((e) => e.message)).toEqual(["after"]);
  });

  it("captures unhandled errors by default and stops when closed", async () => {
    const { fetch, events } = server();
    const before = process.listenerCount("uncaughtExceptionMonitor");
    const pulso = createErrors(base(fetch));
    expect(process.listenerCount("uncaughtExceptionMonitor")).toBe(before + 1);
    process.emit("uncaughtExceptionMonitor", new Error("unhandled"), "uncaughtException");
    await pulso.flush();
    expect(events()[0]).toMatchObject({ message: "unhandled", fatal: true, handled: false });
    pulso.close();
    expect(process.listenerCount("uncaughtExceptionMonitor")).toBe(before);
  });

  it("sends after a restart what an earlier launch could not", async () => {
    const storage = memoryStorage();
    const offline = fakeServer(() => "network-error");
    const first = createErrors({ ...base(offline.fetch), storage, captureUnhandled: false });
    first.captureException(new Error("boom"), { fatal: true });
    await first.flush();
    first.close();
    const { fetch, events } = server();
    const second = keep(createErrors({ ...base(fetch), storage, captureUnhandled: false }));
    await second.flush();
    expect(events().map((e) => e.message)).toEqual(["boom"]);
  });

  it("is inert with a wrong configuration", async () => {
    const pulso = createErrors({ endpoint: null, publicKey: "pk_demo" });
    expect(pulso.enabled).toBe(false);
    pulso.captureException(new Error("ignored"));
    pulso.setErrorReporting(true);
    expect(pulso.getRecentErrors()).toEqual([]);
    await pulso.flush();
  });
});

describe("createClient", () => {
  it("shares one queue and one identity between its modules", async () => {
    const { fetch, calls, events } = server();
    const pulso = compose(fetch, [errors({ captureUnhandled: false }), analytics(), flags({ defaults: { beta: false } })]);
    expect(pulso.isEnabled("beta")).toBe(false);
    await pulso.refreshFlags();
    expect(pulso.isEnabled("beta")).toBe(true);
    pulso.track("paid");
    pulso.captureException(new Error("boom"));
    await pulso.flush();
    expect(calls.filter((c) => c.path === "/v1/ingest")).toHaveLength(1);
    expect(events().map((e) => e.kind)).toEqual(["session_start", "track", "error"]);
    expect(new Set(events().map((e) => `${e.anonymousId} ${e.sessionId}`)).size).toBe(1);
    // The error remembers what the person did.
    expect(events()[2].breadcrumbs).toMatchObject([{ category: "track", message: "paid" }]);
  });

  it("reads flags without recording anything", async () => {
    const { fetch, calls } = server();
    const pulso = compose(fetch, [flags()]);
    await pulso.identify("ana");
    await pulso.flush();
    expect(new Set(calls.map((c) => c.path))).toEqual(new Set(["/v1/flags"]));
    expect(calls.at(-1)?.body.context.userId).toBe("ana");
  });

  it("measures performance with its consent, without events of its own", async () => {
    const { fetch, events } = server();
    const pulso = compose(fetch, [performance()]);
    await pulso.ready;
    pulso.recordMetric("list.rows", 3, "count");
    pulso.setConsent({ performance: false });
    pulso.recordMetric("list.rows", 4, "count");
    await pulso.flush();
    expect(events().map((e) => e.kind)).toEqual(["session_start"]);
  });

  it("adds the last errors to a bug report only with the errors module", async () => {
    const report = async (modules: readonly PulsoModule[]) => {
      const { fetch, calls } = server();
      const pulso = compose(fetch, modules) as unknown as ReturnType<typeof createPulso>;
      pulso.captureException?.(new Error("boom"));
      await pulso.reportBug({ message: "It failed" });
      return calls.find((c) => c.path === "/v1/feedback")?.body.metadata.recentErrors;
    };
    expect(await report([feedback()])).toEqual([]);
    expect(await report([feedback(), errors({ captureUnhandled: false })])).toMatchObject([{ message: "boom" }]);
  });

  it("gives integrations a client with the methods of its modules", async () => {
    const { fetch } = server();
    const seen: string[] = [];
    const pulso = compose(fetch, [errors({ captureUnhandled: false })], {
      integrations: [
        (client) => {
          client.captureMessage("from an integration");
          return () => seen.push("closed");
        },
      ],
    });
    await pulso.ready;
    await Promise.resolve();
    await Promise.resolve();
    expect(pulso.getRecentErrors()).toMatchObject([{ message: "from an integration" }]);
    pulso.close();
    expect(seen).toEqual(["closed"]);
  });

  it("keeps createPulso the same as every module together", () => {
    const { fetch } = server();
    const all = compose(fetch, [analytics(), errors({ captureUnhandled: false }), performance(), flags(), feedback()]);
    const pulso = keep(createPulso(shared({ fetch })));
    expect(Object.keys(all).sort()).toEqual(Object.keys(pulso).sort());
    // Missing keys give a client that does nothing, with the same methods.
    expect(Object.keys(createPulso({ publicKey: null })).sort()).toEqual(Object.keys(pulso).sort());
  });
});

describe("what an app bundles", () => {
  const bundle = async (code: string) => {
    const entry = `${import.meta.dir}/__entry__.ts`;
    const { outputs, success } = await Bun.build({
      entrypoints: [entry],
      files: { [entry]: code },
      minify: true,
      metafile: true,
      target: "browser",
    });
    expect(success).toBe(true);
    const text = await (outputs[0] as Blob).text();
    return { text, gzip: gzipSync(text).length };
  };

  it("brings only the error code with createErrors", async () => {
    const one = await bundle(`import { createErrors } from "../src/errors-only.js"; globalThis.pulso = createErrors({});`);
    const all = await bundle(`import { createPulso } from "../src/index.js"; globalThis.pulso = createPulso({});`);
    for (const other of ["/v1/flags", "reportBug", "completeSurvey", "traceparent", "app_installed", "campaign_open"]) {
      expect([other, all.text.includes(other), one.text.includes(other)]).toEqual([other, true, false]);
    }
    expect(one.gzip).toBeLessThan(all.gzip * 0.55);
  });
});
