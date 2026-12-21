import { StrictMode, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { PulsoProvider, usePulso, useTrack } from "@vdymirlabs/pulso-react";
import { PulsoSurvey } from "@vdymirlabs/pulso-react/surveys";
import type { Survey } from "@vdymirlabs/pulso";
import { pulso } from "./pulso";

function useAnalyticsConsent() {
  const client = usePulso();
  return useSyncExternalStore(client.onConsentChange, () => client.getConsent().analytics);
}

function Demo() {
  const client = usePulso();
  const track = useTrack();
  const analytics = useAnalyticsConsent();
  const [locale, setLocale] = useState<"en" | "es">("en");
  const [chosen, setChosen] = useState<Survey | null>(null);

  return (
    <main style={{ maxWidth: 560, margin: "40px auto", fontFamily: "system-ui, sans-serif" }}>
      <h1>Pulso survey UI</h1>
      <p>
        <button onClick={() => client.setConsent({ analytics: !analytics })}>
          {analytics ? "Withdraw analytics consent" : "Accept analytics"}
        </button>{" "}
        <button onClick={() => setLocale(locale === "en" ? "es" : "en")}>Language: {locale}</button>
      </p>
      {/* A survey whose trigger is checkout_completed opens right after this event. */}
      <button onClick={() => track("checkout_completed", { plan: "pro" })}>Complete checkout</button>{" "}
      {/* Surveys without a trigger: pick one from surveys() and show it when it suits the app. */}
      <button onClick={() => void client.surveys().then((list) => setChosen(list.find((s) => !s.trigger) ?? null))}>
        Show a survey without a trigger
      </button>
      <PulsoSurvey locale={locale} onComplete={(survey, status) => console.info("survey", survey.id, status)} />
      {chosen && <PulsoSurvey key={chosen.id} survey={chosen} locale={locale} onClose={() => setChosen(null)} />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PulsoProvider client={pulso}>
      <Demo />
    </PulsoProvider>
  </StrictMode>,
);
