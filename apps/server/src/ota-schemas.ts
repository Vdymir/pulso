// Validators of Expo OTA updates: the signed manifest of the Expo Updates v1 protocol and the publishing requests.
// protocol/generate.mjs derives the JSON Schemas from them.
import { z } from "zod";

export const PLATFORMS = ["ios", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The only signature algorithm that expo-updates supports. */
export const SIGNATURE_ALGORITHM = "rsa-v1_5-sha256";

/** Largest asset, in bytes. */
export const MAX_ASSET_BYTES = 100_000_000;
/** Longest manifest, in UTF-16 units. */
export const MAX_MANIFEST_LENGTH = 1_000_000;
export const MAX_ASSETS = 5_000;

/**
 * Content type of an asset by the extension in its URL. Everything else is stored and served as `bin`, so formats that
 * a browser could run on the server's origin, such as HTML and SVG, never get their own type.
 */
export const ASSET_TYPES: Readonly<Record<string, string>> = {
  bin: "application/octet-stream",
  js: "application/javascript",
  json: "application/json",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  heic: "image/heic",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
};

/** Base64URL SHA-256 without padding, as the manifest carries it. */
export const assetHashSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "Expected a base64url SHA-256");
export const updateIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "Expected a lowercase UUID");
export const channelSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Use 1 to 64 letters, digits, dots, hyphens or underscores");
/** Anything that fits in a header without changing: printable ASCII that does not start or end with a space. */
export const runtimeVersionSchema = z
  .string()
  .max(128)
  .regex(/^[!-~](?:[ -~]*[!-~])?$/, "Use printable ASCII characters");
export const keyIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Use 1 to 64 letters, digits, dots, hyphens or underscores");

const assetSchema = z.object({
  hash: assetHashSchema,
  /** Clients name the stored file after the key, so it can never hold a path. */
  key: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  contentType: z.string().max(100),
  url: z.string().max(2_048),
});

export const otaManifestSchema = z.object({
  id: updateIdSchema,
  createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, "Expected UTC with milliseconds"),
  runtimeVersion: runtimeVersionSchema,
  launchAsset: assetSchema,
  /** iOS stops the app when an asset has no fileExtension, so it is required here. */
  assets: z.array(assetSchema.extend({ fileExtension: z.string().regex(/^\.[A-Za-z0-9_-]{1,32}$/) })).max(MAX_ASSETS),
  metadata: z.object({ channel: channelSchema, platform: z.enum(PLATFORMS) }).catchall(z.string().max(1_000)),
  extra: z.record(z.string(), z.unknown()),
});
export type OtaManifest = z.infer<typeof otaManifestSchema>;

export const otaPublishSchema = z.object({
  /** Shown in the update list, never sent to apps. */
  message: z.string().trim().max(500).optional(),
  /** Offers the updates to part of the installations. Without it, everyone gets them at once. */
  rollout: z.object({ percentage: z.int().min(1).max(99) }).optional(),
  /** One update per platform. All of them become available together, or none. */
  updates: z
    .array(
      z.object({
        /** The manifest exactly as it was signed. The server stores and serves this text unchanged. */
        manifest: z.string().min(1).max(MAX_MANIFEST_LENGTH),
        signature: z.object({
          keyId: keyIdSchema,
          /** Base64 RSA PKCS#1 v1.5 signature with SHA-256 of the manifest's UTF-8 bytes. */
          sig: z
            .string()
            .max(1_024)
            .regex(/^[A-Za-z0-9+/]+={0,2}$/),
        }),
        /** The earlier update of the same channel, platform and runtime version whose content this one repeats. */
        rollbackOf: updateIdSchema.optional(),
      }),
    )
    .min(1)
    .max(PLATFORMS.length),
});
export type OtaPublish = z.infer<typeof otaPublishSchema>;

export const otaRolloutSchema = z
  .strictObject({
    /** The revision that the change was decided on. Another one means that somebody changed the rollout meanwhile. */
    revision: z.int().min(1),
    status: z.enum(["active", "paused", "cancelled"]).optional(),
    /** It can only grow. 100 completes the rollout. */
    percentage: z.int().min(1).max(100).optional(),
  })
  .refine((x) => x.status !== undefined || x.percentage !== undefined, "Send a status or a percentage")
  .refine((x) => x.percentage === undefined || (x.status ?? "active") === "active", "Only an active rollout takes a percentage");
export type OtaRolloutChange = z.infer<typeof otaRolloutSchema>;

export const otaMissingSchema = z.object({
  hashes: z
    .array(assetHashSchema)
    .min(1)
    .max(MAX_ASSETS + 1),
});

export const otaSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Adds the public certificate that the app embeds as updates.codeSigningCertificate. */
  certificate: z.object({ keyId: keyIdSchema, pem: z.string().min(1).max(20_000) }).optional(),
});
