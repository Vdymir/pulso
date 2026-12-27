// Destinations are configured only by whoever runs the server, through PULSO_ALERT_DESTINATIONS or
// PULSO_ALERT_DESTINATIONS_FILE. The dashboard and the API only see their ID, name and type, so a dashboard user
// can neither point Pulso at an arbitrary URL nor read a secret.

import { z } from "zod";

const httpsUrl = z
  .string()
  .url()
  .refine((u) => u.startsWith("https://"), "must use https://");
const destinationBase = {
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "use 1-40 lowercase letters, digits, _ or -"),
  name: z.string().trim().min(1).max(80),
  /** Language of the notification text. */
  locale: z.enum(["en", "es"]).default("en"),
};

/** Hosts of Teams Workflows webhooks: the public cloud, then US Government GCC, GCC High and DoD. */
const TEAMS_HOSTS = [
  ".api.powerplatform.com",
  ".api.gov.powerplatform.microsoft.us",
  ".api.high.powerplatform.microsoft.us",
  ".api.appsplatform.us",
];

export const destinationSchema = z.discriminatedUnion("type", [
  z.object({
    ...destinationBase,
    type: z.literal("webhook"),
    url: httpsUrl,
    /** Signs each request with HMAC-SHA256 so the receiver can verify it came from Pulso. */
    secret: z.string().min(16).max(256).optional(),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("slack"),
    /** hooks.slack-gov.com is the same service for GovSlack. */
    url: httpsUrl.refine(
      (u) => ["hooks.slack.com", "hooks.slack-gov.com"].includes(new URL(u).hostname),
      "must be a hooks.slack.com URL",
    ),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("teams"),
    /** Only Workflows webhooks: Microsoft retired the older ones, on webhook.office.com, in May 2026. */
    url: httpsUrl.refine((u) => {
      const url = new URL(u);
      return TEAMS_HOSTS.some((host) => url.hostname.endsWith(host)) && url.pathname.includes("/workflows/");
    }, "must be the URL of a Teams Workflows webhook, on api.powerplatform.com"),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("discord"),
    url: httpsUrl.refine((u) => {
      const url = new URL(u);
      // The test versions of the Discord app, PTB and Canary, copy webhook URLs with their own subdomain.
      return (
        /^((ptb|canary)\.)?(discord|discordapp)\.com$/.test(url.hostname) && /^\/api\/(v\d+\/)?webhooks\//.test(url.pathname)
      );
    }, "must be a discord.com/api/webhooks URL"),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("email"),
    /** HTTP email API that accepts { from, to, subject, text } with a bearer key, such as Resend's /emails. */
    endpoint: httpsUrl,
    apiKey: z.string().min(1).max(512),
    from: z.string().min(3).max(200),
    to: z.array(z.email()).min(1).max(20),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("telegram"),
    /** From @BotFather. It is part of the request's URL, so its characters are checked. */
    botToken: z.string().regex(/^\d+:[A-Za-z0-9_-]{20,}$/, "must be a bot token from @BotFather"),
    /** ID of a person, group or channel (negative for the last two), or @name of a public group or channel. */
    chatId: z.union([z.int(), z.string().regex(/^(-?\d+|@[A-Za-z]\w{3,})$/)], "must be a chat ID or a public @name"),
    /** Topic of a group with topics. */
    threadId: z.int().positive().optional(),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("whatsapp"),
    /** ID that Meta gives to the number that sends, not the number itself. It is part of the request's URL. */
    phoneNumberId: z.string().regex(/^\d{5,30}$/, "must be the phone number ID from Meta, only digits"),
    accessToken: z.string().min(1).max(1_024),
    /** Who gets it: one number for each destination, because each message is a request. */
    to: z.string().regex(/^\+[1-9]\d{6,14}$/, "must be a phone number with + and country code"),
    /** Approved template with three variables: title, details and link. Meta only delivers alerts through one. */
    template: z
      .string()
      .regex(/^[a-z0-9_]{1,512}$/, "must be a template name")
      .default("pulso_alert"),
    /** Language code of the template, when it is not the one of `locale`. */
    language: z
      .string()
      .regex(/^[a-z]{2,3}(_[A-Z]{2,3})?$/, "must be a template language, such as en_US")
      .optional(),
  }),
  // Issue trackers (alert-tickets.ts). They only take new issues, regressions and tests.
  z.object({
    ...destinationBase,
    type: z.literal("github"),
    /** It is part of the request's URL. */
    repo: z.string().regex(/^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[\w.-]{1,100}$/, "must be owner/name"),
    /** Fine-grained token with write access to the issues of that repository. */
    token: z.string().min(1).max(512),
    labels: z.array(z.string().trim().min(1).max(50)).max(10).default([]),
  }),
  z.object({
    ...destinationBase,
    type: z.literal("jira"),
    /** The site, or Atlassian's gateway with the ID of the site, which is what tokens with scopes need. */
    url: z
      .string()
      .regex(
        /^https:\/\/([a-z0-9][a-z0-9-]*\.atlassian\.net|api\.atlassian\.com\/ex\/jira\/[0-9a-f-]{36})\/?$/i,
        "must be https://your-site.atlassian.net or https://api.atlassian.com/ex/jira/ and the cloud ID",
      )
      .transform((u) => u.replace(/\/$/, "").toLowerCase()),
    /** Account that the token belongs to. */
    email: z.email(),
    apiToken: z.string().min(1).max(1_024),
    project: z.string().regex(/^[A-Z][A-Z0-9_]{1,99}$/, "must be a project key, such as SHOP"),
    /** Name of an issue type of the project. */
    issueType: z.string().trim().min(1).max(60).default("Bug"),
    labels: z
      .array(z.string().regex(/^\S{1,255}$/, "must not have spaces"))
      .max(10)
      .default([]),
  }),
]);
export type Destination = z.infer<typeof destinationSchema>;
export const DESTINATION_TYPES = [
  "webhook",
  "slack",
  "teams",
  "discord",
  "email",
  "telegram",
  "whatsapp",
  "github",
  "jira",
] as const;

/**
 * Parses the destinations JSON. Errors name the entry and field, never a value, because the JSON
 * holds webhook URLs and API keys.
 */
export const parseDestinations = (raw: string | undefined): Destination[] => {
  if (!raw?.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("PULSO_ALERT_DESTINATIONS is not valid JSON");
  }
  const parsed = z.array(destinationSchema).max(50).safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`PULSO_ALERT_DESTINATIONS: ${issue?.path.join(".") || "value"} ${issue?.message ?? "is invalid"}`);
  }
  const ids = new Set<string>();
  for (const d of parsed.data) {
    if (ids.has(d.id)) throw new Error(`PULSO_ALERT_DESTINATIONS: duplicate id "${d.id}"`);
    ids.add(d.id);
  }
  return parsed.data;
};

/** What the API shows of a destination. */
export const publicDestination = (d: Destination) => ({ id: d.id, name: d.name, type: d.type });
