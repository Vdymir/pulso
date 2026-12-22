import "../styles/setup.css";
import { tr } from "../locale.ts";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api } from "../api.ts";
import { CopyField, useCopy } from "../charts.tsx";
import { DebugFiles } from "../DebugFiles.tsx";
import { IngestLimitCard } from "../IngestLimit.tsx";
import { useAccess } from "../session.tsx";

// ───────── Parts shared by the screens that change settings ─────────

/**
 * A rule written as a sentence with its controls inside: `text` names each one in braces, so every language keeps its
 * own word order. Give each control its own `aria-label`.
 */
export const Sentence = ({ text, parts }: { text: string; parts: Record<string, ReactNode> }) => (
  <p className="set-sentence">
    {text
      .split(/\{(\w+)\}/)
      .map((piece, i) => (i % 2 === 1 ? <Fragment key={i}>{parts[piece]}</Fragment> : <Fragment key={i}>{piece}</Fragment>))}
  </p>
);

/** What the last action did, at the bottom of the window so it is seen from any section. A success leaves on its own. */
export const Outcome = ({ status, error }: { status: string; error?: string | null }) => (
  <div className="set-outcome">
    {error && (
      <div className="error-box" role="alert">
        {error}
      </div>
    )}
    <p role="status">{status}</p>
  </div>
);

/** For a form that opens inside a page: focuses its first field, and gives focus back to what opened it when it closes. */
export const useFormFocus = () => {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const top = form.current?.getBoundingClientRect().top ?? 0;
    if (top < 0 || top > window.innerHeight / 2) form.current?.scrollIntoView({ block: "start" });
    form.current
      ?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")
      ?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected && document.activeElement === document.body) opener.focus();
    };
  }, []);
  return form;
};

// ───────── Screen ─────────

const Snippet = ({ code }: { code: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div style={{ position: "relative" }}>
      <pre>{code}</pre>
      <button type="button" style={{ position: "absolute", top: 8, right: 8 }} onClick={() => copy(code)}>
        {copied === code ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}
      </button>
    </div>
  );
};

