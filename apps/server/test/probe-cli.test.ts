// `pulso probe` against local servers and real files, without waiting: the clock is given, and one round runs at a time.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the state of the probe is a real file.
import * as fs from "node:fs";
import tls from "node:tls";
import type net from "node:net";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { PROBE_REASONS, probeReportSchema } from "../src/probe-schemas.ts";
import { DAY, nowMillis } from "../src/util.ts";
import { tempDir } from "./helpers/native.ts";
import { check, CLI, config, down, message, ok, runs, states, tr } from "./helpers/probe-cli.ts";

const TOKEN = `prb_${"t".repeat(43)}`;
const HOOK_SECRET = "whsec_0123456789abcdef";
const stops: (() => unknown)[] = [];
afterAll(() => Promise.all(stops.map((stop) => stop())));

const serve = (answer: (request: Request) => Response | Promise<Response>) => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: answer });
  stops.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
};
/** Nothing listens there any more. */
const closed = async () => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  await server.stop(true);
  return `http://127.0.0.1:${server.port}`;
};
const control = serve(() => new Response("hello", { status: 404 }));

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await tempDir("probe");
  path = join(dir, "state.json");
});

describe("one look", () => {
  const look = async (endpoint: string, controls = [control], timeoutMs = 1_000) => check.look({ endpoint, controls, timeoutMs });
  const answering = (body: string, init: ResponseInit = {}) => serve(() => new Response(body, init));

  it("has the same reasons as the server", () => {
    expect(check.REASONS).toEqual([...PROBE_REASONS]);
    for (const reason of PROBE_REASONS)
      for (const locale of ["en", "es"]) expect(message.REASON_TEXT[locale][reason]).toBeString();
  });

  it("knows Pulso, also an older one that says nothing about its background", async () => {
    expect(await look(answering('{"ok":true,"background":"ok"}'))).toEqual(ok);
    expect(await look(answering('{"ok":true}'))).toEqual(ok);
    expect(await look(answering('{"ok":true,"background":"stalled"}'))).toMatchObject({ type: "stalled", reason: "background" });
    expect(await look(answering('{"ok":false}', { status: 503 }))).toMatchObject({ type: "down", reason: "database" });
  });

  it("tells what answers in its place", async () => {
    const cases: [string, ResponseInit, string][] = [
      ["<h1>Back soon</h1>", {}, "not_pulso"],
      ['{"ok":"true"}', {}, "not_pulso"],
      ["null", {}, "not_pulso"],
      ['{"ok":true}', { status: 201 }, "not_pulso"],
      ["Bad gateway", { status: 502 }, "http_error"],
      ["", { status: 302, headers: { location: "https://example.invalid/login" } }, "redirect"],
      [`{"ok":true,"x":"${"y".repeat(100_000)}"}`, {}, "not_pulso"],
    ];
    for (const [body, init, reason] of cases)
      expect(await look(answering(body, init))).toEqual({ type: "down", reason, status: init.status ?? 200 });
  });

  it("does not wait for a server that is frozen, or that never finishes", async () => {
    const frozen = serve(() => new Promise<Response>(() => {}));
    const slow = serve(
      () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode('{"ok"')) })),
    );
    for (const url of [frozen, slow])
      expect(await look(url, [control], 200)).toEqual({ type: "down", reason: "timeout", status: null });
  });

  it("says nothing about Pulso when no control answers", async () => {
    const [pulso, other] = [await closed(), await closed()];
    expect(await look(pulso)).toMatchObject({ type: "down", reason: "connection" });
    expect(await look(pulso, [other, control])).toMatchObject({ type: "down" });
    expect(await look(pulso, [other])).toMatchObject({ type: "unknown" });
    // The page of a network that asks to sign in, for Pulso and for the control.
    expect(await look(answering("Sign in to the Wi-Fi"), [other])).toMatchObject({ type: "unknown" });
  });

  it("does not accept a certificate that nobody signed", async () => {
    const file = (name: string) => join(dir, name);
    await Bun.$`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=localhost -keyout ${file("key")} -out ${file("pem")}`.quiet();
    const server = tls.createServer({ key: fs.readFileSync(file("key")), cert: fs.readFileSync(file("pem")) });
    server.on("tlsClientError", () => {});
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    stops.push(() => server.close());
    const url = `https://localhost:${(server.address() as net.AddressInfo).port}`;
    expect(await look(url)).toEqual({ type: "down", reason: "tls", status: null });
  });
});

