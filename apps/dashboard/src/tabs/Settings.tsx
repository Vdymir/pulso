import "../styles/setup.css";
import { tr } from "../locale.ts";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { TabProps } from "../AppView.tsx";
import { api } from "../api.ts";
import { CopyField, useCopy } from "../charts.tsx";
import { DebugFiles } from "../DebugFiles.tsx";
import { DeleteApp } from "../DeleteApp.tsx";
import { Dialog } from "../Dialog.tsx";
import { IngestLimitCard } from "../IngestLimit.tsx";
import { JumpLinks, Section, Tabs } from "../section.tsx";
import { modulesOf } from "../modules.ts";
import { ModulesCard } from "../Modules.tsx";
import { useAccess } from "../session.tsx";
import { installs, type Sdk } from "./settings/installs.ts";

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

/** A setting: its name and help at the left, and what you can do at the right. */
export const Setting = ({
  id,
  title,
  help,
  label,
  children,
}: {
  id: string;
  title: string;
  help?: ReactNode;
  /** Makes it a landmark with this name. */
  label?: string;
  children: ReactNode;
}) => (
  <Section className="set-setting" id={id} title={title} note={help} label={label}>
    <div className="set-body">{children}</div>
  </Section>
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
    // A form that can only be read has nothing but its close button.
    const first = ["input:not(:disabled), select:not(:disabled), textarea:not(:disabled)", "button:not(:disabled)"]
      .map((selector) => form.current?.querySelector<HTMLElement>(selector))
      .find(Boolean);
    first?.focus({ preventScroll: true });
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
    <div className="snippet">
      <pre>{code}</pre>
      <button type="button" className="quiet" onClick={() => copy(code)}>
        {copied === code ? tr("Copied", "Copiado") : tr("Copy", "Copiar")}
      </button>
    </div>
  );
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const Install = ({ app }: Pick<TabProps, "app">) => {
  const sdks = installs(window.location.origin, app.publicKey, modulesOf(app));
  const [open, setOpen] = useState("web");
  const sdk = sdks.find((s) => s.id === open) as Sdk;
  return (
    <Setting
      id="install"
      title={tr("Install", "Instalación")}
      help={tr(
        "One protocol and five SDKs: JavaScript, Swift, Kotlin, Flutter and Kotlin Multiplatform. This app’s key is already in the code.",
        "Un protocolo y cinco SDK: JavaScript, Swift, Kotlin, Flutter y Kotlin Multiplatform. El código ya lleva la clave de esta app.",
      )}
    >
      <Tabs label={tr("Platform", "Plataforma")} current={open} items={sdks} onSelect={setOpen}>
        <p className="sub set-how">{sdk.how}</p>
        <Snippet code={sdk.code} />
      </Tabs>
    </Setting>
  );
};

