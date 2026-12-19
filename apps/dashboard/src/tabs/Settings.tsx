import { useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api } from "../api.ts";
import { CopyField, useCopy } from "../charts.tsx";

const Snippet = ({ code }: { code: string }) => {
  const { copied, copy } = useCopy();
  return (
    <div style={{ position: "relative" }}>
      <pre>{code}</pre>
      <button type="button" style={{ position: "absolute", top: 8, right: 8 }} onClick={() => copy(code)}>
        {copied === code ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
};

export const SettingsTab = ({ app, reloadApp }: TabProps) => {
  const [secret, setSecret] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const endpoint = window.location.origin;

  const web = `pnpm add @pulso/sdk

// pulso.ts — créalo una vez, fuera de React
import { createPulso } from "@pulso/sdk";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${app.publicKey}",
  app: { version: "1.0.0" },
  defaults: { "new-paywall": false },
  performance: { instrumentFetch: true },
});

pulso.track("signup_completed", { method: "google" });
pulso.markAppReady();`;

  const expo = `import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as Updates from "expo-updates";
import Purchases from "react-native-purchases";
import { createPulso } from "@pulso/sdk";
import { PulsoErrorBoundary, PulsoProvider, useScreen } from "@pulso/sdk/react";

export const pulso = createPulso({
  endpoint: "${endpoint}",
  publicKey: "${app.publicKey}",
  storage: AsyncStorage,
  appState: AppState, // sesiones al ir a segundo plano
  app: {
    version: Application.nativeApplicationVersion,
    buildNumber: Application.nativeBuildVersion,
    updateId: Updates.updateId,
    channel: Updates.channel,
  },
});

// Al iniciar sesión: el MISMO id en Pulso y en RevenueCat cruza ingresos con uso.
await Purchases.logIn(user.id);
await pulso.identify(user.id, { plan: "free" });

// Usuarios anónimos de RevenueCat: enlaza su appUserID.
pulso.linkRevenueCat(await Purchases.getAppUserID());

// En la raíz
<PulsoProvider client={pulso}>
  <PulsoErrorBoundary fallback={<Text>Algo salió mal</Text>}>
    <App />
  </PulsoErrorBoundary>
</PulsoProvider>;

// En cada pantalla
useScreen("Paywall");`;

  const saveSecret = async (value: string | null) => {
    await api(`/api/apps/${app.id}`, { method: "PATCH", body: { rcSigningSecret: value } });
    setSecret("");
    setMsg(value ? "Secreto de firma guardado" : "Secreto de firma eliminado");
    reloadApp();
  };
  const rotate = async () => {
    if (!confirm("¿Rotar la clave pública? Las versiones de la app con la clave antigua dejarán de enviar datos.")) return;
    await api(`/api/apps/${app.id}/rotate-key`, { method: "POST" });
    reloadApp();
  };

  return (
    <div className="stack">
      <section className="card stack">
        <h2>Clave pública</h2>
        <CopyField value={app.publicKey} />
        <p className="muted small" style={{ margin: 0 }}>
          Es pública (va dentro de la app) y solo permite enviar datos y leer flags. El dashboard usa el ADMIN_TOKEN, que nunca va en la app.
        </p>
        <div>
          <button className="danger" onClick={rotate}>
            Rotar clave
          </button>
        </div>
      </section>
      <section className="card stack">
        <h2>Web / Node</h2>
        <Snippet code={web} />
      </section>
      <section className="card stack">
        <h2>React Native / Expo</h2>
        <Snippet code={expo} />
      </section>
      <section className="card stack">
        <h2>Conectar RevenueCat</h2>
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          <li>En RevenueCat: Project settings → Integrations → Webhooks → Add new configuration.</li>
          <li>Pega la URL y el Authorization header de abajo. Elige el entorno (producción y/o sandbox).</li>
          <li>Pulsa «Send test event»: debe responder 200.</li>
          <li>
            En la app, usa el mismo id en <code>Purchases.logIn(id)</code> y <code>pulso.identify(id)</code> (o <code>pulso.linkRevenueCat(appUserID)</code>{" "}
            para usuarios anónimos).
          </li>
        </ol>
        <CopyField label="Webhook URL" value={app.revenueCat.webhookUrl} />
        <CopyField label="Authorization header" value={app.revenueCat.authorizationHeader} />
        <div className="stack" style={{ gap: 4 }}>
          <span className="muted small">
            Firma HMAC (opcional): {app.revenueCat.signingSecretConfigured ? "configurada ✓" : "sin configurar"}
          </span>
          <div className="row">
            <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Signing secret de RevenueCat" aria-label="Signing secret" />
            <button disabled={!secret} onClick={() => void saveSecret(secret)}>
              Guardar
            </button>
            {app.revenueCat.signingSecretConfigured && <button onClick={() => void saveSecret(null)}>Quitar</button>}
          </div>
          {msg && <span className="small">{msg}</span>}
        </div>
      </section>
    </div>
  );
};
