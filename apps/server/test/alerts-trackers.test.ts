// GitHub Issues and Jira as alert destinations.

import { beforeEach, describe, expect, it } from "bun:test";
import { type Destination, type Notification, parseDestinations, render } from "../src/alerts.ts";
import { api, created, db, deliveries, dispatch, error, fake, ingest, reset, rule, type Sent, sent } from "./helpers/alerts.ts";

const GITHUB = { id: "github", name: "GitHub", type: "github", repo: "acme/shop", token: "github_pat_secret", labels: ["crash"] };
const JIRA = {
  id: "jira",
  name: "Jira",
  type: "jira",
  url: "https://acme.atlassian.net/",
  email: "bot@example.invalid",
  apiToken: "jira-secret-token",
  project: "SHOP",
  locale: "es",
};
const SLACK = { id: "slack", name: "Slack", type: "slack", url: "https://hooks.slack.com/services/T/B/x" };
const parseOne = (d: Record<string, unknown>) => parseDestinations(JSON.stringify([d]))[0] as Destination;
const all = [GITHUB, JIRA, SLACK].map(parseOne);
const ISSUES = "https://api.github.com/repos/acme/shop/issues";

beforeEach(() => reset(all));

const calls = () => sent.map((s) => `${s.method} ${s.url}`);
const bodyOf = (s: Sent | undefined) => JSON.parse((s as Sent).body);
const tickets = () => db.prepare("SELECT place, ticket FROM issue_tickets").all();
const send = async (json: unknown, status = 201) => {
  fake.reply = status;
  fake.json = json;
  return dispatch();
};
/** Marks the only issue as resolved and makes it happen again. */
const regress = async () => {
  db.prepare("UPDATE issues SET status = 'resolved'").run();
  await ingest([error()]);
};
const rules = async (destination: string) => {
  await rule({ name: "New", kind: "new_issue", destinations: [destination] });
  await rule({ name: "Back", kind: "regression", destinations: [destination] });
};

describe("configuration", () => {
  it("takes only a repository, a site and a project that cannot change the request's URL", () => {
    for (const repo of ["acme", "acme/shop/issues", "acme/..", "../shop", "acme/shop?x", "https://github.com/acme/shop"])
      expect(() => parseOne({ ...GITHUB, repo })).toThrow("0.repo must be owner/name");
    for (const url of [
      "https://acme.atlassian.net.evil.example.invalid",
      "https://jira.example.invalid",
      "http://acme.atlassian.net",
      "https://acme.atlassian.net/browse/SHOP-1",
    ])
      expect(() => parseOne({ ...JIRA, url })).toThrow("0.url must be");
    expect(() => parseOne({ ...JIRA, project: "shop" })).toThrow("0.project must be");
    const gateway = "https://api.atlassian.com/ex/jira/01234567-89ab-cdef-0123-456789abcdef";
    expect(parseOne({ ...JIRA, url: gateway })).toMatchObject({ url: gateway, issueType: "Bug", labels: [] });
  });

  it("refuses rules and digests that are not about issues", async () => {
    const message = "GitHub Issues and Jira only take new issues and regressions";
    for (const destinations of [["github"], ["slack", "jira"]]) {
      expect(await rule({ name: "R", kind: "crash_free", destinations, threshold: 99 })).toMatchObject({
        status: 400,
        body: { error: message },
      });
      expect(
        await rule({ name: "R", kind: "metric", destinations, metric: "errors", condition: "above", threshold: 5 }),
      ).toMatchObject({ status: 400 });
      const digest = { name: "D", destinations, frequency: "daily", hour: 9, timeZone: "UTC" };
      expect(await api(`/api/apps/${created.id}/digests`, { method: "POST", body: digest })).toMatchObject({
        status: 400,
        body: { error: message },
      });
    }
    expect((await rule({ name: "R", kind: "new_issue", destinations: ["github", "slack"] })).status).toBe(201);
  });

  it("fails a notification that a tracker does not take, when a destination changes its type", async () => {
    await rule({ name: "R", kind: "new_issue", destinations: ["github"] });
    await ingest([error()]);
    db.prepare("UPDATE alert_deliveries SET kind = 'metric', payload = json_set(payload, '$.kind', 'metric')").run();
    expect(await dispatch()).toEqual({ sent: 0, retry: 0, failed: 1 });
    expect(deliveries()[0]?.last_error).toBe("only takes issues");
    expect(sent).toHaveLength(0);
  });
});