const PublicKey = ({ app, reloadApp }: Pick<TabProps, "app" | "reloadApp">) => {
  const canManage = useAccess().can("manage");
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const rotate = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/apps/${app.id}/rotate-key`, { method: "POST" });
      setRotating(false);
      reloadApp();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Setting
      id="key"
      title={tr("Public key", "Clave pública")}
      help={tr(
        "Embed this key in your app to send data and read flags. Never put the ADMIN_TOKEN, a password or an API token (pat_…) in your app.",
        "Va dentro de la app y solo permite enviar datos y leer flags. Nunca pongas en la app el ADMIN_TOKEN, una contraseña ni un token de API (pat_…).",
      )}
    >
      <CopyField value={app.publicKey} />
      {canManage && (
        <div>
          <button type="button" className="danger" onClick={() => setRotating(true)}>
            {tr("Rotate key", "Rotar clave")}
          </button>
        </div>
      )}
      {rotating && (
        <Dialog
          labelledBy={titleId}
          onClose={() => {
            if (!busy) setRotating(false);
          }}
        >
          <h2 id={titleId}>{tr("Rotate the public key?", "¿Rotar la clave pública?")}</h2>
          <p>
            {tr(
              "App versions using the old key will stop sending data.",
              "Las versiones de la app con la clave antigua dejarán de enviar datos.",
            )}
          </p>
          {error && (
            <div className="error-box" role="alert">
              {error}
            </div>
          )}
          <div className="set-acts">
            <button type="button" className="danger" disabled={busy} onClick={() => void rotate()}>
              {busy ? tr("Rotating…", "Rotando…") : tr("Rotate key", "Rotar clave")}
            </button>
            <button type="button" data-autofocus disabled={busy} onClick={() => setRotating(false)}>
              {tr("Cancel", "Cancelar")}
            </button>
          </div>
        </Dialog>
      )}
    </Setting>
  );
};

const RevenueCat = ({ app, reloadApp }: Pick<TabProps, "app" | "reloadApp">) => {
  const canManage = useAccess().can("manage");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { webhookUrl, authorizationHeader, signingSecretConfigured } = app.revenueCat;
  const save = async (value: string | null) => {
    setBusy(true);
    setError(null);
    setDone("");
    try {
      await api(`/api/apps/${app.id}`, { method: "PATCH", body: { rcSigningSecret: value } });
      setSecret("");
      setDone(
        value
          ? tr("Signing secret saved", "Secreto de firma guardado")
          : tr("Signing secret removed", "Secreto de firma quitado"),
      );
      reloadApp();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Setting
      id="revenuecat"
      title={tr("Connect RevenueCat", "Conectar RevenueCat")}
      help={tr(
        "Purchases arrive through a webhook, so revenue shows up next to usage and crashes.",
        "Las compras llegan por un webhook, y así ves los ingresos junto al uso y los fallos.",
      )}
    >
      <ol className="set-steps">
        <li>
          {tr(
            "In RevenueCat, open Project settings → Integrations → Webhooks → Add new configuration.",
            "En RevenueCat: Project settings → Integrations → Webhooks → Add new configuration.",
          )}
        </li>
        <li>
          {tr(
            "Paste the URL and authorization header below. Choose production, sandbox or both.",
            "Pega la URL y el Authorization header de abajo. Elige el entorno (producción, sandbox o ambos).",
          )}
        </li>
        <li>{tr("Click “Send test event” and check for a 200 response.", "Pulsa «Send test event»: debe responder 200.")}</li>
        <li>
          {tr("In your app, use the same ID in", "En la app, usa el mismo id en")} <code>Purchases.logIn(id)</code>{" "}
          {tr("and", "y")} <code>pulso.identify(id)</code> {tr("(or", "(o")} <code>pulso.linkRevenueCat(appUserID)</code>{" "}
          {tr("for anonymous users).", "para usuarios anónimos).")}
        </li>
      </ol>
      <CopyField label="Webhook URL" value={webhookUrl} />
      {authorizationHeader ? (
        <CopyField label="Authorization header" value={authorizationHeader} />
      ) : (
        <p className="muted small">
          {tr(
            "Only people who can manage apps see the authorization header. Ask an admin to set up the webhook.",
            "Solo quien puede gestionar apps ve el authorization header. Pide a un administrador que configure el webhook.",
          )}
        </p>
      )}
      <form
        className="set-fields set-tight"
        onSubmit={(e) => {
          e.preventDefault();
          if (secret && !busy) void save(secret);
        }}
      >
        <p>
          {tr("HMAC signature (optional):", "Firma HMAC (opcional):")}{" "}
          <strong>{signingSecretConfigured ? tr("configured", "configurada") : tr("not configured", "sin configurar")}</strong>
        </p>
        {canManage && (
          <>
            <label className="field set-wide">
              <span>{tr("Signing secret", "Secreto de firma")}</span>
              <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
              <small>
                {tr(
                  "With it, Pulso checks that each webhook comes from RevenueCat. It is never shown again.",
                  "Con él, Pulso comprueba que cada webhook viene de RevenueCat. No vuelve a mostrarse.",
                )}
              </small>
            </label>
            <div className="set-acts">
              <button disabled={!secret || busy}>{tr("Save secret", "Guardar secreto")}</button>
              {signingSecretConfigured && (
                <button type="button" className="quiet" disabled={busy} onClick={() => void save(null)}>
                  {tr("Remove secret", "Quitar secreto")}
                </button>
              )}
            </div>
          </>
        )}
        {error && (
          <div className="error-box" role="alert">
            {error}
          </div>
        )}
        <p className="small" aria-live="polite">
          {done}
        </p>
      </form>
    </Setting>
  );
};

export const SettingsTab = ({ app, reloadApp }: TabProps) => {
  const canManage = useAccess().can("manage");
  const modules = modulesOf(app);
  const errors = modules.includes("errors"),
    revenue = modules.includes("revenue"),
    // Purchases arrive through a webhook, so an app with only them has nothing to install.
    sdk = modules.some((m) => m !== "revenue");
  return (
    <div className="stack">
      <JumpLinks
        items={[
          { id: "key", label: tr("Public key", "Clave pública") },
          { id: "modules", label: tr("Modules", "Módulos") },
          ...(sdk ? [{ id: "install", label: tr("Install", "Instalación") }] : []),
          ...(revenue ? [{ id: "revenuecat", label: "RevenueCat" }] : []),
          ...(errors ? [{ id: "debug-files", label: tr("Native debug files", "Archivos de depuración nativos") }] : []),
          { id: "limit", label: tr("Ingest limit", "Límite de ingesta") },
          ...(canManage ? [{ id: "delete", label: tr("Delete app", "Eliminar app") }] : []),
        ]}
      />
      <PublicKey app={app} reloadApp={reloadApp} />
      <ModulesCard app={app} reloadApp={reloadApp} />
      {sdk && <Install app={app} />}
      {revenue && <RevenueCat app={app} reloadApp={reloadApp} />}
      {errors && <DebugFiles appId={app.id} />}
      <IngestLimitCard appId={app.id} />
      {canManage && <DeleteApp app={app} />}
    </div>
  );
};
