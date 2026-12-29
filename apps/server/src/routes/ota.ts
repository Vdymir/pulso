import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { z } from "zod";
import { rangeOf } from "../metrics-base.ts";
import { otaAdoption } from "../ota-adoption.ts";
import { OtaProblem } from "../ota-problem.ts";
import { multipart, negotiate, parseExpectSignature, signatureHeader, updateHeaders } from "../ota-protocol.ts";
import {
  assetHashSchema,
  channelSchema,
  MAX_ASSET_BYTES,
  otaMissingSchema,
  otaPublishSchema,
  otaRolloutSchema,
  otaSettingsSchema,
  PLATFORMS,
  runtimeVersionSchema,
  SIGNATURE_ALGORITHM,
} from "../ota-schemas.ts";
import type { Services } from "../services.ts";
import { type Ctx, days, issueOf, json } from "./http.ts";
import type { Router } from "./router.ts";

const refuse = ({ status, error, missing }: OtaProblem) => json({ error, ...(missing ? { missing } : {}) }, status);
const off = () => json({ error: "OTA updates are off for this app" }, 409);

/** Expo OTA updates: what installed apps ask for (/v1/updates) and how publishers manage it (/api/apps/:appId/ota). */
export const otaRoutes = ({ add, get, requireApp, scoped, report }: Router, { db, ota }: Services) => {
  /** An answer that must never be cached. Clients log the message. */
  const failed = (message: string, status: number) =>
    HttpServerResponse.setHeader(json({ message }, status), "cache-control", "no-store");

  // Expo Updates v1. It needs no key: updates are public to anyone who has the app, and it stores nothing about them.
  get("/v1/updates/:appId", (c) => {
    const appId = c.param("appId");
    if (!ota.enabled(appId)) return failed("OTA updates are not available for this app", 404);
    if (c.header("expo-protocol-version") !== "1") return failed("Only expo-protocol-version 1 is supported", 406);
    const audience = z
      .object({ platform: z.enum(PLATFORMS), runtimeVersion: runtimeVersionSchema, channel: channelSchema })
      .safeParse({
        platform: c.header("expo-platform"),
        runtimeVersion: c.header("expo-runtime-version"),
        channel: c.header("expo-channel-name"),
      });
    if (!audience.success)
      return failed("Send valid expo-platform (ios or android), expo-runtime-version and expo-channel-name headers", 400);
    const formats = negotiate(c.header("accept"));
    const format = formats[0];
    if (!format) return failed("Accept multipart/mixed, application/expo+json or application/json", 406);
    const expected = c.header("expo-expect-signature");
    const expect = expected === undefined ? undefined : parseExpectSignature(expected);
    if (expect === null) return failed("Invalid expo-expect-signature header", 400);
    if (expect?.alg !== undefined && expect.alg !== SIGNATURE_ALGORITHM)
      return failed(`Updates are signed with ${SIGNATURE_ALGORITHM}`, 406);

    const headers = updateHeaders(audience.data.channel);
    const update = ota.resolve(appId, audience.data, expect?.keyId, c.header("eas-client-id"));
    if (!update)
      // Only the multipart format can say that there is no update.
      return formats.includes("multipart/mixed")
        ? HttpServerResponse.empty({ status: 204, headers })
        : failed("There is no update, which only multipart/mixed can express", 406);
    const signature = expect ? signatureHeader(update.signature) : undefined;
    if (format === "multipart/mixed") {
      const { contentType, body } = multipart(update.manifest, signature);
      return HttpServerResponse.text(body, { contentType, headers });
    }
    return HttpServerResponse.text(update.manifest, {
      contentType: format,
      headers: signature ? { ...headers, "expo-signature": signature } : headers,
    });
  });

  get("/v1/updates/:appId/assets/:name", (c) =>
    Effect.gen(function* () {
      const asset = yield* ota.findAsset(c.param("appId"), c.param("name"), c.header("accept-encoding"));
      if (!asset) return failed("Unknown asset", 404);
      return HttpServerResponse.raw(asset.file, {
        contentType: asset.contentType,
        contentLength: asset.file.size,
        headers: {
          "cache-control": "public, max-age=31536000, immutable",
          vary: "accept-encoding",
          ...(asset.encoding ? { "content-encoding": asset.encoding } : {}),
          // The dashboard shares this origin: a browser must never render an asset or guess another type for it.
          "x-content-type-options": "nosniff",
          "content-disposition": "attachment",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }),
  );

  /** Publishers read the settings and the updates, which the CLI needs, without access to the app's reports. */
  const reading = { guard: ["read", "ota"] } as const;
  scoped("ota", (_c, a) => json(ota.settings(a.id)), reading);

  add(
    "PUT",
    "/api/apps/:appId/ota",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = otaSettingsSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const problem = ota.configure(a.id, body.data);
        if (problem) return refuse(problem);
        const { enabled, certificate } = body.data;
        c.audit.details = { enabled, ...(certificate ? { keyId: certificate.keyId } : {}) };
        return json(ota.settings(a.id));
      }),
    { guard: "manage", audit: "ota.settings" },
  );

  add(
    "POST",
    "/api/apps/:appId/ota/assets/missing",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = otaMissingSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        return json({ missing: yield* ota.missingAssets(a.id, body.data.hashes) });
      }),
    { guard: "ota" },
  );

  add(
    "PUT",
    "/api/apps/:appId/ota/assets/:hash",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        if (!ota.enabled(a.id)) return off();
        const hash = assetHashSchema.safeParse(c.param("hash"));
        if (!hash.success) return json({ error: issueOf(hash.error) }, 400);
        const bytes = yield* c.bytes;
        const problem = yield* ota.saveAsset(a.id, hash.data, bytes);
        return problem ? refuse(problem) : json({ hash: hash.data, size: bytes.byteLength });
      }),
    { limit: MAX_ASSET_BYTES, guard: "ota", finishes: true, stores: true },
  );

  add(
    "POST",
    "/api/apps/:appId/ota/updates",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = otaPublishSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = yield* ota.publish(a.id, body.data);
        if (result instanceof OtaProblem) return refuse(result);
        const { updates, superseded } = result;
        c.audit.target = updates.map((u) => u.id).join(", ");
        c.audit.details = {
          channel: updates[0]?.channel,
          platforms: updates.map((u) => u.platform),
          runtimeVersions: [...new Set(updates.map((u) => u.runtimeVersion))],
          rollback: updates.some((u) => u.rollbackOf !== null),
          ...(body.data.rollout ? { percentage: body.data.rollout.percentage } : {}),
          ...(superseded.length > 0 ? { endedRollouts: superseded } : {}),
        };
        return json({ updates }, 201);
      }),
    // Escaping can double the size of the manifests inside the JSON body.
    { limit: 5_000_000, guard: "ota", audit: "ota.publish", finishes: true, stores: true },
  );

  scoped("ota/active", (_c, a) => json({ updates: ota.active(a.id), rollouts: ota.partial(a.id) }), reading);

  add(
    "PUT",
    "/api/apps/:appId/ota/updates/:id/rollout",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const body = otaRolloutSchema.safeParse(yield* c.body);
        if (!body.success) return json({ error: issueOf(body.error) }, 400);
        const result = ota.changeRollout(a.id, c.param("id"), body.data);
        if (result instanceof OtaProblem) return refuse(result);
        const { changed, before, update } = result;
        c.audit.skip = !changed;
        c.audit.target = update.id;
        c.audit.details = {
          channel: update.channel,
          platform: update.platform,
          runtimeVersion: update.runtimeVersion,
          status: update.rollout?.status,
          percentage: update.rollout?.percentage,
          previousStatus: before.status,
          previousPercentage: before.percentage,
        };
        return json(update);
      }),
    { guard: "ota", audit: "ota.rollout", finishes: true },
  );

  // Analytics about people, unlike the rest, so a token that only publishes cannot read it.
  report("ota/adoption", (c, a) => json(otaAdoption(db, a.id, rangeOf(days(c)))));

  const listQuery = z.object({
    channel: channelSchema.optional(),
    platform: z.enum(PLATFORMS).optional(),
    runtimeVersion: runtimeVersionSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().min(1).optional(),
  });
  const queryOf = (c: Ctx) =>
    Object.fromEntries(Object.keys(listQuery.shape).flatMap((name) => (c.query(name) ? [[name, c.query(name)]] : [])));
  scoped(
    "ota/updates",
    (c, a) => {
      const query = listQuery.safeParse(queryOf(c));
      return query.success ? json(ota.list(a.id, query.data)) : json({ error: issueOf(query.error) }, 400);
    },
    reading,
  );
  scoped(
    "ota/updates/:id",
    (c, a) => {
      const update = ota.get(a.id, c.param("id"));
      return update ? json(update) : json({ error: "not found" }, 404);
    },
    reading,
  );
};
