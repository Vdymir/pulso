import { Stack } from "expo-router";
import { createExpoPulso, PulsoProvider } from "@vdymirlabs/pulso-expo";
export const pulso = createExpoPulso({ endpoint: "https://example.invalid", publicKey: "pk_demo" });
export default function Layout() {
  return (
    <PulsoProvider client={pulso}>
      <Stack />
    </PulsoProvider>
  );
}
