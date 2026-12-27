// Issue trackers as alert destinations. A new issue opens a ticket, and a regression comments on that same ticket
// instead of opening another one, so Pulso remembers which ticket belongs to each issue.

import { Effect } from "effect";
import { z } from "zod";
import type { DB } from "./db.ts";
import { cut, describe, type Notification } from "./alert-text.ts";
import type { Destination } from "./alert-destinations.ts";
import { jsonBody, type OutboundRequest } from "./alert-request.ts";

export type Tracker = Extract<Destination, { type: "github" | "jira" }>;
export const isTracker = (d: Destination): d is Tracker => d.type === "github" || d.type === "jira";

/** What became of a request: accepted, with its JSON, or refused, with whether and when to try again. */
export type SendResult =
  { ok: true; answer: unknown } | { ok: false; error: string; status?: number; retry: boolean; wait: number; pause: boolean };

/** Where the tickets of a destination live. Pointing the destination somewhere else starts over. */
const placeOf = (d: Tracker) => (d.type === "github" ? `github:${d.repo.toLowerCase()}` : `jira:${d.url}:${d.project}`);

/** A block of code of GitHub, longer than any run of backticks inside, so text from an app cannot leave it. */
const fence = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}text\n${text}\n${ticks}`;
};

/**
 * The text of a ticket or comment, as each tracker writes it: what happened as a block of code, where an app's
 * text can neither mention anyone nor turn into links, and a link to the issue in Pulso.
 */
const github = (lines: readonly string[], open: string, url: string) => `${fence(lines.join("\n"))}\n\n[${open}](${url})`;
const jira = (lines: readonly string[], open: string, url: string) => ({
  type: "doc",
  version: 1,
  content: [
    { type: "codeBlock", content: [{ type: "text", text: lines.join("\n") }] },
    { type: "paragraph", content: [{ type: "text", text: open, marks: [{ type: "link", attrs: { href: url } }] }] },
  ],
});

const requestTo = (d: Tracker, method: "POST" | "PATCH", path: string, body: unknown): OutboundRequest => {
  const headers = { "content-type": "application/json", "user-agent": "Pulso-Alerts/1" };
  return d.type === "github"
    ? {
        method,
        url: `https://api.github.com/repos/${d.repo}/issues${path}`,
        headers: {
          ...headers,
          accept: "application/vnd.github+json",
          authorization: `Bearer ${d.token}`,
          "x-github-api-version": "2026-03-10",
        },
        body: jsonBody(body),
      }
    : {
        method,
        url: `${d.url}/rest/api/3/issue${path}`,
        headers: {
          ...headers,
          accept: "application/json",
          authorization: `Basic ${Buffer.from(`${d.email}:${d.apiToken}`).toString("base64")}`,
        },
        body: jsonBody(body),
      };
};

/** Opens a ticket. Its title says what failed, because a list of tickets called "New issue" says nothing. */
export const createRequest = (d: Tracker, n: Notification) => {
  const { title, lines, open } = describe(n, d.locale);
  const summary = cut((n.kind === "test" ? title : `[${n.app.name}] ${lines[0]}`).replace(/\s+/g, " ").trim(), 200);
  return d.type === "github"
    ? requestTo(d, "POST", "", { title: summary, body: github(lines, open, n.url), labels: d.labels })
    : requestTo(d, "POST", "", {
        fields: {
          project: { key: d.project },
          issuetype: { name: d.issueType },
          summary,
          description: jira(lines, open, n.url),
          // Jira refuses labels on projects whose form has none, so it only gets them when there are some.
          ...(d.labels.length > 0 ? { labels: d.labels } : {}),
        },
      });
};

/** Says in a ticket that its issue came back. Reopening goes first: a retry can repeat it without leaving a trace. */
export const regressionRequests = (d: Tracker, n: Notification, ticket: string) => {
  const { title, lines, open } = describe(n, d.locale);
  const at = `/${encodeURIComponent(ticket)}`;
  if (d.type === "github")
    return [
      requestTo(d, "PATCH", at, { state: "open" }),
      requestTo(d, "POST", `${at}/comments`, { body: github([title, ...lines], open, n.url) }),
    ];
  // Each Jira project has its own states, so nothing says which one means "open again".
  return [requestTo(d, "POST", `${at}/comment`, { body: jira([title, ...lines], open, n.url) })];
};

const created = z.union([z.object({ number: z.int() }), z.object({ key: z.string().min(1).max(100) })]);

/** Delivers notifications to issue trackers through `send`, which makes one request. */
export const createTickets = (db: DB, now: () => number) => {
  const q = {
    ticket: db.prepare("SELECT ticket FROM issue_tickets WHERE place = ? AND issue_id = ?"),
    // The issue can be deleted between the alert and its delivery.
    remember: db.prepare(
      `INSERT OR REPLACE INTO issue_tickets (place, issue_id, ticket, created_at)
       SELECT ?, id, ?, ? FROM issues WHERE id = ?`,
    ),
  };
  return Effect.fn("alerts.ticket")(function* <R>(
    d: Tracker,
    n: Notification,
    send: (request: OutboundRequest) => Effect.Effect<SendResult, never, R>,
  ) {
    const done: SendResult = { ok: true, answer: null };
    if (n.kind !== "new_issue" && n.kind !== "regression" && n.kind !== "test")
      return { ok: false, error: "only takes issues", retry: false, wait: 0, pause: false } satisfies SendResult;
    const issueId = n.kind === "test" ? null : String(n.facts.issueId);
    const place = placeOf(d);
    const known = issueId === null ? null : (q.ticket.get(place, issueId) as { ticket: string } | null);
    if (known) {
      // Another rule, or a regression sent before it, already opened the ticket.
      if (n.kind === "new_issue") return done;
      let gone = false;
      for (const request of regressionRequests(d, n, known.ticket)) {
        const result = yield* send(request);
        if (result.ok) continue;
        gone = result.status === 404 || result.status === 410;
        if (!gone) return result;
        break;
      }
      if (!gone) return done;
      // Somebody deleted the ticket: open another one.
    }
    const result = yield* send(createRequest(d, n));
    if (!result.ok) return result;
    const ticket = created.safeParse(result.answer).data;
    if (issueId !== null && ticket)
      q.remember.run(place, "number" in ticket ? String(ticket.number) : ticket.key, now(), issueId);
    return done;
  });
};
