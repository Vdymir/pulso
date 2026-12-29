// Certificates against real TLS servers of this machine, with the real client. An authority made for each run signs them,
// and their dates are far from now, or measured from it, so that no date or time of day changes the result.
import { afterAll, beforeAll, expect, it } from "bun:test";
import type net from "node:net";
import tls from "node:tls";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- keys for the test servers.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { DateTime, Effect } from "effect";
import { createDestinations } from "../src/monitor-address.ts";
import type { CheckedCertificate } from "../src/monitor-certificates.ts";
import { check, type CheckTarget } from "../src/monitor-check.ts";
import { createTransport } from "../src/monitor-http.ts";
import { inspectCertificate } from "../src/monitor-tls.ts";
import { DAY, nowMillis } from "../src/util.ts";
import { MINUTE, monitorServer } from "./helpers/monitors.ts";

const HOST = "api.example.invalid";
let folder: string;
let authority: string;
const read = (name: string) => fs.readFileSync(join(folder, name), "utf8");
const EC = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
/** 20270131120000Z, the form that openssl reads. */
const stamp = (at: number) => `${DateTime.formatIso(DateTime.makeUnsafe(at)).replace(/[-:T]/g, "").slice(0, 14)}Z`;
const [Y2020, Y2021, Y2040, Y2045] = [2020, 2021, 2040, 2045].map((year) => Date.UTC(year, 0, 1)) as [
  number,
  number,
  number,
  number,
];

/** A certificate for `names` signed by the authority, or by itself. */
const issue = async (name: string, names: string, from: number, to: number, selfSigned = false) => {
  const file = (extension: string) => join(folder, `${name}.${extension}`);
  fs.writeFileSync(
    file("cnf"),
    `[ca]\ndefault_ca=d\n[d]\ndir=${folder}\ndatabase=${file("txt")}\nnew_certs_dir=${folder}\nrand_serial=yes\ndefault_md=sha256\npolicy=p\nx509_extensions=e\n[p]\ncommonName=supplied\n[e]\nsubjectAltName=${names}\n`,
  );
  fs.writeFileSync(file("txt"), "");
  await Bun.$`openssl req ${EC} -keyout ${file("key")} -out ${file("csr")} -subj /CN=${name}`.quiet();
  const signer = selfSigned
    ? ["-selfsign", "-keyfile", file("key")]
    : ["-cert", join(folder, "ca.pem"), "-keyfile", join(folder, "ca.key")];
  await Bun.$`openssl ca -batch -notext -config ${file("cnf")} ${signer} -in ${file("csr")} -out ${file("pem")} -startdate ${stamp(from)} -enddate ${stamp(to)}`.quiet();
  return { cert: read(`${name}.pem`), key: read(`${name}.key`) };
};

const servers: tls.Server[] = [];
/** Handshakes that ended, and requests that arrived, by port. */
const handshakes = new Map<number, number>();
const requests = new Map<number, number>();
const serve = async (options: tls.TlsOptions, answer = "HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n") => {
  const server = tls.createServer(options, (socket) => {
    handshakes.set(port, (handshakes.get(port) ?? 0) + 1);
    socket.on("error", () => {});
    socket.once("data", () => {
      requests.set(port, (requests.get(port) ?? 0) + 1);
      socket.end(answer);
    });
  });
  server.on("tlsClientError", () => {});
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return port;
};

