// Monitors against real servers of this machine, with the real HTTP client: what is pinned, verified and limited here is
// what the runtime does. Loopback is only reachable because these tests set PULSO_MONITOR_ALLOW's value.
import { afterAll, beforeAll, expect, it } from "bun:test";
import { gzipSync } from "node:zlib";
// Hostile servers need raw sockets.
import net from "node:net";
import tls from "node:tls";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- keys for the test servers.
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { Effect } from "effect";
import { createDestinations } from "../src/monitor-address.ts";
import { check, type CheckTarget } from "../src/monitor-check.ts";
import { createTransport, systemResolver, type Resolver } from "../src/monitor-http.ts";
import { nowMillis } from "../src/util.ts";

type Behavior = (socket: net.Socket, request: string) => void;
const opened: net.Server[] = [];
/** Sockets that clients did not close. */
const sockets = new Set<net.Socket>();
const listen = async (server: net.Server) => {
  opened.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as net.AddressInfo).port;
};
const track = (socket: net.Socket, behavior: Behavior) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => {});
  socket.once("data", (data) => behavior(socket, data.toString()));
};
const serve = (behavior: Behavior) => listen(net.createServer((socket) => track(socket, behavior)));
const reply = (body: string, headers = "", status = "200 OK") =>
  `HTTP/1.1 ${status}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n${headers}\r\n${body}`;
/** Writes `chunk` until the client goes away, up to a limit that no test should reach. */
const pour = async (socket: net.Socket, chunk: Buffer | string, every: number) => {
  for (let sent = 0; !socket.destroyed && sent < 200_000_000; sent += chunk.length) {
    socket.write(chunk);
    await Bun.sleep(every);
  }
};

interface Certificate {
  cert: string;
  key: string;
}
let folder: string;
const certificate = async (names: string): Promise<Certificate> => {
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${key} -out ${cert} -days 3650 -subj /CN=Test -addext subjectAltName=${names}`.quiet();
  return { cert: fs.readFileSync(cert, "utf8"), key: fs.readFileSync(key, "utf8") };
};
let good: Certificate;
/** The names that clients sent in the TLS handshake. */
const asked: string[] = [];
let securePort: number;

beforeAll(async () => {
  folder = fs.mkdtempSync(join(tmpdir(), "pulso-monitor-"));
  good = await certificate("DNS:api.example.invalid,IP:127.0.0.1");
  const server = tls.createServer({
    ...good,
    SNICallback: (name, done) => {
      asked.push(name);
      done(null, tls.createSecureContext(good));
    },
  });
  server.on("secureConnection", (socket) =>
    track(socket, (s, request) => s.end(reply(`host ${/host: (.*)/i.exec(request)?.[1]?.trim()}`))),
  );
  server.on("tlsClientError", () => {});
  securePort = await listen(server);
});
afterAll(() => {
  for (const socket of sockets) socket.destroy();
  for (const server of opened) server.close();
  fs.rmSync(folder, { recursive: true, force: true });
});

const toLoopback: Resolver = () => Effect.succeed(["127.0.0.1"]);
const run = (
  url: string,
  target: Partial<CheckTarget> = {},
  { ca, resolve = toLoopback, allow = "127.0.0.1" }: { ca?: string; resolve?: Resolver; allow?: string } = {},
) =>
  Effect.runPromise(
    check(
      { url, method: "GET", timeoutMs: 2_000, expectedStatus: ["200"], expectedText: null, maxRedirects: 0, ...target },
      {
        destinations: createDestinations(allow),
        resolve,
        transport: createTransport(ca === undefined ? {} : { ca }),
        hasNetwork: () => true,
        now: nowMillis,
        onRequest: () => {},
      },
    ),
  );
const closed = async () => {
  for (let i = 0; i < 100 && sockets.size > 0; i++) await Bun.sleep(10);
  return sockets.size;
};

it("connects to the address that was checked, without asking DNS or a proxy", async () => {
  const seen: string[] = [];
  const port = await serve((socket, request) => {
    seen.push(request);
    socket.end(reply("fine"));
  });
  const proxied: string[] = [];
  const proxy = await serve((socket, request) => {
    proxied.push(request);
    socket.end(reply("fine"));
  });
  const variables = ["HTTP_PROXY", "http_proxy", "ALL_PROXY"];
  const before = variables.map((name) => process.env[name]);
  for (const name of variables) process.env[name] = `http://127.0.0.1:${proxy}`;
  try {
    // No resolver knows .invalid, so only the pinned address can lead there.
    expect(await run(`http://api.example.invalid:${port}/health`, { expectedText: "fine" })).toMatchObject({
      outcome: "ok",
      status: 200,
    });
  } finally {
    for (const [i, name] of variables.entries()) {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    }
  }
  expect(proxied).toEqual([]);
  const [line, ...headers] = seen[0]!.trim().toLowerCase().split("\r\n");
  expect(line).toBe("get /health http/1.1");
  // Nothing that says whose server this is, and no trace IDs.
  expect(headers.toSorted()).toEqual([
    "accept-encoding: identity",
    "accept: */*",
    "connection: close",
    `host: api.example.invalid:${port}`,
    "user-agent: pulso-monitor",
  ]);
});

