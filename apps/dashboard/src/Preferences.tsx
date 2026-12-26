import "./styles/preferences.css";
import { Check } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { AppInfo } from "./api.ts";
import { slot } from "./charts.tsx";
import { useApi } from "./hooks.ts";
import { Language } from "./Language.tsx";
import { locale, tr } from "./locale.ts";
import { type Choice, clock, setStartPage, startPage, THEMES, usePreference } from "./preferences.ts";
import { PageHead, Section } from "./section.tsx";

const THEME_NAMES: Record<Choice<"theme">, string> = {
  pulso: "Pulso",
  ocean: tr("Ocean", "Océano"),
  ember: tr("Ember", "Brasa"),
  iris: "Iris",
  graphite: tr("Graphite", "Grafito"),
};

/** One preference: its name and a hint on the left, its control on the right. */
const Row = ({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) => {
  const id = useId();
  return (
    <div className="pref" role="group" aria-labelledby={id} aria-describedby={hint ? `${id}-hint` : undefined}>
      <div>
        <h3 id={id}>{name}</h3>
        {hint && <p id={`${id}-hint`}>{hint}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
};

const Options = <T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) => (
  <div className="seg">
    {options.map(([id, label]) => (
      <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
        {label}
      </button>
    ))}
  </div>
);

/** The dashboard in small. `data-theme` gives this element the colors of that theme, in the mode of the page. */
const Miniature = ({ theme }: { theme: Choice<"theme"> }) => (
  <svg data-theme={theme} viewBox="0 0 160 96" aria-hidden="true">
    <rect width="160" height="96" fill="var(--sheet)" />
    <rect width="42" height="96" fill="var(--rail)" />
    <path d="M42.5 0v96" stroke="var(--rule)" />
    <rect x="8" y="10" width="20" height="4" rx="1" fill="var(--ink)" />
    <path d="M8 28h22M8 38h16M8 48h20M8 58h14" stroke="var(--ink-3)" strokeWidth="2" />
    <rect x="52" y="9" width="34" height="5" rx="1" fill="var(--ink)" />
    <rect x="130" y="7" width="20" height="9" rx="2" fill="var(--accent)" />
    <path d="M52 24.5h98" stroke="var(--ink)" />
    <path d="M52 44.5h98M52 60.5h98M52 76.5h98" stroke="var(--grid)" />
    <path d="m52 70 14-5 14 3 14-9 14 2 14-8 14 3 14-6" fill="none" stroke="var(--ghost)" strokeDasharray="2 2" />
    <path d="m52 66 14-9 14 5 14-14 14 5 14-13 14 4 14-9" fill="none" stroke="var(--trace)" strokeWidth="2" />
    <path d="M52 86h30M92 86h18" stroke="var(--ink-2)" strokeWidth="2" />
  </svg>
);

const Themes = () => {
  const [theme, setTheme] = usePreference("theme");
  const name = useId();
  return (
    <div className="themes">
      {THEMES.map((id) => (
        <label key={id}>
          <input type="radio" className="visually-hidden" name={name} checked={theme === id} onChange={() => setTheme(id)} />
          <Miniature theme={id} />
          <span>
            {THEME_NAMES[id]}
            {theme === id && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}
          </span>
        </label>
      ))}
    </div>
  );
};

/** The colors that tell the lines of one chart apart, in order. */
const SeriesColors = () => (
  <span className="series-colors" aria-hidden="true">
    {Array.from({ length: 8 }, (_, i) => (
      <i key={i} style={{ background: slot(i) }} />
    ))}
  </span>
);

const StartPage = () => {
  const [start, setStart] = useState(startPage);
  const { data } = useApi<AppInfo[]>("/api/apps");
  const apps = Array.isArray(data) ? data : [];
  const missing = start.startsWith("app:") && !apps.some((app) => `app:${app.id}` === start);
  return (
    <select
      aria-label={tr("Start page", "Página de inicio")}
      value={start}
      onChange={(e) => {
        setStartPage(e.target.value);
        setStart(e.target.value);
      }}
    >
      <option value="portfolio">{tr("Portfolio", "Portafolio")}</option>
      <option value="last">{tr("Last app you opened", "Última app que abriste")}</option>
      {missing && <option value={start}>{data ? tr("App not available", "App no disponible") : "…"}</option>}
      {apps.length > 0 && (
        <optgroup label={tr("Always the same app", "Siempre la misma app")}>
          {apps.map((app) => (
            <option key={app.id} value={`app:${app.id}`}>
              {app.name}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
};

/** Preferences of this browser, open to everyone who can sign in. The settings of an app are in its own Settings section. */
export const PreferencesScreen = () => {
  const [mode, setMode] = usePreference("mode");
  const [density, setDensity] = usePreference("density");
  const [series, setSeries] = usePreference("series");
  const [motion, setMotion] = usePreference("motion");
  const [hours, setHours] = usePreference("hours");
  const [period, setPeriod] = usePreference("period");
  const days = tr("days", "días");
  const example = new Date(2000, 0, 1, 15).toLocaleTimeString(locale, { timeStyle: "short", ...clock() });
  return (
    <div className="stack">
      <PageHead title={tr("Preferences", "Preferencias")}>
        <span className="period">{tr("Saved in this browser, only for you", "Se guardan en este navegador, solo para ti")}</span>
      </PageHead>
      <Section title={tr("Appearance", "Apariencia")}>
        <Row name={tr("Mode", "Modo")} hint={tr("System follows your device.", "Sistema sigue a tu dispositivo.")}>
          <Options
            value={mode}
            options={[
              ["system", tr("System", "Sistema")],
              ["light", tr("Light", "Claro")],
              ["dark", tr("Dark", "Oscuro")],
            ]}
            onChange={setMode}
          />
        </Row>
        <Row
          name={tr("Theme", "Tema")}
          hint={tr(
            "Red and amber stay the same in every theme: they always mean that something needs attention.",
            "El rojo y el ámbar no cambian con el tema: siempre indican que algo requiere atención.",
          )}
        >
          <Themes />
        </Row>
        <Row
          name={tr("Density", "Densidad")}
          hint={tr(
            "Compact fits more rows on wide windows. Text keeps its size.",
            "La compacta muestra más filas en ventanas anchas. El texto no cambia de tamaño.",
          )}
        >
          <Options
            value={density}
            options={[
              ["comfortable", tr("Comfortable", "Cómoda")],
              ["compact", tr("Compact", "Compacta")],
            ]}
            onChange={setDensity}
          />
        </Row>
        <Row
          name={tr("Chart colors", "Colores de los gráficos")}
          hint={tr(
            "The second set stays distinct with any type of color blindness.",
            "El segundo grupo se distingue con cualquier tipo de daltonismo.",
          )}
        >
          <Options
            value={series}
            options={[
              ["standard", tr("Standard", "Normales")],
              ["distinct", tr("For color blindness", "Para daltonismo")],
            ]}
            onChange={setSeries}
          />
          <SeriesColors />
        </Row>
        <Row
          name={tr("Motion", "Movimiento")}
          hint={tr(
            "Reduced removes the short color fades of buttons and links.",
            "Reducido quita las breves transiciones de color de botones y enlaces.",
          )}
        >
          <Options
            value={motion}
            options={[
              ["system", tr("System", "Sistema")],
              ["reduced", tr("Reduced", "Reducido")],
            ]}
            onChange={setMotion}
          />
        </Row>
      </Section>
      <Section title={tr("Language and time", "Idioma y hora")}>
        <Row
          name={tr("Language", "Idioma")}
          hint={tr(
            "Event names and app data are never translated.",
            "Los nombres de eventos y los datos de las apps no se traducen.",
          )}
        >
          <Language />
        </Row>
        <Row name={tr("Hour format", "Formato de hora")} hint={tr(`For example: ${example}`, `Por ejemplo: ${example}`)}>
          <Options
            value={hours}
            options={[
              ["auto", tr("Automatic", "Automático")],
              ["12", tr("12 hours", "12 horas")],
              ["24", tr("24 hours", "24 horas")],
            ]}
            onChange={setHours}
          />
        </Row>
      </Section>
      <Section title={tr("When you open Pulso", "Al abrir Pulso")}>
        <Row
          name={tr("Start page", "Página de inicio")}
          hint={tr("A link to another page still opens that page.", "Un enlace a otra página sigue abriendo esa página.")}
        >
          <StartPage />
        </Row>
        <Row
          name={tr("Default period", "Período por defecto")}
          hint={tr(
            "You can still change it on each page. A fixed one comes back when you open or reload Pulso.",
            "Puedes cambiarlo en cada página. Uno fijo vuelve cuando abres o recargas Pulso.",
          )}
        >
          <Options
            value={period}
            options={[
              ["last", tr("Last used", "Último usado")],
              ["7", `7 ${days}`],
              ["30", `30 ${days}`],
              ["90", `90 ${days}`],
            ]}
            onChange={setPeriod}
          />
        </Row>
      </Section>
    </div>
  );
};
