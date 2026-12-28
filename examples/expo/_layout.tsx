import { Linking } from "react-native";
import { campaignFromUrl } from "@vdymirlabs/pulso";
import { Stack } from "expo-router";
import { createExpoPulso, PulsoProvider } from "@vdymirlabs/pulso-expo";
export const pulso = createExpoPulso({
  endpoint: "https://example.invalid",
  publicKey: "pk_demo",
  // Without an environment: this JavaScript can be promoted from one channel to another.
  deployment: { releaseId: "demo-1.0.0" },
  // Measure fetch calls; only requests to these origins get a traceparent header.
  performance: { instrumentFetch: true, tracePropagationTargets: ["https://example.invalid"] },
});
void Linking.getInitialURL()
  .then((url) => {
    const campaign = url && campaignFromUrl(url);
    if (campaign) pulso.trackCampaign(campaign);
  })
  .catch(() => undefined);
export default function Layout() {
  return (
    <PulsoProvider client={pulso}>
      <Stack />
    </PulsoProvider>
  );
}