it("does not reach this machine when the operator did not allow it", async () => {
  let requests = 0;
  const port = await serve((socket) => {
    requests++;
    socket.end(reply("secret"));
  });
  for (const allow of ["", "10.0.0.0/8", `127.0.0.1:${port + 1}`])
    expect((await run(`http://localhost:${port}/`, {}, { allow, resolve: systemResolver })).reason).toBe("blocked");
  // The name that the operator allows does not open the others that point to the same place.
  expect((await run(`http://other.example.invalid:${port}/`, {}, { allow: "localhost" })).reason).toBe("blocked");
  expect(requests).toBe(0);
  expect((await run(`http://localhost:${port}/`, {}, { allow: "localhost", resolve: toLoopback })).outcome).toBe("ok");
});

it("verifies the certificate for the host of the URL, also with a pinned address", async () => {
  const url = `https://api.example.invalid:${securePort}/`;
  asked.length = 0;
  const text = { expectedText: `host api.example.invalid:${securePort}` };
  expect(await run(url, text, { ca: good.cert })).toMatchObject({ outcome: "ok", status: 200 });
  expect(asked).toEqual(["api.example.invalid"]);
  expect(await run(url)).toMatchObject({ outcome: "failed", reason: "tls", status: null });
  expect((await run(`https://other.example.invalid:${securePort}/`, {}, { ca: good.cert })).reason).toBe("tls");
  expect((await run(`https://127.0.0.1:${securePort}/`, {}, { ca: good.cert })).outcome).toBe("ok");
  // Something that does not speak TLS, and nothing at all.
  const plain = await serve((socket) => socket.end("nonsense\r\n\r\n"));
  expect((await run(`https://api.example.invalid:${plain}/`, {}, { ca: good.cert })).reason).toBe("tls");
  const silent = await serve(() => {});
  expect((await run(`https://api.example.invalid:${silent}/`, { timeoutMs: 100 }, { ca: good.cert })).reason).toBe("timeout");
});

it("keeps verifying when the process turned verification off", async () => {
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    expect((await run(`https://api.example.invalid:${securePort}/`)).reason).toBe("tls");
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
  }
});

