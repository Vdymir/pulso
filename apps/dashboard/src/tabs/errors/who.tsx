// Who an error reaches, and the crash notes that the list and the detail share.
import type { ReactNode } from "react";
import type { Overview } from "../../api.ts";
import { pct, shortDay } from "../../format.ts";
import { tr } from "../../locale.ts";

export const DAY = 86_400_000;

export const STATUS: Record<string, string> = {
  open: tr("Open", "Abierta"),
  regressed: tr("Regressed", "Regresión"),
  resolved: tr("Resolved", "Resuelta"),
  ignored: tr("Ignored", "Ignorada"),
};

export const Failed = ({ error, retry }: { error: string; retry: () => void }) => (
  <div className="error-box" role="alert">
    {error}{" "}
    <button type="button" onClick={retry}>
      {tr("Retry", "Reintentar")}
    </button>
  </div>
);

/** What "active subscriber" and "buyer" mean, with how many events could be matched at all. */
export const WhoCounts = ({ children }: { children?: ReactNode }) => (
  <details className="who-counts">
    <summary>{tr("Who counts as a subscriber", "Quién cuenta como suscriptor")}</summary>
    <p>
      {tr(
        "Active subscribers had a paid subscription when the error happened. Buyers made a production purchase at any time, which does not prove lost revenue. Errors without a user ID cannot be matched to purchases.",
        "Los suscriptores activos tenían una suscripción de pago vigente al producirse el error. Los compradores hicieron alguna compra de producción en cualquier fecha, lo que no demuestra pérdida de ingresos. Los errores sin ID de usuario no se pueden asociar a compras.",
      )}{" "}
      {children}
    </p>
  </details>
);

/** "None since Dec 9", or what share of sessions crashed while they still do. */
export const crashNote = (daily: Overview["daily"]) => {
  const last = daily.findLastIndex((d) => d.crashed > 0);
  if (last === -1) return tr("none in this period", "ninguna en este periodo");
  const next = daily[last + 1];
  // Today is unfinished and one clean day says little.
  if (next && last < daily.length - 2) return tr(`none since ${shortDay(next.day)}`, `ninguna desde el ${shortDay(next.day)}`);
  const sessions = daily.reduce((sum, d) => sum + d.sessions, 0);
  const crashed = daily.reduce((sum, d) => sum + d.crashed, 0);
  return tr(`${pct(crashed / sessions)} of sessions`, `${pct(crashed / sessions)} de las sesiones`);
};
