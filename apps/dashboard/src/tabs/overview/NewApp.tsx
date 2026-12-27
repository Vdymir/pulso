// What a new app shows until its first event arrives.
import { useEffect } from "react";
import type { TabProps } from "../../AppView.tsx";
import { useCopy } from "../../charts.tsx";
import { tr } from "../../locale.ts";
import { modulesOf } from "../../modules.ts";
import { Facts, Section } from "../../section.tsx";
import { useAccess } from "../../session.tsx";
import { sdkSubset } from "../settings/installs-js.ts";

const CHECK_EVERY = 10_000;

const Snippet = ({ code }: { code: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div className="snippet">
      <pre>{code}</pre>
      <button type="button" className="quiet" onClick={() => copy(code)}>
        {copied === code ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}
      </button>
    </div>
  );
};

/** Before the first event: how to send it. The page checks on its own and leaves this state when data arrives. */
export const NewApp = ({ app, reload }: { app: TabProps["app"]; reload: () => void }) => {
  const { can } = useAccess();
  const modules = modulesOf(app);
  const errors = modules.includes("errors");
  const purchases = modules.includes("revenue");
  /** Purchases arrive from RevenueCat, so an app with nothing else has no SDK to install. */
  const sdk = modules.some((module) => module !== "revenue");
  const subset = sdkSubset(modules);
  const link = (section: string) => `#/apps/${app.id}/${section}`;
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible") reload();
    };
    const timer = setInterval(check, CHECK_EVERY);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [reload]);
  return (
    <>
      <Section title={tr("Waiting for the first event", "Esperando el primer evento")}>
        <div className="flatline" aria-hidden="true" />
        <ol className="steps">
          {!sdk ? (
            <li>
              <h3>{tr("Connect RevenueCat", "Conecta RevenueCat")}</h3>
              <p>
                {tr(
                  "Its webhook sends the purchases. This app needs no SDK.",
                  "Su webhook envía las compras. Esta app no necesita SDK.",
                )}
              </p>
              <a className="btn" href={link("settings")}>
                {tr("Open the webhook settings", "Abrir los ajustes del webhook")}
              </a>
            </li>
          ) : subset ? (
            <li>
              <h3>{tr("Install the parts this app uses", "Instala las partes que usa esta app")}</h3>
              <Snippet
                code={`npx @vdymirlabs/pulso-cli init --only ${subset.join(",")} --endpoint ${window.location.origin} --key ${app.publicKey}`}
              />
              <p className="muted small">
                {tr(
                  "It installs the JavaScript SDK and writes the client. The code for every platform is in",
                  "Instala el SDK de JavaScript y escribe el cliente. El código de cada plataforma está en",
                )}{" "}
                <a href={link("settings")}>{tr("Settings", "Ajustes")}</a>.
              </p>
            </li>
          ) : (
            <>
              <li>
                <h3>{tr("Install the SDK", "Instala el SDK")}</h3>
                <Snippet code="npx @vdymirlabs/pulso-cli init" />
                <p className="muted small">
                  {tr(
                    "Other platforms: Swift, Kotlin, Flutter, Kotlin Multiplatform",
                    "Otras plataformas: Swift, Kotlin, Flutter, Kotlin Multiplatform",
                  )}
                </p>
              </li>
              <li>
                <h3>{tr("Create the client with this app’s key", "Crea el cliente con la clave de esta app")}</h3>
                <Snippet
                  code={`createPulso({\n  endpoint: "${window.location.origin}",\n  publicKey: "${app.publicKey}",\n});`}
                />
                <p className="muted small">
                  {tr(
                    "The key is public. Never ship an admin or API token.",
                    "La clave es pública. Nunca incluyas un token de administrador o de API.",
                  )}
                </p>
              </li>
            </>
          )}
          <li>
            {errors && !modules.includes("analytics") ? (
              <>
                <h3>{tr("Send a test error", "Envía un error de prueba")}</h3>
                <Snippet code={'pulso.captureException(new Error("Hello from Pulso"));'} />
                <p className="muted small">
                  {tr(
                    "An app with only errors sends nothing until something fails, so this proves it works.",
                    "Una app con solo errores no envía nada hasta que algo falla, así que esto prueba que funciona.",
                  )}
                </p>
              </>
            ) : (
              <h3>{tr("Open your app", "Abre tu app")}</h3>
            )}
            <p>
              {tr(
                "This page checks for new data every 10 seconds and fills in on its own.",
                "Esta página busca datos nuevos cada 10 segundos y se completa sola.",
              )}
            </p>
            <p className="muted small">
              {tr(
                "Nothing after a minute? SDK health shows what the server received.",
                "¿Nada después de un minuto? Salud del SDK muestra lo que ha recibido el servidor.",
              )}
            </p>
            <a className="btn" href={link("sdk-health")}>
              {tr("Open SDK health", "Abrir Salud del SDK")}
            </a>
          </li>
        </ol>
      </Section>
      <Section title={tr("Then, when you need them", "Después, cuando lo necesites")}>
        <Facts
          items={[
            ...(purchases && sdk
              ? [
                  {
                    label: tr("Revenue", "Ingresos"),
                    value: <a href={link("settings")}>{tr("Connect RevenueCat", "Conectar RevenueCat")}</a>,
                  },
                ]
              : []),
            ...(errors
              ? [
                  {
                    label: tr("Readable stack traces", "Trazas legibles"),
                    value: <a href={link("settings")}>{tr("Upload debug files", "Subir archivos de depuración")}</a>,
                  },
                ]
              : []),
            {
              label: tr("A daily summary", "Un resumen diario"),
              value: <a href={link("alerts")}>{tr("Create a digest", "Crear un resumen")}</a>,
            },
            ...(can("admin")
              ? [{ label: tr("Your team", "Tu equipo"), value: <a href="#/access">{tr("Invite people", "Invitar a gente")}</a> }]
              : []),
          ]}
        />
      </Section>
    </>
  );
};