export const SettingsTab = ({ app, reloadApp }: TabProps) => {
  const canManage = useAccess().can("manage");
  const [secret, setSecret] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const endpoint = window.location.origin;

  const web = `pnpm add @vdymirlabs/pulso

// pulso.ts — ${tr("create once outside React", "créalo una vez, fuera de React")}
import { createPulso } from "@vdymirlabs/pulso";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${app.publicKey}",
  app: { version: "1.0.0" },
  defaults: { "new-paywall": "control" },
  performance: { instrumentFetch: true },
});

pulso.track("signup_completed", { method: "google" });
pulso.markAppReady();`;

  const expo = `import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Updates from "expo-updates";
import Purchases from "react-native-purchases";
import { createPulso } from "@vdymirlabs/pulso";
import { PulsoErrorBoundary, PulsoProvider, useScreen } from "@vdymirlabs/pulso/react";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${app.publicKey}",
  storage: AsyncStorage,
  appState: AppState, // ${tr("track background sessions", "sesiones al ir a segundo plano")}
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    updateId: Updates.updateId,
    channel: Updates.channel,
  },
});

// ${tr("Use the same ID for Pulso and RevenueCat at sign-in.", "Al iniciar sesión: el MISMO id en Pulso y en RevenueCat cruza ingresos con uso.")}
await Purchases.logIn(user.id);
await pulso.identify(user.id, { plan: "free" });

// ${tr("Link anonymous RevenueCat users by appUserID.", "Usuarios anónimos de RevenueCat: enlaza su appUserID.")}
pulso.linkRevenueCat(await Purchases.getAppUserID());

// ${tr("At the root", "En la raíz")}
<PulsoProvider client={pulso}>
  <PulsoErrorBoundary fallback={<Text>${tr("Something went wrong", "Algo salió mal")}</Text>}>
    <App />
  </PulsoErrorBoundary>
</PulsoProvider>;

// ${tr("On each screen", "En cada pantalla")}
useScreen("Paywall");`;

  const saveSecret = async (value: string | null) => {
    await api(`/api/apps/${app.id}`, { method: "PATCH", body: { rcSigningSecret: value } });
    setSecret("");
    setMsg(
      value
        ? tr("Signing secret saved", "Secreto de firma guardado")
        : tr("Signing secret removed", "Secreto de firma eliminado"),
    );
    reloadApp();
  };
  const rotate = async () => {
    if (
      !confirm(
        tr(
          "Rotate the public key? App versions using the old key will stop sending data.",
          "¿Rotar la clave pública? Las versiones de la app con la clave antigua dejarán de enviar datos.",
        ),
      )
    )
      return;
    await api(`/api/apps/${app.id}/rotate-key`, { method: "POST" });
    reloadApp();
  };

  return (
    <div className="stack">
      <section className="card stack">
        <h2>{tr("Public key", "Clave pública")}</h2>
        <CopyField value={app.publicKey} />
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Embed this key in your app to send data and read flags. Never put the ADMIN_TOKEN, a password or an API token (pat_…) in your app.",
            "Es pública (va dentro de la app) y solo permite enviar datos y leer flags. Nunca pongas en la app el ADMIN_TOKEN, una contraseña ni un token de API (pat_…).",
          )}
        </p>
        {canManage && (
          <div>
            <button className="danger" onClick={rotate}>
              {tr("Rotate key", "Rotar clave")}
            </button>
          </div>
        )}
      </section>
      <IngestLimitCard appId={app.id} />
      <section className="card stack">
        <h2>Web / Node</h2>
        <Snippet code={web} />
      </section>
      <section className="card stack">
        <h2>React Native / Expo</h2>
        <Snippet code={expo} />
      </section>
      <DebugFiles appId={app.id} />
      <section className="card stack">
        <h2>{tr("Connect RevenueCat", "Conectar RevenueCat")}</h2>
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          <li>
            {tr(
              "In RevenueCat, open Project settings → Integrations → Webhooks → Add new configuration.",
              "En RevenueCat: Project settings → Integrations → Webhooks → Add new configuration.",
            )}
          </li>
          <li>
            {tr(
              "Paste the URL and authorization header below. Choose production, sandbox or both.",
              "Pega la URL y el Authorization header de abajo. Elige el entorno (producción y/o sandbox).",
            )}
          </li>
          <li>{tr("Click “Send test event” and check for a 200 response.", "Pulsa «Send test event»: debe responder 200.")}</li>
          <li>
            {tr("In your app, use the same ID in", "En la app, usa el mismo id en")} <code>Purchases.logIn(id)</code>{" "}
            {tr("and", "y")} <code>pulso.identify(id)</code> {tr("(or", "(o")} <code>pulso.linkRevenueCat(appUserID)</code>{" "}
            {tr("for anonymous users).", "para usuarios anónimos).")}
          </li>
        </ol>
        <CopyField label="Webhook URL" value={app.revenueCat.webhookUrl} />
        {app.revenueCat.authorizationHeader ? (
          <CopyField label="Authorization header" value={app.revenueCat.authorizationHeader} />
        ) : (
          <p className="muted small" style={{ margin: 0 }}>
            {tr(
              "Only people who can manage apps see the authorization header. Ask an admin to set up the webhook.",
              "Solo quien puede gestionar apps ve el authorization header. Pide a un administrador que configure el webhook.",
            )}
          </p>
        )}
        <div className="stack" style={{ gap: 4 }}>
          <span className="muted small">
            {tr("HMAC signature (optional):", "Firma HMAC (opcional):")}{" "}
            {app.revenueCat.signingSecretConfigured
              ? tr("configured ✓", "configurada ✓")
              : tr("not configured", "sin configurar")}
          </span>
          {canManage && (
            <div className="row">
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={tr("RevenueCat signing secret", "Signing secret de RevenueCat")}
                aria-label="Signing secret"
              />
              <button disabled={!secret} onClick={() => void saveSecret(secret)}>
                {tr("Save", "Guardar")}
              </button>
              {app.revenueCat.signingSecretConfigured && (
                <button onClick={() => void saveSecret(null)}>{tr("Remove", "Quitar")}</button>
              )}
            </div>
          )}
          {msg && <span className="small">{msg}</span>}
        </div>
      </section>
    </div>
  );
};