const now = nowMillis();
const SOON = now + 5 * DAY + DAY / 2;
let valid: { cert: string; key: string };
let ports: Record<string, number>;
beforeAll(async () => {
  folder = fs.mkdtempSync(join(tmpdir(), "pulso-monitor-tls-"));
  await Bun.$`openssl req -x509 ${EC} -keyout ${join(folder, "ca.key")} -out ${join(folder, "ca.pem")} -days 3650 -subj /CN=Test`.quiet();
  authority = read("ca.pem");
  const names = `DNS:${HOST},IP:127.0.0.1`;
  const kinds = {
    valid: issue("valid", names, Y2020, Y2040),
    expired: issue("expired", names, Y2020, Y2021),
    future: issue("future", names, Y2040, Y2045),
    other: issue("other", "DNS:other.example.invalid", Y2020, Y2040),
    own: issue("own", names, Y2020, Y2040, true),
    soon: issue("soon", names, Y2020, SOON),
  };
  valid = await kinds.valid;
  ports = Object.fromEntries(
    await Promise.all(Object.entries(kinds).map(async ([name, made]) => [name, await serve(await made)] as const)),
  );
}, 60_000);
afterAll(() => {
  for (const server of servers) server.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

const run = async (
  url: string,
  target: Partial<CheckTarget> = {},
  { ca = authority, mayInspect = true, allow = "127.0.0.1" } = {},
) => {
  const seen: CheckedCertificate[] = [];
  let sent = 0;
  const result = await Effect.runPromise(
    check(
      { url, method: "GET", timeoutMs: 4_000, expectedStatus: ["200"], expectedText: null, maxRedirects: 0, ...target },
      {
        destinations: createDestinations(allow),
        resolve: () => Effect.succeed(["127.0.0.1"]),
        transport: createTransport({ ca }),
        inspect: inspectCertificate,
        mayInspect: () => mayInspect,
        hasNetwork: () => true,
        now: nowMillis,
        onRequest: () => sent++,
        onCertificate: (certificate) => seen.push(certificate),
      },
    ),
  );
  expect(seen.length).toBeLessThanOrEqual(1);
  return { result, seen: seen[0], sent };
};
const at = (kind: string, host = HOST) => `https://${host}:${ports[kind]}/`;

it("reads a valid certificate from the connection of the check", async () => {
  for (const host of [HOST, "127.0.0.1"]) {
    const { result, seen, sent } = await run(at("valid", host));
    expect(result.outcome).toBe("ok");
    expect(seen).toMatchObject({ problem: null, validFrom: Y2020, validTo: Y2040, redirects: 0, inspected: false });
    expect(seen?.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(sent).toBe(1);
  }
  expect(handshakes.get(ports.valid!)).toBe(2);
  // Also when the answer is not the expected one.
  const { result, seen } = await run(at("valid"), { expectedStatus: ["204"] });
  expect([result.reason, seen?.problem]).toEqual(["status", null]);
});

it("says why a certificate is not valid, without sending it a request", async () => {
  const cases = [
    ["expired", "expired", Y2020, Y2021],
    ["future", "not_yet_valid", Y2040, Y2045],
    ["other", "other_name", Y2020, Y2040],
    ["own", "self_signed", Y2020, Y2040],
  ] as const;
  for (const [kind, problem, validFrom, validTo] of cases) {
    const { result, seen } = await run(at(kind));
    expect([kind, result]).toMatchObject([kind, { outcome: "failed", reason: "tls", status: null }]);
    expect([kind, seen]).toMatchObject([kind, { problem, validFrom, validTo }]);
    expect(requests.get(ports[kind]!)).toBeUndefined();
  }
  // Signed by an authority that this machine does not trust.
  const before = requests.get(ports.valid!);
  const { result, seen } = await run(at("valid"), {}, { ca: read("own.pem") });
  expect([result.reason, seen?.problem, seen?.validTo]).toEqual(["tls", "untrusted", Y2040]);
  expect(requests.get(ports.valid!)).toBe(before!);
});

it("makes the extra handshake only when it is allowed, needed and possible", async () => {
  const quiet = await run(at("expired"), {}, { mayInspect: false });
  expect(quiet.seen).toMatchObject({ problem: "expired", validTo: null, inspected: false });
  expect(quiet.sent).toBe(1);
  // It counts as a request.
  expect((await run(at("expired"))).sent).toBe(2);
  // The runtime already gives this one.
  expect((await run(at("other"))).sent).toBe(1);
  // Something wrong with TLS that is not the certificate says nothing about it.
  const plain = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (socket) => void socket.end("nonsense\r\n\r\n") } });
  try {
    const refused = await run(`https://${HOST}:${plain.port}/`);
    expect([refused.result.reason, refused.seen]).toEqual(["tls", undefined]);
  } finally {
    plain.stop(true);
  }
  expect((await run(at("expired"), {}, { allow: "10.0.0.1" })).seen).toBeUndefined();
  // A server that takes the connection and never answers does not hold the check for longer than its limit.
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    const dates = inspectCertificate({ url: new URL(`https://${HOST}:${silent.port}/`), address: "127.0.0.1", timeoutMs: 50 });
    expect(await Effect.runPromise(dates)).toEqual({ validFrom: null, validTo: null, fingerprint: null });
  } finally {
    silent.stop(true);
  }
});

