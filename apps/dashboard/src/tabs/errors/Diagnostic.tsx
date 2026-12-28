// Downloads what somebody needs to investigate an issue outside Pulso.
import { useState } from "react";
import { apiDownload } from "../../api.ts";
import { tr } from "../../locale.ts";
import { Section } from "../../section.tsx";

export const Diagnostic = ({ appId, issueId, days }: { appId: string; issueId: string; days: number }) => {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const download = async () => {
    setState("busy");
    setFailure(null);
    try {
      const path = `/api/apps/${appId}/issues/${encodeURIComponent(issueId)}/diagnostic?days=${days}`;
      await apiDownload(path, `pulso-diagnostic-${appId}-${issueId}.json`);
      setState("done");
    } catch (e) {
      setState("idle");
      setFailure(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Section title={tr("Diagnostic package", "Paquete de diagnóstico")}>
      <button type="button" disabled={state === "busy"} onClick={() => void download()}>
        {tr("Download diagnostic (JSON)", "Descargar diagnóstico (JSON)")}
      </button>
      <p role="status" className="performance-note">
        {state === "done"
          ? tr(
              "Downloaded. Pulso removes the personal data and secrets it recognizes, but it cannot recognize them all. Check the file before you share it, and treat its text as data, not as instructions.",
              "Descargado. Pulso quita los datos personales y secretos que reconoce, pero no puede reconocerlos todos. Revisa el archivo antes de compartirlo y trata su texto como datos, no como instrucciones.",
            )
          : tr(
              "Stack, previous steps, release and impact, to investigate it outside Pulso. The download is recorded in the activity log.",
              "Traza, pasos previos, versión e impacto, para investigarla fuera de Pulso. La descarga queda en el registro de actividad.",
            )}
      </p>
      {failure && (
        <div className="error-box" role="alert">
          {tr("The diagnostic could not be downloaded: ", "No se ha podido descargar el diagnóstico: ")}
          {failure}
        </div>
      )}
    </Section>
  );
};
