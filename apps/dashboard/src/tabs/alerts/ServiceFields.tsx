// What a rule about monitored services lets people choose.
import { tr } from "../../locale.ts";
import type { Draft } from "./rules.ts";

export const ServiceFields = ({ draft, update }: { draft: Draft; update: (next: Partial<Draft>) => void }) => (
  <div>
    <label className="field set-name">
      <span>{tr("Environment (optional)", "Entorno (opcional)")}</span>
      <input
        value={draft.environment}
        maxLength={80}
        placeholder={tr("every one", "todos")}
        autoCapitalize="off"
        spellCheck={false}
        onChange={(e) => update({ environment: e.target.value })}
      />
    </label>
    <label className="choice">
      <input type="checkbox" checked={draft.reminders} onChange={(e) => update({ reminders: e.target.checked })} />
      <span>
        <strong>{tr("Reminders", "Recordatorios")}</strong>
        <small>
          {tr(
            "After 1, 6 and 24 hours down, while nobody acknowledges the incident.",
            "Tras 1, 6 y 24 horas de caída, mientras nadie reconozca el incidente.",
          )}
        </small>
      </span>
    </label>
    <label className="choice">
      <input type="checkbox" checked={draft.certificates} onChange={(e) => update({ certificates: e.target.checked })} />
      <span>
        <strong>{tr("Certificates", "Certificados")}</strong>
        <small>
          {tr(
            "14, 7, 3 and 1 days before a TLS certificate expires, and when one is not valid.",
            "14, 7, 3 y 1 días antes de que caduque un certificado TLS, y cuando uno no es válido.",
          )}
        </small>
      </span>
    </label>
  </div>
);
