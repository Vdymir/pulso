import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { z } from "zod";
import { parse } from "../db.ts";
import type { Row } from "../metrics.ts";
import type { Services } from "../services.ts";
import { json } from "./http.ts";
import type { Router } from "./router.ts";

/** Feedback and its screenshots. */
export const feedbackRoutes = ({ add, scoped }: Router, { db }: Services) => {
  scoped("feedback", (c, a) => {
    const status = c.query("status");
    const rows = db
      .prepare(
        `SELECT id, kind, message, email, screenshot IS NOT NULL has_screenshot, user_key, session_id, platform, app_version, metadata, status, created_at
         FROM feedback WHERE app_id = ? ${status ? "AND status = ?" : ""} ORDER BY created_at DESC LIMIT 200`,
      )
      .all(...(status ? [a.id, status] : [a.id])) as Row[];
    return json(rows.map((r) => ({ ...r, metadata: parse(r.metadata) })));
  });
  scoped("feedback/:id/screenshot", (c, a) => {
    const row = db.prepare("SELECT screenshot FROM feedback WHERE app_id = ? AND id = ?").get(a.id, c.param("id") ?? "") as
      { screenshot: string | null } | undefined;
    if (!row?.screenshot) return json({ error: "not found" }, 404);
    const m = /^data:([^;]+);base64,(.*)$/s.exec(row.screenshot);
    const bytes = Buffer.from(m ? (m[2] as string) : row.screenshot, "base64");
    return HttpServerResponse.uint8Array(bytes, {
      contentType: m?.[1] ?? "image/png",
      headers: { "cache-control": "private, max-age=3600" },
    });
  });

  add(
    "PATCH",
    "/api/apps/:appId/feedback/:id",
    (c) =>
      Effect.gen(function* () {
        const body = z.object({ status: z.enum(["new", "planned", "done", "dismissed"]) }).safeParse(yield* c.body);
        if (!body.success) return json({ error: "Invalid status" }, 400);
        const res = db
          .prepare("UPDATE feedback SET status = ? WHERE app_id = ? AND id = ?")
          .run(body.data.status, c.param("appId"), c.param("id"));
        c.audit.details = { status: body.data.status };
        return res.changes ? json({ ok: true }) : json({ error: "not found" }, 404);
      }),
    { audit: "feedback.update" },
  );
};
