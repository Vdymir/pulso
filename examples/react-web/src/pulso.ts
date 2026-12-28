import { createPulso } from "@vdymirlabs/pulso";

// Replace with a test app's public key and your Pulso server. Never put an admin or API token in a client.
export const pulso = createPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  app: { version: "1.0.0" },
  // Your CI can fill these in. Leave out what it does not know.
  deployment: { releaseId: "demo-1.0.0", environment: "development" },
  // Surveys follow analytics consent: nothing is fetched, shown or sent until the person accepts.
  consent: { analytics: false },
});
