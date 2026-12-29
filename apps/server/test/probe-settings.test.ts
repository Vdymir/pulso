// The settings, the state file, the reports and the messages of `pulso probe`, without any server.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- IDs like the ones that the probe makes.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the state of the probe is a real file.
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- plain path helper.
import { join } from "node:path";
import { DAY, nowMillis } from "../src/util.ts";
import { tempDir } from "./helpers/native.ts";
import { config, down, message, ok, reports, states, tr, tracker } from "./helpers/probe-cli.ts";

const TOKEN = `prb_${"t".repeat(43)}`;

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await tempDir("probe");
  path = join(dir, "state.json");
});

describe("the settings", () => {
  const hook = { id: "hook", name: "Hook", type: "webhook", url: "https://hooks.example.invalid/pulso" };
  const env = { ...process.env };
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith("PULSO_PROBE_")) delete process.env[key];
    Object.assign(process.env, env);
  });
  const read = (
    { list = [hook] as unknown[], token, ...values }: Record<string, any> = {},
    endpoint = "https://pulso.example.invalid",
  ) => {
    process.env.PULSO_PROBE_DESTINATIONS = JSON.stringify(list);
    if (token) process.env.PULSO_PROBE_TOKEN = token;
    return config.readConfig({ values, endpoint, numbers: {}, tr, warn: () => {} });
  };

  it("uses the servers of the messages as controls, never the one of Pulso", () => {
    const slack = { id: "s", name: "S", type: "slack", url: "https://hooks.slack.com/services/a/b" };
    expect(read({ list: [hook, slack] }).controls).toEqual(["https://hooks.example.invalid", "https://hooks.slack.com"]);
    expect(() => read({}, "https://hooks.example.invalid")).toThrow("--control");
    expect(read({ control: "https://a.example.invalid/x, https://b.example.invalid" }).controls).toHaveLength(2);
    for (const wrong of [
      "http://a.example.invalid",
      "https://pulso.example.invalid/other",
      "http://127.0.0.1:1",
      "https://u:p@a.example.invalid",
      "nothing",
      "",
    ])
      expect(() => read({ control: wrong })).toThrow("--control");
  });

  it("needs somebody to tell, except to run once", () => {
    expect(() => read({ list: [] })).toThrow("PULSO_PROBE_DESTINATIONS");
    expect(read({ list: [], once: true, control: "https://a.example.invalid" }).destinations).toEqual([]);
  });

  it("names the field that is wrong and never its value", () => {
    const secret = "very-secret-value";
    const wrong = [
      { ...hook, url: `http://example.invalid/${secret}` },
      { ...hook, secret: "short" },
      { ...hook, type: "teams", url: `https://example.invalid/${secret}` },
      { ...hook, type: "telegram", botToken: secret, chatId: 1 },
      { ...hook, type: "slack", url: `https://example.invalid/${secret}` },
      { ...hook, id: "Not valid" },
      null,
    ];
    for (const entry of wrong) {
      let said = "";
      try {
        read({ list: [entry] });
      } catch (error) {
        said = String(error);
      }
      expect(said).toContain("PULSO_PROBE_DESTINATIONS: 0.");
      expect(said).not.toContain(secret);
      expect(said).not.toContain("short");
    }
    expect(() => read({ list: [hook, hook] })).toThrow("0.id is repeated".replace("0", "1"));
  });

  it("refuses a token that is not of a probe", () => {
    for (const token of ["pat_0123456789012345678901234", "adm_secret-admin-token-000000"])
      expect(() => read({ token })).toThrow("prb_");
    expect(read({ token: TOKEN }).token).toBe(TOKEN);
  });
});