it("limits hostile answers, and closes every connection", async () => {
  const cases: [name: string, Behavior, Partial<CheckTarget>, object][] = [
    [
      "huge headers",
      (s) => s.end(`HTTP/1.1 200 OK\r\n${`x: ${"a".repeat(1_000)}\r\n`.repeat(100)}\r\n`),
      {},
      { reason: "bad_response" },
    ],
    [
      "endless headers",
      (s) => {
        s.write("HTTP/1.1 200 OK\r\n");
        void pour(s, "x: y\r\n", 5);
      },
      { timeoutMs: 150 },
      { reason: "timeout" },
    ],
    ["no answer", () => {}, { timeoutMs: 100 }, { reason: "timeout" }],
    ["not HTTP", (s) => s.end("SSH-2.0-OpenSSH\r\n\r\n"), {}, { reason: "bad_response" }],
    ["hangs up", (s) => s.destroy(), {}, { reason: "connection" }],
    [
      "endless body that nobody reads",
      (s) => {
        s.write("HTTP/1.1 200 OK\r\n\r\n");
        void pour(s, Buffer.alloc(65_536), 1);
      },
      {},
      { outcome: "ok" },
    ],
    [
      "endless body",
      (s) => {
        s.write("HTTP/1.1 200 OK\r\n\r\n");
        void pour(s, Buffer.alloc(65_536, "a"), 1);
      },
      { expectedText: "b" },
      { reason: "text" },
    ],
    [
      "slow body",
      (s) => {
        s.write("HTTP/1.1 200 OK\r\n\r\n");
        void pour(s, "a", 5);
      },
      { expectedText: "b", timeoutMs: 150 },
      { reason: "timeout" },
    ],
    [
      "cut body",
      (s) => s.end("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nshort"),
      { expectedText: "short" },
      { reason: "connection" },
    ],
    ["text after the limit", (s) => s.end(reply(`${"a".repeat(70_000)}needle`)), { expectedText: "needle" }, { reason: "text" }],
    [
      "compressed bomb",
      (s) => {
        const bomb = gzipSync(Buffer.alloc(20_000_000));
        s.write(`HTTP/1.1 200 OK\r\ncontent-encoding: gzip\r\ncontent-length: ${bomb.length}\r\n\r\n`);
        s.end(bomb);
      },
      { expectedText: "a" },
      { reason: "bad_response" },
    ],
    [
      "early hints",
      (s) => s.end(`HTTP/1.1 103 Early Hints\r\nlink: </a>\r\n\r\n${reply("ok")}`),
      { expectedText: "ok" },
      { outcome: "ok" },
    ],
    ["HEAD", (s) => s.end("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n"), { method: "HEAD" }, { outcome: "ok" }],
  ];
  const results = await Promise.all(
    cases.map(async ([name, behavior, target, expected]) => {
      const port = await serve(behavior);
      const startedAt = nowMillis();
      return { name, expected, result: await run(`http://api.example.invalid:${port}/`, target), took: nowMillis() - startedAt };
    }),
  );
  for (const { name, expected, result, took } of results) {
    expect({ name, ...result }).toMatchObject({ name, ...expected });
    expect(took).toBeLessThan(1_500);
  }
  expect(await closed()).toBe(0);
});

it("follows a real redirect to a place that is allowed, and not to another", async () => {
  let reached = 0;
  const target = await serve((socket) => {
    reached++;
    socket.end(reply("moved here"));
  });
  const port = await serve((socket, request) => {
    const to = request.startsWith("GET /good") ? target : target + 1;
    socket.end(reply("", `location: http://127.0.0.1:${to}/x\r\nset-cookie: a=b\r\n`, "302 Found"));
  });
  const options = { allow: `api.example.invalid, 127.0.0.1:${target}` };
  const follow = { maxRedirects: 1, expectedText: "moved here" };
  expect((await run(`http://api.example.invalid:${port}/good`, follow, options)).outcome).toBe("ok");
  expect((await run(`http://api.example.invalid:${port}/bad`, follow, options)).reason).toBe("blocked");
  expect(reached).toBe(1);
});

it("closes the connection when the check is interrupted", async () => {
  const port = await serve(() => {});
  const controller = new AbortController();
  const running = Effect.runPromise(
    check(
      {
        url: `http://api.example.invalid:${port}/`,
        method: "GET",
        timeoutMs: 30_000,
        expectedStatus: ["200"],
        expectedText: null,
        maxRedirects: 0,
      },
      {
        destinations: createDestinations("127.0.0.1"),
        resolve: toLoopback,
        transport: createTransport(),
        hasNetwork: () => true,
        now: nowMillis,
        onRequest: () => {},
      },
    ),
    { signal: controller.signal },
  ).catch(() => "interrupted" as const);
  for (let i = 0; i < 100 && sockets.size === 0; i++) await Bun.sleep(10);
  expect(sockets.size).toBe(1);
  controller.abort();
  expect(await running).toBe("interrupted");
  expect(await closed()).toBe(0);
});
