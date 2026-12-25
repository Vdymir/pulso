// The Security Center checks, worst first.
import type { CheckLevel, SecurityCheck, SecurityReport } from "../api.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { LevelIcon, levelOf } from "../level.tsx";
import { Loading, Section } from "../section.tsx";
import { CheckAgain, checkedAt, CheckItem } from "../System.tsx";
import { adviceFor } from "./advice.ts";
import { count, fullDate, list } from "./text.ts";

const ExternalHint = () => <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en otra pestaña)")}</span>;

const Recommendation = ({ check }: { check: SecurityCheck }) => {
  const advice = adviceFor(check);
  const apps = check.apps ?? [];
  const section =
    advice.appSection === "privacy"
      ? tr("Privacy", "Privacidad")
      : advice.appSection === "settings"
        ? tr("Settings", "Ajustes")
        : null;
  return (
    <CheckItem check={check} title={advice.title}>
      <p>{advice.why}</p>
      <p>
        <strong>{tr("How to fix it:", "Cómo resolverlo:")}</strong> {advice.fix}
      </p>
      {apps.length > 0 && (
        <ul className="set-check-apps" aria-label={tr("Apps to fix", "Apps que corregir")}>
          {apps.map((a) => (
            <li key={a.id}>
              <a
                href={`#/apps/${encodeURIComponent(a.id)}/${advice.appSection ?? "overview"}`}
                aria-label={section ? `${a.name}: ${section}` : undefined}
              >
                {a.name}
              </a>
            </li>
          ))}
        </ul>
      )}
      {advice.link && (
        <p>
          <a href={advice.link.href} {...(advice.link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
            {advice.link.label}
            {advice.link.external && <ExternalHint />}
          </a>
        </p>
      )}
    </CheckItem>
  );
};

/** Worst first. The server already sends them so, but the order is part of what the page says. */
const WORST: CheckLevel[] = ["risk", "warn", "info"];

const summaryOf = (checks: SecurityCheck[]) => {
  const n = (level: CheckLevel) => checks.filter((c) => levelOf(c) === level).length;
  const parts = [
    n("risk") && count(n("risk"), ["risk", "risks"], ["riesgo", "riesgos"]),
    n("warn") && count(n("warn"), ["warning", "warnings"], ["aviso", "avisos"]),
    n("info") && count(n("info"), ["note", "notes"], ["nota", "notas"]),
  ].filter((p): p is string => !!p);
  const passed = count(n("ok"), ["check passed", "checks passed"], ["comprobación superada", "comprobaciones superadas"]);
  if (!parts.length) return tr(`Nothing to fix: ${passed}.`, `Nada que corregir: ${passed}.`);
  return `${list(parts)}. ${passed}.`;
};

export const Recommendations = () => {
  const { data, error, loading, reload } = useApi<SecurityReport>("/api/security");
  const open = WORST.flatMap((level) => data?.checks.filter((c) => levelOf(c) === level) ?? []);
  const passed = data?.checks.filter((c) => levelOf(c) === "ok") ?? [];
  return (
    <Section
      id="security-checks"
      title={tr("Recommendations", "Recomendaciones")}
      note={checkedAt(loading, data ? fullDate(data.checkedAt) : null)}
      tools={<CheckAgain loading={loading} reload={reload} />}
    >
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <Loading height={96} />}
      {data && (
        <div className={loading ? "loading" : undefined}>
          <p>{summaryOf(data.checks)}</p>
          {open.length > 0 && (
            <ul className="set-checks">
              {open.map((c) => (
                <li key={c.id}>
                  <Recommendation check={c} />
                </li>
              ))}
            </ul>
          )}
          {passed.length > 0 && (
            <details className="set-passing">
              <summary>{tr(`Passing checks (${passed.length})`, `Comprobaciones superadas (${passed.length})`)}</summary>
              <ul>
                {passed.map((c) => (
                  <li key={c.id}>
                    <LevelIcon level="ok" />
                    {adviceFor(c).passed}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Section>
  );
};