describe("the state file", () => {
  const load = (warn: (text: string) => void = () => {}, now = nowMillis(), endpoint = "https://example.invalid") =>
    states.loadState(path, endpoint, { now, tr, warn });
  /** A state with an outage that began at `at`. */
  const withOutage = (at: number) => {
    const state = tracker.emptyState("https://example.invalid");
    const t = tracker.createTracker(state, { failures: 2, recoveries: 2, maxGapMs: DAY });
    t.observe(down, at);
    t.observe(down, at + 1);
    return state;
  };

  it("is only for its user, and comes back the same", () => {
    const state = withOutage(1_000);
    states.saveState(path, state);
    expect(fs.statSync(path).mode & 0o777).toBe(0o600);
    expect(load()).toEqual(state);
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });

  it("starts over without a file, and puts a damaged one aside", () => {
    expect(load().outage).toBeNull();
    const good = JSON.stringify(withOutage(1_000));
    for (const text of ["", "{", "[]", good.slice(0, -5), good.replace('"down"', '"up"'), good.replace("1000", '"x"')]) {
      fs.writeFileSync(path, text);
      const said: string[] = [];
      expect(load((line) => said.push(line)).outage).toBeNull();
      expect(said.join()).toContain("damaged");
      expect(fs.readFileSync(`${path}.corrupt`, "utf8")).toBe(text);
    }
  });

  it("is not shared by the probes of two servers", () => {
    states.saveState(path, withOutage(1_000));
    expect(() => load(undefined, undefined, "https://other.example.invalid")).toThrow("another server");
  });

  it("does not believe times that are ahead", () => {
    const state = withOutage(10 * DAY);
    states.saveState(path, state);
    expect(load(undefined, DAY).outage).toMatchObject({ startedAt: DAY, lastFailureAt: DAY });
  });

  it("belongs to one probe at a time, until that one ends or dies", async () => {
    const first = await states.lockState(path, 0);
    expect(await states.lockState(path, 0)).toBeNull();
    first.release();
    const second = await states.lockState(path, 0);
    expect(second.isMine()).toBe(true);
    // Killed: nobody renews the lock.
    fs.utimesSync(`${path}.lock`, 1, 1);
    const third = await states.lockState(path, 0);
    expect([second.isMine(), third.isMine()]).toEqual([false, true]);
    second.release();
    expect(third.isMine()).toBe(true);
    third.release();
    expect(fs.existsSync(`${path}.lock`)).toBe(false);
  });

  it("holds messages only for a pause that makes sense", () => {
    states.setPause(path, 5_000);
    expect(states.pausedUntil(path, 4_999)).toBe(5_000);
    expect(states.pausedUntil(path, 5_000)).toBeNull();
    states.setPause(path, 30 * DAY);
    expect(states.pausedUntil(path, 0)).toBeNull();
    fs.writeFileSync(`${path}.pause`, "{");
    expect(states.pausedUntil(path, 0)).toBeNull();
    states.clearPause(path);
    expect(states.pausedUntil(path, 0)).toBeNull();
  });
});

it("reports times as so long ago, never ahead of the clock", () => {
  const state = tracker.emptyState("https://example.invalid");
  state.reports = [{ id: randomUUID(), kind: "down", reason: "dns", startedAt: 0, lastFailureAt: 500, endedAt: 9_999, upMs: 0 }];
  const report = reports.reportOf(state, { check: ok, everyMs: 60_000, pausedUntil: null }, 1_000);
  expect(report.outages[0]).toMatchObject({ startedAgoMs: 1_000, lastFailureAgoMs: 500, endedAgoMs: 0 });
});

describe("messages", () => {
  const facts = { outageKind: "down", reason: "http_error", status: 502, startedAt: 0, endedAt: null, again: false };
  const context = { endpoint: "https://pulso.example.invalid", name: "<!channel> *x*", now: 0 };
  const of = (d: object) => message.render({ id: "d", locale: "es", ...d }, { id: "m", kind: "pulso_down", facts }, context);

  it("take the format of each destination, and ping nobody", () => {
    const slack = of({ type: "slack", url: "https://hooks.slack.com/x" }).body;
    expect(slack).toContain("Pulso está caído");
    expect(slack).not.toContain("<!channel>");
    const discord = of({ type: "discord", url: "https://discord.com/api/webhooks/1/x" });
    expect(discord.url).toEndWith("?wait=true");
    expect(JSON.parse(discord.body).allowed_mentions).toEqual({ parse: [] });
    const telegram = of({ type: "telegram", botToken: "1:x", chatId: 5 });
    expect(telegram.url).toBe("https://api.telegram.org/bot1:x/sendMessage");
    expect(JSON.parse(telegram.body).chat_id).toBe(5);
    const email = of({ type: "email", endpoint: "https://mail.example.invalid", apiKey: "k", from: "a@b.c", to: ["d@e.f"] });
    expect(email.headers).toMatchObject({ authorization: "Bearer k", "idempotency-key": "m-d" });
    expect(JSON.parse(email.body).text).toContain("(HTTP 502)");
  });
});