describe("a round", () => {
  /** A probe with a receiver of messages, a server that takes reports and looks that the test decides. */
  const world = () => {
    const got: any[] = [];
    const reported: any[] = [];
    const w = { now: 1_700_000_000_000, check: ok as unknown, receiver: 200, server: 200, got, reported, lines: [] as string[] };
    const url = serve(async (request) => {
      if (new URL(request.url).pathname === "/v1/probe/report") {
        expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
        const body = (await request.json()) as { outages: { id: string }[] };
        reported.push(body);
        return Response.json({ accepted: body.outages.map((o) => o.id) }, { status: w.server });
      }
      const body = await request.text();
      got.push({ ...JSON.parse(body), headers: request.headers, raw: body });
      return new Response(`echo ${HOOK_SECRET}`, { status: w.receiver });
    });
    const settings = {
      endpoint: url,
      controls: [control],
      destinations: [
        { id: "hook", name: "Hook", type: "webhook", url: `${url}/private-path`, secret: HOOK_SECRET, locale: "en" },
      ],
      token: TOKEN,
      name: "Office",
      failures: 2,
      recoveries: 2,
      intervalMs: 60_000,
      everyMs: 300_000,
      timeoutMs: 1_000,
    };
    const start = () => {
      const state = states.loadState(path, url, { now: w.now, tr, warn: () => {} });
      const print = (line: string) => w.lines.push(line);
      const rounds = runs.createRounds({
        config: settings,
        path,
        state,
        tr,
        print,
        warn: print,
        now: () => w.now,
        looks: async () => w.check,
      });
      return { state, rounds };
    };
    let current = start();
    const see = async (...checks: unknown[]) => {
      for (const next of checks) {
        w.now += 60_000;
        w.check = next;
        const result = await current.rounds.round();
        await current.rounds.inform(result.check);
      }
      return got.map((m) => m.kind);
    };
    const once = () =>
      runs.once(current.rounds, { config: settings, state: current.state, sleep: async () => (w.now += 20_000) });
    return Object.assign(w, { see, once, settings, restart: () => (current = start()), state: () => current.state });
  };

  it("signs its messages as Pulso does, and says that they are not about an app", async () => {
    const w = world();
    await w.see(down, down);
    const [first] = w.got;
    expect(first).toMatchObject({ type: "pulso.alert", version: 1, kind: "pulso_down", app: { id: "pulso", name: "Pulso" } });
    expect(first.text).toContain("Seen from: Office");
    const at = first.headers.get("x-pulso-timestamp");
    const expected = new Bun.CryptoHasher("sha256", HOOK_SECRET).update(`${at}.${first.raw}`).digest("hex");
    expect(first.headers.get("x-pulso-signature")).toBe(`sha256=${expected}`);
  });

  it("tells an outage once, also after a restart, and then tells Pulso", async () => {
    const w = world();
    await w.see(down, down, down);
    w.restart();
    expect(await w.see(down, down)).toEqual(["pulso_down"]);
    expect(await w.see(ok, ok)).toEqual(["pulso_down", "pulso_recovered"]);
    const sent = w.reported.at(-1);
    expect(probeReportSchema.parse(sent)).toEqual(sent);
    expect(sent.outages).toMatchObject([
      { kind: "down", startedAgoMs: 6 * 60_000, lastFailureAgoMs: 2 * 60_000, endedAgoMs: 60_000 },
    ]);
    expect(w.state().reports).toEqual([]);
  });

  it("sends an outage again until Pulso takes it", async () => {
    const w = world();
    w.server = 500;
    await w.see(ok, down, down, ok, ok, ok);
    expect(w.state().reports).toHaveLength(1);
    w.restart();
    w.server = 200;
    await w.see(ok);
    expect(w.state().reports).toEqual([]);
    const ids = new Set(w.reported.flatMap((r) => r.outages.map((o: { id: string }) => o.id)));
    expect(ids.size).toBe(1);
  });

  it("holds the messages of a pause, and tells afterwards only what still goes on", async () => {
    const w = world();
    states.setPause(path, w.now + 10 * 60_000);
    expect(await w.see(down, down, down, ok, ok)).toEqual([]);
    expect(w.reported.at(-1).pausedForSeconds).toBe(300);
    w.now += 40 * 60_000;
    states.setPause(path, w.now + 3 * 60_000);
    expect(await w.see(down, down)).toEqual([]);
    expect(await w.see(down)).toEqual(["pulso_down"]);
  });

  it("never prints or keeps a secret, whatever fails", async () => {
    const w = world();
    w.receiver = 500;
    w.server = 401;
    await w.see(ok, down, down, down, ok, ok, ok);
    const text = [...w.lines, fs.readFileSync(path, "utf8")].join("\n");
    expect(text).toContain("hook did not take the message: HTTP 500");
    expect(text).toContain("does not know the credential");
    for (const secret of [TOKEN, HOOK_SECRET, "private-path"]) expect(text).not.toContain(secret);
    const censor = config.createCensor(w.settings);
    expect(censor(`failed ${w.settings.destinations[0]!.url} ${TOKEN}`)).toBe("failed *** ***");
  });

  it("goes on telling when the state cannot be written", async () => {
    const w = world();
    fs.rmSync(dir, { recursive: true });
    expect(await w.see(down, down, down)).toEqual(["pulso_down"]);
    expect(w.lines.join()).toContain("could not be saved: ENOENT");
  });

  it("answers with an exit code when it runs once, and remembers between runs", async () => {
    const w = world();
    expect(await w.once()).toBe(0);
    w.check = down;
    expect(await w.once()).toBe(2);
    w.restart();
    expect(await w.once()).toBe(2);
    expect(w.got).toHaveLength(1);
    w.check = { type: "unknown", reason: "dns", status: null };
    expect(await w.once()).toBe(3);
    w.restart();
    w.check = ok;
    expect(await w.once()).toBe(0);
    expect(w.got.map((m) => m.kind)).toEqual(["pulso_down", "pulso_recovered"]);
    // Each run tells Pulso that it ran.
    expect(w.reported.length).toBeGreaterThanOrEqual(2);
    w.now += DAY;
    w.receiver = 500;
    w.check = down;
    expect(await w.once()).toBe(1);
  });
});