describe("GitHub Issues", () => {
  it("opens an issue that says what failed", async () => {
    await rules("github");
    await ingest([error()]);
    expect(await send({ number: 12 })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(calls()).toEqual([`POST ${ISSUES}`]);
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer github_pat_secret");
    const body = bodyOf(sent[0]);
    expect(body.title).toStartWith("[Shop] TypeError: Cannot read properties of undefined");
    expect(body.labels).toEqual(["crash"]);
    expect(body.body).toContain("Release: 2.3.0\n```\n\n[Open in Pulso](https://pulso.example.invalid/#/apps/");
    expect(sent[0]?.body).not.toContain("ana@example.com");
    expect(tickets()).toEqual([{ place: "github:acme/shop", ticket: "12" }]);
  });

  it("reopens the same issue and comments on it when the error comes back", async () => {
    await rules("github");
    await ingest([error()]);
    await send({ number: 12 });
    await regress();
    sent.length = 0;
    expect(await send({ id: 1 })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(calls()).toEqual([`PATCH ${ISSUES}/12`, `POST ${ISSUES}/12/comments`]);
    expect(bodyOf(sent[0])).toEqual({ state: "open" });
    expect(bodyOf(sent[1]).body).toContain("[Shop] Regression\nTypeError: ");
  });

  it("opens one issue when two rules see the same error", async () => {
    await rule({ name: "All", kind: "new_issue", destinations: ["github"] });
    await rule({ name: "Crashes", kind: "new_issue", destinations: ["github"], fatalOnly: true });
    await ingest([error()]);
    expect(await send({ number: 12 })).toEqual({ sent: 2, retry: 0, failed: 0 });
    expect(sent).toHaveLength(1);
  });

  it("opens an issue for a regression whose ticket it does not know, or that somebody deleted", async () => {
    await rule({ name: "Back", kind: "regression", destinations: ["github"] });
    await ingest([error()]);
    await regress();
    await send({ number: 3 });
    expect(calls()).toEqual([`POST ${ISSUES}`]);

    await regress();
    sent.length = 0;
    fake.first = [410];
    expect(await send({ number: 4 })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(calls()).toEqual([`PATCH ${ISSUES}/3`, `POST ${ISSUES}`]);
    expect(tickets()).toEqual([{ place: "github:acme/shop", ticket: "4" }]);
  });

  it("starts over when the destination points to another repository", async () => {
    await rules("github");
    await ingest([error()]);
    await send({ number: 12 });
    db.prepare("UPDATE issue_tickets SET place = 'github:acme/old'").run();
    await regress();
    sent.length = 0;
    await send({ number: 1 });
    expect(calls()).toEqual([`POST ${ISSUES}`]);
  });

  it("forgets the ticket with its issue, and never remembers one for an issue that is gone", async () => {
    await rules("github");
    await ingest([error()]);
    await send({ number: 12 });
    db.prepare("DELETE FROM issues").run();
    expect(tickets()).toEqual([]);

    await ingest([error({ fingerprint: "other" })]);
    db.prepare("DELETE FROM issues").run();
    expect(await send({ number: 13 })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(tickets()).toEqual([]);
  });

  it("waits when GitHub's limit comes as a 403, and gives up when it is about permissions", async () => {
    await rule({ name: "New", kind: "new_issue", destinations: ["github"] });
    await ingest([error()]);
    fake.retryAfter = "600";
    expect(await send(null, 403)).toEqual({ sent: 0, retry: 1, failed: 0 });
    expect(deliveries()[0]).toMatchObject({ last_error: "HTTP 403", next_attempt_at: fake.clock + 600_000 });

    fake.clock += 600_000;
    fake.retryAfter = null;
    expect(await send(null, 403)).toEqual({ sent: 0, retry: 0, failed: 1 });
  });

  it("keeps text from an app inside its block of code", () => {
    const n: Notification = {
      kind: "new_issue",
      app: { id: "a1", name: "Shop" },
      facts: { type: "Error", message: "x\n````\n@acme/team #1", culprit: null, release: null },
      url: "https://pulso.example.invalid/#/apps/a1/errors/i1",
      at: 0,
    };
    const { title, body } = JSON.parse(render(parseOne(GITHUB), n, "d1", 0).body);
    expect(title).toBe("[Shop] Error: x ```` @acme/team #1");
    expect(body).toStartWith("`````text\nError: x\n````\n@acme/team #1\n`````\n\n[Open in Pulso](");
  });
});

describe("Jira", () => {
  it("creates an issue of the project, in the language of the destination", async () => {
    await rules("jira");
    await ingest([error()]);
    expect(await send({ id: "10", key: "SHOP-7" })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(calls()).toEqual(["POST https://acme.atlassian.net/rest/api/3/issue"]);
    expect(sent[0]?.headers.get("authorization")).toBe(`Basic ${btoa("bot@example.invalid:jira-secret-token")}`);
    const { fields } = bodyOf(sent[0]);
    expect(fields).toMatchObject({ project: { key: "SHOP" }, issuetype: { name: "Bug" } });
    expect(fields.labels).toBeUndefined();
    expect(fields.summary).toStartWith("[Shop] TypeError: ");
    const [code, link] = fields.description.content;
    expect(code).toMatchObject({ type: "codeBlock" });
    expect(code.content[0].text).toEndWith("Versión: 2.3.0");
    expect(link.content[0]).toMatchObject({ text: "Abrir en Pulso", marks: [{ type: "link" }] });
    expect(tickets()).toEqual([{ place: "jira:https://acme.atlassian.net:SHOP", ticket: "SHOP-7" }]);
  });

  it("comments on the same issue when the error comes back", async () => {
    await rules("jira");
    await ingest([error()]);
    await send({ key: "SHOP-7" });
    await regress();
    sent.length = 0;
    expect(await send({ id: "1" })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(calls()).toEqual(["POST https://acme.atlassian.net/rest/api/3/issue/SHOP-7/comment"]);
    expect(bodyOf(sent[0]).body.content[0].content[0].text).toStartWith("[Shop] Regresión\nTypeError: ");
  });

  it("opens a test ticket and does not tie it to any issue", async () => {
    await api(`/api/apps/${created.id}/alerts/test`, { method: "POST", body: { destination: "jira" } });
    expect(await send({ key: "SHOP-1" })).toEqual({ sent: 1, retry: 0, failed: 0 });
    expect(bodyOf(sent[0]).fields.summary).toBe("[Shop] Notificación de prueba");
    expect(tickets()).toEqual([]);
  });
});
