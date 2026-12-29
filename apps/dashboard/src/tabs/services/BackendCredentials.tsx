// What backends send their traces with: create, replace and revoke. A secret is shown once.
import { type FormEvent, useId, useState } from "react";
import { Confirm, ShownOnce } from "../../access/controls.tsx";
import { errorText } from "../../access/options.ts";
import { api, type BackendCredential, type BackendSecret } from "../../api.ts";
import { DataTable } from "../../charts.tsx";
import { Dialog } from "../../Dialog.tsx";
import { ago, date } from "../../format.ts";
import { useApi } from "../../hooks.ts";
import { tr } from "../../locale.ts";
import { Loading, Section } from "../../section.tsx";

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
        "Give it to the backend or the Collector, and never to an app or a web page. It only writes traces.",
        "Dásela al backend o al Collector, nunca a una app ni a una página web. Solo sirve para escribir trazas.",
      )}
    </p>
  </ShownOnce>
);

const CreateForm = ({
  titleId,
  base,
  onCreated,
  onClose,
}: {
  titleId: string;
  base: string;
  onCreated: (created: BackendSecret) => void;
  onClose: () => void;
}) => {
  const [form, setForm] = useState({ name: "", environment: "production", service: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const body = { name: form.name.trim(), environment: form.environment.trim(), service: form.service.trim() || null };
    try {
      onCreated(await api<BackendSecret>(`${base}/backend-credentials`, { method: "POST", body }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  const input = (key: keyof typeof form, required: boolean) => ({
    required,
    maxLength: 80,
    autoComplete: "off",
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h2 id={titleId}>{tr("New backend credential", "Nueva credencial de backend")}</h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input data-autofocus placeholder={tr("e.g. Collector", "p. ej. Collector")} {...input("name", true)} />
      </label>
      <label className="field">
        <span>{tr("Environment", "Entorno")}</span>
        <input {...input("environment", true)} />
        <small>{tr("Spans that say another one are not stored.", "No se guardan los spans que digan otro.")}</small>
      </label>
      <label className="field">
        <span>{tr("Service (optional)", "Servicio (opcional)")}</span>
        <input {...input("service", false)} />
        <small>
          {tr(
            "The service.name of the backend. Leave it empty for a Collector that sends several.",
            "El service.name del backend. Déjalo vacío para un Collector que envía varios.",
          )}
        </small>
      </label>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={busy || !form.name.trim() || !form.environment.trim()}>
          {tr("Create", "Crear")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

type Open =
  { kind: "create" } | { kind: "rotate" | "revoke"; credential: BackendCredential } | { kind: "secret"; created: BackendSecret };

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
            "The current one goes on working for 24 hours, so you can change it without losing traces. If somebody else has it, revoke the credential instead.",
            "El actual sigue funcionando 24 horas, para que puedas cambiarlo sin perder trazas. Si lo tiene otra persona, revoca la credencial.",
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
            "It stops working right away. The traces that it sent stay until they expire.",
            "Deja de funcionar al momento. Las trazas que envió siguen hasta que caduquen.",
          )}
        </p>
      </Confirm>
    );
  };
  const action = (credential: BackendCredential, kind: "rotate" | "revoke", word: string, label: string) => (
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
      note={tr("They only write traces, for this app", "Solo escriben trazas, para esta app")}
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
          {tr("No credentials yet. Create one to receive traces.", "Aún no hay credenciales. Crea una para recibir trazas.")}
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
            { key: "used", label: tr("Last used", "Último uso"), render: usedText },
            {
              key: "actions",
              label: "",
              render: (c) => (
                <div className="set-row-acts">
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