describe("the command", () => {
  const cli = (args: string[], env: Record<string, string> = {}) => {
    const { PATH = "", HOME = "" } = process.env;
    const run = Bun.spawnSync(["bun", CLI, "probe", ...args], { env: { PATH, HOME, ...env }, stdin: "ignore" });
    return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
  };
  it("refuses wrong flags before it does anything", () => {
    const endpoint = ["--endpoint", "https://example.invalid"];
    for (const [args, text] of [
      [[], "pulso probe --endpoint URL"],
      [["watch", ...endpoint], "pulso probe --endpoint URL"],
      [["--endpoint", "http://example.invalid"], "Use HTTPS"],
      [[...endpoint, "--failures", "1"], "--failures from 2 to 10"],
      [[...endpoint, "--every", "1h"], "--every goes with --once"],
      [["pause", ...endpoint], "--for such as 30m"],
      [["pause", ...endpoint, "--for", "15d"], "--for such as 30m"],
      [["resume", ...endpoint, "--app", "x"], "does not take --app"],
      [[...endpoint, "--token", TOKEN], "Unknown flag: --token"],
    ] as [string[], string][]) {
      const { code, err } = cli(args);
      expect(code).toBe(1);
      expect(err).toContain(text);
    }
  });

  it("pauses and resumes from another process", () => {
    const args = ["--endpoint", "https://example.invalid", "--state", path];
    expect(cli(["pause", ...args, "--for", "2h"]).code).toBe(0);
    expect(states.pausedUntil(path, nowMillis())).toBeGreaterThan(nowMillis() + 7_000_000);
    expect(cli(["status", ...args]).out).toContain("Messages are held until");
    expect(cli(["resume", ...args]).code).toBe(0);
    expect(states.pausedUntil(path, nowMillis())).toBeNull();
  });
});
