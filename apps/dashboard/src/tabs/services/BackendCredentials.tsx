// What backends send their traces and logs with: create, change, replace and revoke. A secret is shown once.
import { useId, useState } from "react";
import { Confirm, ShownOnce } from "../../access/controls.tsx";
import { api, type BackendCredential, type BackendSecret } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { ago, date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";
import { ChangeForm, CreateForm } from "./credential-forms.tsx";
import { atLeast } from "./log-text.ts";

const Secret = ({ titleId, created, onClose }: { titleId: string; created: BackendSecret; onClose: () => void }) => (
  <ShownOnce
    titleId={titleId}
    title={tr(`Credential “${created.credential.name}”`, `Credencial «${created.credential.name}»`)}
    label={tr("Header for OpenTelemetry", "Cabecera para OpenTelemetry")}
    value={`OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20${created.secret}"`}
    onClose={onClose}
  >
    <p className="muted">
      {tr(
        "Give it to the backend or the Collector, and never to an app or a web page. It only writes what you chose.",
        "Dásela al backend o al Collector, nunca a una app ni a una página web. Solo sirve para escribir lo que elegiste.",
      )}
    </p>
  </ShownOnce>
);

type Open =
  | { kind: "create" }
  | { kind: "change" | "rotate" | "revoke"; credential: BackendCredential }
  | { kind: "secret"; created: BackendSecret };

const usedText = ({ lastUsedAt, previous }: BackendCredential) => (
  <>
    {lastUsedAt === null ? tr("Never", "Nunca") : <span title={date(lastUsedAt)}>{ago(lastUsedAt)}</span>}
    {previous && (
      <div className="sub">
        {tr(
          `The secret before works until ${date(previous.until)}. `,
          `El secreto anterior funciona hasta el ${date(previous.until)}. `,
        )}
        {previous.lastUsedAt === null
          ? tr("Nobody has used it since.", "Nadie lo ha usado desde entonces.")
          : tr(`Last used ${ago(previous.lastUsedAt)}.`, `Último uso: ${ago(previous.lastUsedAt)}.`)}
      </div>
    )}
  </>
);

const writesText = ({ signals, logs }: BackendCredential) => (
  <>
    {signals
      .map((signal) => (signal === "traces" ? tr("Traces", "Trazas") : signal === "logs" ? tr("Logs", "Registros") : signal))
      .join(", ")}
    {logs && signals.includes("logs") && <div className="sub">{atLeast(logs.minLevel)}</div>}
  </>
);

export const BackendCredentials = ({ base, onChange }: { base: string; onChange: () => void }) => {
  const { data, error, reload } = useApi<{ credentials: BackendCredential[] }>(`${base}/backend-credentials`);
  const [open, setOpen] = useState<Open | null>(null);
  const titleId = useId();
  const close = () => setOpen(null);
  const changed = (created: BackendSecret | null) => {
    setOpen(created && { kind: "secret", created });
    reload();
    onChange();
  };
  const pathOf = (c: BackendCredential) => `${base}/backend-credentials/${encodeURIComponent(c.id)}`;

  const dialog = () => {
    if (!open) return null;
    if (open.kind === "create") return <CreateForm titleId={titleId} base={base} onCreated={changed} onClose={close} />;
    if (open.kind === "secret") return <Secret titleId={titleId} created={open.created} onClose={close} />;
    const { credential } = open;
    if (open.kind === "change")
      return (
        <ChangeForm
          titleId={titleId}
          path={pathOf(credential)}
          credential={credential}
          onSaved={() => changed(null)}
          onClose={close}
        />
      );
    return open.kind === "rotate" ? (
      <Confirm
        titleId={titleId}
        title={tr(`Replace the secret of “${credential.name}”?`, `¿Reemplazar el secreto de «${credential.name}»?`)}
        action={tr("Replace", "Reemplazar")}
        onClose={close}
        onConfirm={async () => changed(await api<BackendSecret>(`${pathOf(credential)}/rotation`, { method: "POST", body: {} }))}
      >
        <p>
          {tr(
            "The current one goes on working for 24 hours, so you can change it without losing anything. If somebody else has it, revoke the credential instead.",
            "El actual sigue funcionando 24 horas, para que puedas cambiarlo sin perder nada. Si lo tiene otra persona, revoca la credencial.",
          )}
        </p>
      </Confirm>
    ) : (
      <Confirm
        titleId={titleId}
        title={tr(`Revoke “${credential.name}”?`, `¿Revocar «${credential.name}»?`)}
        action={tr("Revoke", "Revocar")}
        onClose={close}
        onConfirm={async () => {
          await api(pathOf(credential), { method: "DELETE" });
          changed(null);
          document.getElementById("backend-credentials")?.querySelector<HTMLElement>("h2")?.focus();
        }}
      >
        <p>
          {tr(
            "It stops working right away. What it sent stays until it expires.",
            "Deja de funcionar al momento. Lo que envió sigue hasta que caduque.",
          )}
        </p>
      </Confirm>
    );
  };
  const action = (credential: BackendCredential, kind: "change" | "rotate" | "revoke", word: string, label: string) => (
    <button
      type="button"
      className={kind === "revoke" ? "quiet danger" : "quiet"}
      aria-haspopup="dialog"
      aria-label={label}
      onClick={() => setOpen({ kind, credential })}
    >
      {word}
    </button>
  );

  return (
    <Section
      id="backend-credentials"
      title={tr("Credentials of backends", "Credenciales de backends")}
      note={tr("They only write, for this app", "Solo escriben, para esta app")}
      tools={
        data && (
          <button type="button" aria-haspopup="dialog" onClick={() => setOpen({ kind: "create" })}>
            {tr("New credential", "Nueva credencial")}
          </button>
        )
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}{" "}
          <button type="button" onClick={reload}>
            {tr("Retry", "Reintentar")}
          </button>
        </div>
      )}
      {!data && !error && <Loading height={56} />}
      {data?.credentials.length === 0 && (
        <p className="empty">
          {tr(
            "No credentials yet. Create one to receive traces or logs.",
            "Aún no hay credenciales. Crea una para recibir trazas o registros.",
          )}
        </p>
      )}
      {data && data.credentials.length > 0 && (
        <DataTable
          rows={data.credentials}
          columns={[
            {
              key: "name",
              label: tr("Name", "Nombre"),
              render: (c) => (
                <>
                  <strong>{c.name}</strong>
                  <div className="sub">
                    <code>{c.prefix}…</code>
                  </div>
                </>
              ),
            },
            { key: "environment", label: tr("Environment", "Entorno"), render: (c) => c.environment },
            {
              key: "service",
              label: tr("Service", "Servicio"),
              render: (c) => c.service ?? tr("Any", "Cualquiera"),
            },
            { key: "signals", label: tr("Writes", "Escribe"), render: writesText },
            { key: "used", label: tr("Last used", "Último uso"), render: usedText },
            {
              key: "actions",
              label: "",
              render: (c) => (
                <div className="set-row-acts">
                  {action(
                    c,
                    "change",
                    tr("Change", "Cambiar"),
                    tr(`Change what ${c.name} writes`, `Cambiar lo que escribe ${c.name}`),
                  )}
                  {action(
                    c,
                    "rotate",
                    tr("New secret", "Nuevo secreto"),
                    tr(`New secret for ${c.name}`, `Nuevo secreto para ${c.name}`),
                  )}
                  {action(c, "revoke", tr("Revoke", "Revocar"), tr(`Revoke ${c.name}`, `Revocar ${c.name}`))}
                </div>
              ),
            },
          ]}
        />
      )}
      {open && (
        <Dialog labelledBy={titleId} onClose={close}>
          {dialog()}
        </Dialog>
      )}
    </Section>
  );
};