it("watches the certificate that matters most among redirects", async () => {
  const to = (kind: string) => `HTTP/1.1 302 Found\r\nlocation: ${at(kind)}\r\ncontent-length: 0\r\n\r\n`;
  const follow = { maxRedirects: 1 };
  const [toSoon, toExpired] = [await serve(valid, to("soon")), await serve(valid, to("expired"))];
  const sooner = await run(`https://${HOST}:${toSoon}/`, follow);
  expect(sooner.result.outcome).toBe("ok");
  expect(sooner.seen).toMatchObject({ problem: null, redirects: 1 });
  const broken = await run(`https://${HOST}:${toExpired}/`, follow);
  expect(broken.result.reason).toBe("tls");
  expect(broken.seen).toMatchObject({ problem: "expired", validTo: Y2021, redirects: 1 });
  // Without following it, what is behind does not matter.
  expect((await run(`https://${HOST}:${toExpired}/`, { expectedStatus: ["302"] })).seen).toMatchObject({ validTo: Y2040 });
});

it("keeps the last certificate of a monitor, and notices when it is renewed", async () => {
  let context = tls.createSecureContext({ cert: read("soon.pem"), key: read("soon.key") });
  const port = await serve({ cert: read("soon.pem"), key: read("soon.key"), SNICallback: (_, done) => done(null, context) });
  const s = await monitorServer({
    clock: { now },
    monitors: {
      enabled: true,
      allow: "127.0.0.1",
      inject: {
        resolve: () => Effect.succeed(["127.0.0.1"]),
        transport: createTransport({ ca: authority }),
        inspect: inspectCertificate,
        // A jump of the clock moves the next check to a random moment. This one is right now.
        random: () => 0,
      },
    },
  });
  const appId = await s.createApplication("Shop");
  await s.tick();
  const { id, certificate } = await s.monitor(appId, await s.service(appId), { url: `https://${HOST}:${port}/` });
  expect(certificate).toBeNull();
  const seen = async () => (await s.show(appId, id)).monitor.certificate;
  const next = async () => {
    s.clock.now += MINUTE;
    await s.tick();
    return seen();
  };

  const first = await next();
  expect(first).toMatchObject({ valid: true, problem: null, daysLeft: 5, redirects: 0, since: s.clock.now });
  expect(first.validTo).toBe(Math.floor(SOON / 1000) * 1000);
  const since = s.clock.now;
  expect(await next()).toMatchObject({ since, checkedAt: s.clock.now });

  context = tls.createSecureContext(valid);
  expect(await next()).toMatchObject({ validTo: Y2040, since: s.clock.now });

  context = tls.createSecureContext({ cert: read("expired.pem"), key: read("expired.key") });
  const handshakesBefore = handshakes.get(port)!;
  const expired = await next();
  expect(expired).toMatchObject({ valid: false, problem: "expired", validTo: Y2021, since: s.clock.now });
  expect(expired.daysLeft).toBeLessThan(-2_000);
  // The dates stay without asking for them each time.
  const calls = handshakes.get(port)! - handshakesBefore;
  expect(await next()).toMatchObject({ problem: "expired", validTo: Y2021, since: expired.since, checkedAt: s.clock.now });
  expect(handshakes.get(port)! - handshakesBefore).toBeLessThanOrEqual(calls + 1);
  expect((await s.show(appId, id)).results[0]).toMatchObject({ outcome: "failed", reason: "tls" });

  // While nobody checks it, a certificate still expires.
  context = tls.createSecureContext({ cert: read("soon.pem"), key: read("soon.key") });
  await next();
  s.clock.now += 6 * DAY;
  expect(await seen()).toMatchObject({ valid: false, problem: "expired", daysLeft: -1 });

  // Nothing written in a certificate is kept or shown.
  const { text } = await s.call(`/api/apps/${appId}/monitors/${id}`);
  expect(text).not.toContain("CN=");
  await s.call(`/api/apps/${appId}/monitors/${id}`, "PUT", { name: "health", url: "http://api.example.invalid/" });
  expect(await seen()).toBeNull();
}, 20_000);
