// API tokens.
import { useId, useState } from "react";
import { api, type ApiToken, type AppInfo, type TokenScope } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { ago, date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { tr } from "../locale.ts";
import { Level } from "../level.tsx";
import { Loading, Section } from "../section.tsx";
import { AppPicker, Confirm, ShownOnce } from "./controls.tsx";
import { appsText, errorText, EXPIRY, focusSection, needsChosenApps, PRESETS, SCOPES } from "./options.ts";

const TokenForm = ({
  titleId,
  apps,
  onSaved,
  onClose,
}: {
  titleId: string;
  apps: AppInfo[];
  onSaved: () => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>(["read"]);
  const [appIds, setAppIds] = useState<string[] | null>(null);
  const [expiry, setExpiry] = useState("90");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ token: ApiToken; secret: string } | null>(null);
  const valid = !!name.trim() && scopes.length > 0 && (appIds === null || appIds.length > 0);
  /** Publishing tokens are always limited to some apps, so choosing that permission leaves "All apps". */
  const choose = (next: TokenScope[]) => {
    setScopes(next);
    if (needsChosenApps(next) && appIds === null) setAppIds([]);
  };

  if (created)
    return (
      <ShownOnce
        titleId={titleId}
        title={tr(`Token “${created.token.name}” created`, `Token «${created.token.name}» creado`)}
        label={tr("API token", "Token de API")}
        value={created.secret}
        onClose={onClose}
      >
        <p className="muted">
          {tr("Send it as a bearer token:", "Envíalo como bearer token:")} <code>Authorization: Bearer pat_…</code>.{" "}
          {tr("It cannot sign in to the dashboard.", "No sirve para entrar al dashboard.")}
        </p>
      </ShownOnce>
    );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      setCreated(
        await api<{ token: ApiToken; secret: string }>("/api/access/tokens", {
          method: "POST",
          body: { name: name.trim(), scopes, appIds, expiresInDays: expiry === "never" ? null : Number(expiry) },
        }),
      );
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  const same = (a: TokenScope[], b: TokenScope[]) => a.length === b.length && a.every((s) => b.includes(s));

  return (
    <form className="stack" onSubmit={submit}>
      <h2 id={titleId}>{tr("Create API token", "Crear token de API")}</h2>
      <div className="set-acts presets" role="group" aria-label={tr("Presets", "Ajustes rápidos")}>
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            aria-pressed={same(scopes, p.scopes)}
            onClick={() => {
              choose(p.scopes);
              if (!name.trim()) setName(p.name);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input
          data-autofocus
          required
          maxLength={80}
          autoComplete="off"
          placeholder={tr("e.g. Claude MCP, GitHub Actions", "p. ej. Claude MCP, GitHub Actions")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <fieldset className="choices">
        <legend>{tr("Permissions", "Permisos")}</legend>
        {SCOPES.map((s) => (
          <label key={s.id} className="choice">
            <input
              type="checkbox"
              checked={scopes.includes(s.id)}
              onChange={(e) => choose(e.target.checked ? [...scopes, s.id] : scopes.filter((x) => x !== s.id))}
            />
            <span>
              {s.label}
              <small>{s.description}</small>
            </span>
          </label>
        ))}
        {scopes.length === 0 && (
          <small className="muted">{tr("Choose at least one permission.", "Elige al menos un permiso.")}</small>
        )}
      </fieldset>
      <AppPicker apps={apps} value={appIds} onChange={setAppIds} chosenOnly={needsChosenApps(scopes)} />
      <label className="field">
        <span>{tr("Expires after", "Caduca tras")}</span>
        <select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          {EXPIRY.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={!valid || busy}>
          {tr("Create token", "Crear token")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

const expires = (t: ApiToken) => {
  if (t.expiresAt === null) return tr("Never", "Nunca");
  if (t.expiresAt <= Date.now()) return <Level level="watch">{tr("Expired", "Caducado")}</Level>;
  return date(t.expiresAt);
};

export const Tokens = ({ apps }: { apps: AppInfo[] }) => {
  const { data, error, loading, reload } = useApi<ApiToken[]>("/api/access/tokens");
  const [dialog, setDialog] = useState<{ kind: "create" } | { kind: "revoke"; token: ApiToken } | null>(null);
  const titleId = useId();
  const close = () => setDialog(null);
  const scopeLabel = (s: TokenScope) => SCOPES.find((x) => x.id === s)?.label ?? s;

  return (
    <Section
      id="tokens"
      label={tr("API tokens", "Tokens de API")}
      className={loading ? "loading" : undefined}
      title={tr("API tokens", "Tokens de API")}
      note={tr(
        "For the MCP server, the CLI and CI. They cannot sign in to the dashboard.",
        "Para el servidor MCP, la CLI y CI. No sirven para entrar al dashboard.",
      )}
      tools={
        <button type="button" aria-haspopup="dialog" onClick={() => setDialog({ kind: "create" })}>
          {tr("Create token", "Crear token")}
        </button>
      }
    >
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && <Loading height={56} />
      ) : data.length === 0 ? (
        <p className="empty">{tr("No API tokens yet.", "Aún no hay tokens de API.")}</p>
      ) : (
        <DataTable
          rows={data}
          columns={[
            {
              key: "name",
              label: tr("Name", "Nombre"),
              render: (t) => (
                <>
                  <strong>{t.name}</strong>
                  <div className="sub">
                    <code>{t.prefix}…</code>
                  </div>
                </>
              ),
            },
            {
              key: "scopes",
              label: tr("Permissions", "Permisos"),
              render: (t) => t.scopes.map(scopeLabel).join(", "),
            },
            { key: "apps", label: "Apps", render: (t) => appsText(t.appIds, apps) },
            { key: "expires", label: tr("Expires", "Caduca"), render: expires },
            {
              key: "used",
              label: tr("Last used", "Último uso"),
              render: (t) => (t.lastUsedAt ? <span title={date(t.lastUsedAt)}>{ago(t.lastUsedAt)}</span> : tr("Never", "Nunca")),
            },
            {
              key: "actions",
              label: "",
              render: (t) => (
                <div className="set-row-acts">
                  <button
                    type="button"
                    className="quiet danger"
                    aria-haspopup="dialog"
                    aria-label={tr(`Revoke ${t.name}`, `Revocar ${t.name}`)}
                    onClick={() => setDialog({ kind: "revoke", token: t })}
                  >
                    {tr("Revoke", "Revocar")}
                  </button>
                </div>
              ),
            },
          ]}
        />
      )}
      {dialog && (
        <Dialog labelledBy={titleId} onClose={close}>
          {dialog.kind === "create" ? (
            <TokenForm titleId={titleId} apps={apps} onSaved={reload} onClose={close} />
          ) : (
            <Confirm
              titleId={titleId}
              title={tr(`Revoke “${dialog.token.name}”?`, `¿Revocar «${dialog.token.name}»?`)}
              action={tr("Revoke", "Revocar")}
              onClose={close}
              onConfirm={async () => {
                await api(`/api/access/tokens/${encodeURIComponent(dialog.token.id)}`, { method: "DELETE" });
                close();
                reload();
                focusSection("tokens");
              }}
            >
              <p>
                {tr(
                  "Anything that uses this token stops working right away. This cannot be undone.",
                  "Todo lo que use este token dejará de funcionar al momento. No se puede deshacer.",
                )}
              </p>
            </Confirm>
          )}
        </Dialog>
      )}
    </Section>
  );
};
