import { it, expect } from "bun:test";
import { contracts } from "../src/protocol.ts";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
const fixture = (kind: string, name: string) =>
  Bun.file(new URL("../../../protocol/fixtures/" + kind + "/" + name + ".json", import.meta.url)).json();
for (const name of [
  "batch",
  "feedback",
  "flags",
  "surveys",
  "surveyResponse",
  "trackingPlan",
  "planCheck",
  "otaManifest",
  "otaPublish",
  "release",
  "deployment",
  "releaseComparison",
  "releaseRecommendation",
  "recommendationSettings",
  "externalIncident",
  "otaPolicy",
  "issueDiagnostic",
  "issueOccurrences",
  "issueFix",
  "issueFixes",
  "issueFixReview",
  "issueFixVerification",
  "service",
  "monitor",
  "services",
  "monitorStatus",
  "monitorHistory",
  "serviceIncidents",
  "serviceIncident",
  "serviceIncidentNote",
  "maintenanceWindow",
  "maintenanceChange",
  "maintenance",
  "serviceTelemetryChange",
  "serviceTelemetry",
  "incidentImpact",
  "issueServiceIncidents",
  "probeReport",
  "probe",
  "probes",
  "backendCredential",
  "backendCredentialChange",
  "backendRotation",
  "backendCredentials",
  "backendTelemetry",
  "backendTraces",
  "backendTrace",
  "backendOperations",
  "backendLogs",
  "backendLogGroups",
  "distributedTrace",
] as const) {
  it("checks shared " + name + " examples", async () => {
    expect(contracts[name].safeParse(await fixture("valid", name)).success).toBe(true);
    expect(contracts[name].safeParse(await fixture("invalid", name)).success).toBe(false);
  });
}
it("accepts all event kinds and counts invalid rows independently", async () => {
  const db = openDb(":memory:");
  const app = createApp(db, { adminToken: "test", publicUrl: "http://localhost" });
  const result = await app.request("/api/apps", {
    method: "POST",
    headers: { authorization: "Bearer test" },
    body: '{"name":"Conformance"}',
  });
  const { publicKey } = (await result.json()) as { publicKey: string };
  const batch = await fixture("valid", "batch");
  batch.events.push(...(await fixture("invalid", "batch")).events);
  const resp = await app.request("/v1/ingest?key=" + publicKey, { method: "POST", body: JSON.stringify(batch) });
  expect(await resp.json()).toEqual({ accepted: 9, rejected: 3 });
  const rows = db.prepare("SELECT name,accepted,rejected FROM sdk_health").all();
  expect(rows).toEqual([{ name: "pulso-test", accepted: 9, rejected: 3 }]);
  db.close();
});
