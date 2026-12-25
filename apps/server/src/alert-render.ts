// The HTTP request that carries a notification to each type of destination.

import { DateTime } from "effect";
import { cut, describe, type Notification, type NotificationKind } from "./alert-text.ts";
import type { Destination } from "./alert-destinations.ts";

/** JSON for a channel. Half an emoji sent by an app is not valid Unicode, and a strict parser refuses the whole body. */
const jsonBody = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v));

const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const discordEscape = (s: string) => s.replace(/([\\*_~`|[\]()<>#@])/g, "\\$1");

export interface OutboundRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Whether a notification is no cause for alarm, which channels show in green instead of red. */
const isCalm = (kind: NotificationKind) => kind.endsWith("_recovered") || kind === "test" || kind === "digest";

/** A paragraph of an Adaptive Card. Unlike a TextBlock, it shows text from an app as it is, without Markdown. */
const paragraph = (text: string, style: Record<string, string> = {}, spacing = "Small") => ({
  type: "RichTextBlock",
  spacing,
  inlines: [{ type: "TextRun", text, ...style }],
});

/** Formats a notification as the HTTP request a destination expects. */
export const render = (d: Destination, n: Notification, deliveryId: string, sentAt: number): OutboundRequest => {
  const { title, lines, open } = describe(n, d.locale);
  const json = { "content-type": "application/json", "user-agent": "Pulso-Alerts/1" };
  switch (d.type) {
    case "webhook": {
      const body = jsonBody({
        type: "pulso.alert",
        version: 1,
        id: deliveryId,
        kind: n.kind,
        app: n.app,
        title,
        text: lines.join("\n"),
        facts: n.facts,
        url: n.url,
        at: n.at,
      });
      const headers: Record<string, string> = { ...json, "x-pulso-delivery": deliveryId, "x-pulso-timestamp": String(sentAt) };
      if (d.secret) headers["x-pulso-signature"] = `sha256=${signature(d.secret, sentAt, body)}`;
      return { url: d.url, headers, body };
    }
    case "slack":
      return {
        url: d.url,
        headers: json,
        body: jsonBody({
          // Phones show only this in the push notification, so it says what happened too.
          text: slackEscape(cut([title, lines[0]].join("\n"), 500)),
          blocks: [
            { type: "header", text: { type: "plain_text", text: cut(title, 150) } },
            {
              type: "section",
              text: {
                type: "mrkdwn",
                // Cut after escaping, which makes it longer, and never through an entity such as &amp;.
                text: cut(lines.map(slackEscape).join("\n"), 2900).replace(/&[a-z]*$/, ""),
                // Text from an app must not turn into links or mentions.
                verbatim: true,
              },
            },
            { type: "section", text: { type: "mrkdwn", text: `<${n.url}|${slackEscape(open)}>` } },
          ],
        }),
      };
    case "teams":
      return {
        url: d.url,
        headers: json,
        body: jsonBody({
          type: "message",
          attachments: [
            {
              contentType: "application/vnd.microsoft.card.adaptive",
              contentUrl: null,
              content: {
                $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
                type: "AdaptiveCard",
                version: "1.2",
                msteams: { width: "Full" },
                body: [
                  paragraph(cut(title, 256), {
                    size: "Medium",
                    weight: "Bolder",
                    color: isCalm(n.kind) ? "Good" : "Attention",
                  }),
                  // A paragraph per line: a TextRun shows a line break as a space.
                  ...lines.flatMap((line) => line.split(/\s*\n\s*/)).map((line) => paragraph(cut(line, 500))),
                ],
                actions: [{ type: "Action.OpenUrl", title: open, url: n.url }],
              },
            },
          ],
        }),
      };
    case "discord": {
      const url = new URL(d.url);
      // Otherwise Discord answers 204 even when it could not save the message.
      url.searchParams.set("wait", "true");
      const description = cut(lines.map(discordEscape).join("\n"), 4000).replace(/\\+$/, "");
      // Without PUBLIC_URL the link is on localhost, which Discord may refuse as an embed URL, message and all.
      const linkable = URL.canParse(n.url) && new URL(n.url).hostname.includes(".");
      return {
        url: url.href,
        headers: json,
        body: jsonBody({
          username: "Pulso",
          // Never ping @everyone, roles or users from text that came from an app.
          allowed_mentions: { parse: [] },
          embeds: [
            {
              title: cut(title, 256),
              ...(linkable ? { description, url: n.url } : { description: `${description}\n${open}: ${n.url}` }),
              timestamp: DateTime.formatIso(DateTime.makeUnsafe(n.at)),
              color: isCalm(n.kind) ? 0x2e9e6b : 0xd64545,
            },
          ],
        }),
      };
    }
    case "email":
      return {
        url: d.endpoint,
        headers: { ...json, authorization: `Bearer ${d.apiKey}`, "idempotency-key": deliveryId },
        body: jsonBody({
          from: d.from,
          to: d.to,
          subject: cut(`[Pulso] ${title}`, 200),
          text: [...lines, "", `${open}: ${n.url}`].join("\n"),
        }),
      };
  }
};

/** HMAC-SHA256 of `${timestamp}.${body}`, hex encoded. Receivers recompute it with the shared secret. */
export const signature = (secret: string, timestamp: number, body: string) =>
  new Bun.CryptoHasher("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
