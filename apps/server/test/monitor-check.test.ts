// What a check decides, with a made-up network: no socket is opened here.
import { expect, it } from "bun:test";
import { Effect } from "effect";
import { createDestinations } from "../src/monitor-address.ts";
import { check, type CheckDeps, type CheckTarget } from "../src/monitor-check.ts";
import { type Answer, CheckFailure, type Exchange } from "../src/monitor-http.ts";
import type { CheckReason } from "../src/monitor-schemas.ts";

const HOST = "http://api.example.invalid/health";
const answer = (status: number, extra: Partial<Answer> = {}): Answer => ({ status, location: null, body: null, ...extra });
const fails = (reason: CheckReason, connected = false) => Effect.fail(new CheckFailure({ reason, connected }));
const redirect = (location: string | null, status = 302) => answer(status, { location });

interface Network {
  dns?: Record<string, string[] | CheckReason>;
  /** The answer of each request, by its URL, or for all of them. */
  serve?: (exchange: Exchange) => Effect.Effect<Answer, CheckFailure>;
  allow?: string;
  network?: boolean;
}
const world = ({ dns = {}, serve = () => Effect.succeed(answer(200)), allow = "", network = true }: Network = {}) => {
  const sent: string[] = [];
  const looked: string[] = [];
  const clock = { now: 1_000 };
  const deps: CheckDeps = {
    destinations: createDestinations(allow),
    resolve: (host) => {
      looked.push(host);
      const found = dns[host] ?? ["93.184.216.34"];
      return typeof found === "string" ? fails(found) : Effect.succeed(found);
    },
    transport: (exchange) => {
      sent.push(`${exchange.address} ${exchange.url.href}`);
      return serve(exchange);
    },
    hasNetwork: () => network,
    now: () => clock.now,
    onRequest: () => {},
  };
  const run = (target: Partial<CheckTarget> = {}) =>
    Effect.runPromise(
      check(
        {
          url: HOST,
          method: "GET",
          timeoutMs: 1_000,
          expectedStatus: ["200-299"],
          expectedText: null,
          maxRedirects: 0,
          ...target,
        },
        deps,
      ),
    );
  return { run, sent, looked, clock };
};

it("connects to an address that was checked, and looks the name up once per request", async () => {
  const w = world({ dns: { "api.example.invalid": ["93.184.216.34"] } });
  expect(await w.run()).toMatchObject({ outcome: "ok", reason: null, status: 200 });
  expect(w.sent).toEqual([`93.184.216.34 ${HOST}`]);
  expect(w.looked).toEqual(["api.example.invalid"]);
});

it("sends nothing when any address of the name is closed", async () => {
  for (const addresses of [
    ["127.0.0.1"],
    ["93.184.216.34", "10.0.0.1"],
    ["::ffff:169.254.169.254"],
    ["93.184.216.34", "fe80::1%en0"],
  ]) {
    const w = world({ dns: { "api.example.invalid": addresses } });
    expect(await w.run()).toEqual({ at: 1_000, outcome: "inconclusive", reason: "blocked", status: null, durationMs: null });
    expect(w.sent).toEqual([]);
  }
});

it("gains nothing from a name that changes between two checks", async () => {
  const dns: Record<string, string[]> = { "api.example.invalid": ["93.184.216.34"] };
  const w = world({ dns });
  expect((await w.run()).outcome).toBe("ok");
  dns["api.example.invalid"] = ["169.254.169.254"];
  expect((await w.run()).reason).toBe("blocked");
  expect(w.sent).toHaveLength(1);
});

it("does not follow redirects unless it was asked to", async () => {
  const w = world({ serve: () => Effect.succeed(redirect("http://other.example.invalid/")) });
  expect(await w.run()).toMatchObject({ outcome: "failed", reason: "status", status: 302 });
  expect(await w.run({ expectedStatus: ["302"] })).toMatchObject({ outcome: "ok", status: 302 });
  expect(w.sent).toHaveLength(2);
});

