import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Api, app, appId, surveyId } from "./api.ts";

/** Every write tool asks for it. */
export const confirm = z
  .literal(true)
  .describe("Must be true. Set it only when the user explicitly asked for this change in the conversation");

/**
 * Tools that change the surveys of an app. The schema mirrors the server's surveySchema so mistakes are caught before the request;
 * the server still validates everything, creates surveys only as drafts and records each change in the audit log.
 */
export function registerWriteTools(server: McpServer, { call }: Api): void {
  const question = z.string().regex(/^[a-z0-9_-]{1,40}$/, "use 1-40 lowercase letters, digits, _ or -");
  const prompt = z.string().trim().min(1).max(300);
  const scaleLabel = z.string().trim().min(1).max(60).optional();
  const choices = z.array(z.string().trim().min(1).max(100)).min(2).max(10);
  const required = z.boolean().optional();
  const scale = { id: question, prompt, required, lowLabel: scaleLabel, highLabel: scaleLabel };
  const questions = z
    .array(
      z.discriminatedUnion("type", [
        z.strictObject({ type: z.literal("rating"), ...scale }),
        z.strictObject({ type: z.literal("nps"), ...scale }),
        z.strictObject({ type: z.literal("single"), id: question, prompt, required, choices }),
        z.strictObject({ type: z.literal("multiple"), id: question, prompt, required, choices }),
        z.strictObject({ type: z.literal("text"), id: question, prompt, required }),
      ]),
    )
    .min(1)
    .max(10)
    .describe("1-10 questions with unique IDs. rating is 1-5, nps is 0-10, single and multiple need 2-10 unique choices");
  const targeting = z
    .strictObject({
      event: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .nullable()
        .optional()
        .describe("Event that triggers the survey, or null for any time"),
      platforms: z
        .array(z.string().trim().min(1).max(80))
        .min(1)
        .max(20)
        .nullable()
        .optional()
        .describe("Platforms, or null for all"),
      minAppVersion: z
        .string()
        .trim()
        .max(40)
        .nullable()
        .optional()
        .describe("Lowest app version, such as 2.1.0, or null for all"),
      sample: z.number().int().min(1).max(100).optional().describe("Percentage of users who receive it, default 100"),
    })
    .optional()
    .describe("Who receives the survey once it is started. Omitted fields get their defaults");
  const write = { readOnlyHint: false, idempotentHint: false, openWorldHint: true } as const;

  server.registerTool(
    "pulso_create_draft_survey",
    {
      title: "Create a draft survey",
      description:
        "Creates a survey as a draft, which no app receives until someone selects Start in the dashboard. Needs a token with " +
        "the write scope. This tool cannot start a survey.",
      inputSchema: { appId, name: z.string().trim().min(1).max(100).describe("Survey name"), questions, targeting, confirm },
      annotations: { ...write, destructiveHint: false },
    },
    ({ appId: a, name, questions: q, targeting: t }) =>
      call("write", "POST", `${app(a)}/surveys`, {}, { name, questions: q, ...(t ? { targeting: t } : {}) }),
  );
  server.registerTool(
    "pulso_stop_survey",
    {
      title: "Stop a survey",
      description:
        "Stops an active survey: apps no longer receive it, and answers already queued on devices are still accepted. It can " +
        "be started again from the dashboard. Needs a token with the write scope.",
      inputSchema: { appId, surveyId, confirm },
      annotations: { ...write, destructiveHint: true },
    },
    ({ appId: a, surveyId: s }) => call("write", "POST", `${app(a)}/surveys/${encodeURIComponent(s)}/stop`),
  );
}
