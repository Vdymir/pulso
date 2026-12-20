import { Stack } from "expo-router";
import { createExpoPulso, PulsoProvider } from "@vdymirlabs/pulso-expo";
export const pulso = createExpoPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  // Measure fetch calls; only requests to these origins get a traceparent header.
  performance: { instrumentFetch: true, tracePropagationTargets: ["https://example.invalid"] },
});
export default function Layout() {
  return (
    <PulsoProvider client={pulso}>
      <Stack />
    </PulsoProvider>
  );
}
