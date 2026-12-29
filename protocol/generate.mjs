import { responseSchemas, schemas } from "../apps/server/src/protocol.ts";
import { writeFileSync, readFileSync } from "node:fs";
function emit(file, object) {
  const path = new URL(file, import.meta.url),
    data = JSON.stringify(object, null, 2) + "\n";
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf8") !== data) throw Error("Outdated contract: " + file);
  } else writeFileSync(path, data);
}
for (const [name, schema] of Object.entries(schemas)) emit("schemas/" + name + ".json", schema);
const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
const responses = {
  ingest: object({ accepted: { type: "integer" }, rejected: { type: "integer" } }),
  flags: {
    oneOf: [
      object({
        flags: { type: "object", additionalProperties: { type: ["boolean", "number", "string"] } },
        etag: { type: "string" },
      }),
      object({ notModified: { const: true } }),
    ],
  },
  feedback: object({ id: { type: "string" } }),
  surveys: (({ $schema, ...schema }) => schema)(responseSchemas.surveys),
  surveyResponses: object({ accepted: { const: true } }),
};
/** Status codes a route documents beyond 200, 401, 413 and default. */
const throttled = {
  429: {
    description: "The app is over its ingest limit. Keep the queue and send it after Retry-After",
    headers: { "Retry-After": { description: "Seconds to wait", schema: { type: "integer", minimum: 1, maximum: 3600 } } },
  },
  503: {
    description: "The server has no space left on its disk. Nothing was stored. Keep the queue and send it after Retry-After",
    headers: { "Retry-After": { description: "Seconds to wait", schema: { type: "integer", minimum: 1, maximum: 3600 } } },
  },
};
const extra = {
  ingest: throttled,
  feedback: throttled,
  surveys: { 422: { description: "Invalid request" } },
  surveyResponses: {
    404: { description: "Unknown, draft or deleted survey" },
    ...throttled,
    422: { description: "Invalid request or answers that do not match the survey" },
  },
};
const paths = {};
for (const [route, key, operationId = route] of [
  ["ingest", "batch"],
  ["flags", "flags"],
  ["feedback", "feedback"],
  ["surveys", "surveys"],
  ["surveys/responses", "surveyResponse", "surveyResponses"],
]) {
  const body = { schema: { $ref: "./schemas/" + key + ".json" } };
  paths["/v1/" + route] = {
    post: {
      operationId,
      security: [{ queryKey: [] }, { headerKey: [] }],
      requestBody: { required: true, content: { "application/json": body, "text/plain": body } },
      responses: {
        200: { description: "Processed", content: { "application/json": { schema: responses[operationId] } } },
        401: { description: "Invalid public key" },
        ...extra[operationId],
        413: { description: "Payload too large" },
        default: { description: "Invalid request or server error" },
      },
    },
  };
}
/** Expo OTA updates follow the Expo Updates v1 protocol, so clients are the stock expo-updates library. */
const pathParameter = (name) => ({ name, in: "path", required: true, schema: { type: "string" } });
const header = (name, required, description, schema = { type: "string" }) => ({
  name,
  in: "header",
  required,
  description,
  schema,
});
const manifestBody = { schema: { $ref: "./schemas/otaManifest.json" } };
paths["/v1/updates/{appId}"] = {
  get: {
    operationId: "otaUpdate",
    security: [],
    parameters: [
      pathParameter("appId"),
      header("expo-protocol-version", true, "Protocol version", { const: "1" }),
      header("expo-platform", true, "Platform of the build", { enum: ["ios", "android"] }),
      header("expo-runtime-version", true, "Runtime version of the build"),
      header("expo-channel-name", true, "Channel of the build, set in updates.requestHeaders"),
      header("expo-expect-signature", false, "Asks for the signature of one key ID"),
      header("eas-client-id", false, "Random ID that expo-updates keeps on the device. Only used to choose its rollout group"),
    ],
    responses: {
      200: {
        description: "The newest update of the channel, platform and runtime version that this installation is offered",
        content: {
          "multipart/mixed": { schema: { type: "string" } },
          "application/expo+json": manifestBody,
          "application/json": manifestBody,
        },
      },
      204: { description: "No update" },
      400: { description: "Missing or invalid header" },
      404: { description: "Unknown app, or OTA updates are off" },
      406: { description: "Unsupported protocol version, format or signature algorithm, or no update for a JSON-only client" },
    },
  },
};
paths["/v1/updates/{appId}/assets/{name}"] = {
  get: {
    operationId: "otaAsset",
    security: [],
    parameters: [pathParameter("appId"), { ...pathParameter("name"), description: "<base64url SHA-256>.<extension>" }],
    responses: {
      200: { description: "The file, which never changes", content: { "*/*": {} } },
      404: { description: "Not part of a published update, or OTA updates are off" },
    },
  },
};
/** OTLP/HTTP for backends, with their own credentials. The bodies are the messages of opentelemetry-proto, in Protobuf. */
const protobuf = (description, extra = {}) => ({ description, content: { "application/x-protobuf": {} }, ...extra });
const later = { headers: { "Retry-After": { description: "Seconds to wait", schema: { type: "integer", minimum: 1 } } } };
for (const [signal, operationId, message, records] of [
  ["traces", "otlpTraces", "ExportTraceService", "spans"],
  ["logs", "otlpLogs", "ExportLogsService", "logs"],
])
  paths["/v1/" + signal] = {
    post: {
      operationId,
      security: [{ backendCredential: [] }],
      parameters: [header("content-encoding", false, "Compression of the body", { enum: ["gzip", "identity"] })],
      requestBody: { required: true, ...protobuf(message + "Request") },
      responses: {
        200: protobuf(`${message}Response, with partial_success when some ${records} were not stored`),
        400: protobuf("Status. The body cannot be read"),
        401: protobuf("Status. The credential is not valid"),
        403: protobuf(`Status. The server does not take ${signal}, or the credential may not write them`),
        408: protobuf("Status. The body took too long. Send it again"),
        413: protobuf("Status. The body is too large"),
        415: protobuf("Status. Neither binary Protobuf nor gzip"),
        429: protobuf(`Status. Too many ${records}. Send it again after Retry-After`, later),
        503: protobuf("Status. The server is busy, or it has no space. Send it again after Retry-After", later),
      },
    },
  };
emit("openapi.yaml", {
  openapi: "3.1.0",
  info: { title: "Pulso client protocol", version: "1.25.0" },
  paths,
  components: {
    securitySchemes: {
      queryKey: { type: "apiKey", in: "query", name: "key" },
      backendCredential: { type: "http", scheme: "bearer", description: "The credential of a backend (otlp_…)" },
      headerKey: { type: "apiKey", in: "header", name: "x-pulso-key" },
    },
  },
});