it("checks each hop like the first one", async () => {
  const to = (location: string | null, network: Network = {}) =>
    world({ ...network, serve: ({ url }) => Effect.succeed(url.href === HOST ? redirect(location) : answer(200)) });
  const good = to("https://other.example.invalid/a?b=1");
  expect((await good.run({ maxRedirects: 1 })).outcome).toBe("ok");
  expect(good.sent[1]).toBe("93.184.216.34 https://other.example.invalid/a?b=1");

  for (const location of [
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:4318/api/apps",
    "http://[::ffff:10.0.0.1]/",
    "//2130706433/",
    "http://other.example.invalid:6379/",
    "http://private.example.invalid/",
  ]) {
    const w = to(location, { dns: { "private.example.invalid": ["192.168.0.1"] } });
    expect([location, (await w.run({ maxRedirects: 3 })).reason]).toEqual([location, "blocked"]);
    expect(w.sent).toHaveLength(1);
  }
  for (const location of [
    null,
    "",
    "file:///etc/passwd",
    "gopher://x/",
    "http://u:p@other.example.invalid/",
    "http://[bad/",
    `/${"a".repeat(3_000)}`,
  ]) {
    const w = to(location);
    expect((await w.run({ maxRedirects: 3 })).reason).toBe("redirects");
    expect(w.sent).toHaveLength(1);
  }
});

it("stops after the redirects that it may follow, and never leaves TLS", async () => {
  const loop = world({ serve: () => Effect.succeed(redirect("/health")) });
  expect((await loop.run({ maxRedirects: 2 })).reason).toBe("redirects");
  expect(loop.sent).toHaveLength(3);
  const downgrade = world({ serve: () => Effect.succeed(redirect(HOST)) });
  expect((await downgrade.run({ url: "https://api.example.invalid/", maxRedirects: 2 })).reason).toBe("redirects");
  expect(downgrade.sent).toHaveLength(1);
});

it("tries the other addresses only while none took the connection", async () => {
  const dns = { "api.example.invalid": ["2606:4700::1", "93.184.216.34"] };
  const w = world({ dns, serve: ({ address }) => (address.includes(":") ? fails("no_network") : Effect.succeed(answer(200))) });
  expect((await w.run()).outcome).toBe("ok");
  const reset = world({ dns, serve: () => fails("connection", true) });
  expect((await reset.run()).reason).toBe("connection");
  expect(reset.sent).toHaveLength(1);
  const refused = world({ dns, serve: ({ address }) => fails(address.includes(":") ? "connection" : "no_network") });
  expect((await refused.run()).reason).toBe("connection");
});

it("compares the status and the text, and keeps neither the body nor its text", async () => {
  const body = Buffer.from('{"status":"ok","secret":"hunter2"}');
  const w = world({ serve: () => Effect.succeed(answer(200, { body })) });
  expect((await w.run({ expectedText: '"status":"ok"' })).outcome).toBe("ok");
  const missing = await w.run({ expectedText: ".*" });
  expect(missing).toMatchObject({ outcome: "failed", reason: "text", status: 200 });
  expect(JSON.stringify(missing)).not.toContain("hunter2");
  expect((await w.run({ expectedStatus: ["204", "300-399"] })).reason).toBe("status");
  const compressed = world({ serve: () => Effect.succeed(answer(200, { body: null })) });
  expect((await compressed.run({ expectedText: "ok" })).reason).toBe("bad_response");
});

it("limits the total time, redirects and lookups included", async () => {
  const slow = world({ serve: () => Effect.never });
  expect(await slow.run({ timeoutMs: 20 })).toMatchObject({ outcome: "failed", reason: "timeout", status: null });
  let hops = 0;
  const drip = world({
    serve: () =>
      Effect.delay(
        Effect.sync(() => redirect(`/${hops++}`)),
        "15 millis",
      ),
  });
  expect((await drip.run({ timeoutMs: 35, maxRedirects: 3 })).reason).toBe("timeout");
});

it("tells a service that fails from a server that cannot look", async () => {
  const dns = (reason: CheckReason) => ({ "api.example.invalid": reason });
  expect(await world({ dns: dns("dns_not_found") }).run()).toMatchObject({ outcome: "failed", reason: "dns_not_found" });
  expect(await world({ dns: { "api.example.invalid": [] } }).run()).toMatchObject({ reason: "dns_not_found" });
  expect(await world({ dns: dns("dns_unavailable") }).run()).toMatchObject({ outcome: "inconclusive" });
  expect(await world({ dns: dns("dns_not_found"), network: false }).run()).toMatchObject({
    outcome: "inconclusive",
    reason: "no_network",
  });
  expect(await world({ serve: () => fails("timeout"), network: false }).run()).toMatchObject({ reason: "no_network" });
  // What runs on this machine does not need a network.
  const local = world({ allow: "127.0.0.1", serve: () => fails("connection"), network: false });
  expect(await local.run({ url: "http://127.0.0.1:9/" })).toMatchObject({ outcome: "failed", reason: "connection" });
});
