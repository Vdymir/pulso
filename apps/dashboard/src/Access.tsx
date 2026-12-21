import { KeyRound, UserPlus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type ApiToken, type AppInfo, api, type Member, type Role, type TokenScope } from "./api.ts";
import { CopyField, DataTable } from "./charts.tsx";
import { Dialog } from "./Dialog.tsx";
import { ago, date } from "./format.ts";
import { useApi } from "./hooks.ts";
import { inviteLink } from "./Invite.tsx";
import { tr } from "./locale.ts";
import { PageHead } from "./section.tsx";
import { roleLabel, useAccess } from "./session.tsx";

const ROLES: { id: Role; description: string }[] = [
  {
    id: "viewer",
    description: tr(
      "Sees reports for their apps. Cannot change anything.",
      "Ve los informes de sus apps. No puede cambiar nada.",
    ),
  },
  {
    id: "editor",
    description: tr(
      "Also changes flags and the status of issues and feedback, and uploads source maps.",
      "Además cambia flags y el estado de incidencias y feedback, y sube source maps.",
    ),
  },
  {
    id: "admin",
    description: tr(
      "Full control of every app, app settings, members and API tokens.",
      "Control total de todas las apps, sus ajustes, los miembros y los tokens de API.",
    ),
  },
];

const SCOPES: { id: TokenScope; label: string; description: string }[] = [
  {
    id: "read",
    label: tr("Read", "Lectura"),
    description: tr("Read reports, events, errors, revenue and flags.", "Leer informes, eventos, errores, ingresos y flags."),
  },
  {
    id: "write",
    label: tr("Write", "Escritura"),
    description: tr(
      "Change flags and the status of issues and feedback.",
      "Cambiar flags y el estado de incidencias y feedback.",
    ),
  },
  {
    id: "sourcemaps",
    label: "Source maps",
    description: tr("Upload source maps, for example from CI.", "Subir source maps, por ejemplo desde CI."),
  },
  {
    id: "manage",
    label: tr("Manage apps", "Gestionar apps"),
    description: tr(
      "Create, rename and delete apps, rotate keys and erase user data.",
      "Crear, renombrar y eliminar apps, rotar claves y borrar datos de usuarios.",
    ),
  },
];

const PRESETS: { label: string; name: string; scopes: TokenScope[] }[] = [
  { label: tr("MCP (read only)", "MCP (solo lectura)"), name: "MCP", scopes: ["read"] },
  { label: tr("CI source maps", "Source maps en CI"), name: "CI source maps", scopes: ["sourcemaps"] },
];

const EXPIRY: { value: string; label: string }[] = [
  { value: "30", label: tr("30 days", "30 días") },
  { value: "90", label: tr("90 days", "90 días") },
  { value: "365", label: tr("1 year", "1 año") },
  { value: "never", label: tr("Never", "Nunca") },
];

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** "All apps" or the names of the chosen apps. */
const appsText = (appIds: string[] | null, apps: AppInfo[]) => {
  if (appIds === null) return tr("All apps", "Todas las apps");
  if (appIds.length === 0) return tr("No apps", "Ninguna app");
  return appIds.map((id) => apps.find((a) => a.id === id)?.name ?? id).join(", ");
};

/** Chooses every app (null, including apps created later) or a list of them. */
const AppPicker = ({
  apps,
  value,
  onChange,
}: {
  apps: AppInfo[];
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) => {
  const hintId = useId();
  return (
    <fieldset className="choices" aria-describedby={value?.length === 0 ? hintId : undefined}>
      <legend>Apps</legend>
      <label className="choice">
        <input type="checkbox" checked={value === null} onChange={(e) => onChange(e.target.checked ? null : [])} />
        <span>
          {tr("All apps", "Todas las apps")}
          <small>{tr("Includes apps created later.", "Incluye las apps que se creen después.")}</small>
        </span>
      </label>
      {value !== null && (
        <div className="choices-nested">
          {apps.map((a) => (
            <label key={a.id} className="choice">
              <input
                type="checkbox"
                checked={value.includes(a.id)}
                onChange={(e) => onChange(e.target.checked ? [...value, a.id] : value.filter((id) => id !== a.id))}
              />
              <span>{a.name}</span>
            </label>
          ))}
          {value.length === 0 && (
            <small id={hintId} className="muted">
              {tr("Choose at least one app.", "Elige al menos una app.")}
            </small>
          )}
        </div>
      )}
    </fieldset>
  );
};

/** A secret shown right after it is created. Focus moves to its heading because the form that made it is gone. */
const ShownOnce = ({
  titleId,
  title,
  label,
  value,
  children,
  onClose,
}: {
  titleId: string;
  title: string;
  label: string;
  value: string;
  children: ReactNode;
  onClose: () => void;
}) => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <>
      <h2 id={titleId} ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children}
      <CopyField label={label} value={value} />
      <div className="notice">
        {tr(
          "This is the only time it is shown. Copy it now: Pulso keeps only a hash.",
          "Solo se muestra esta vez. Cópialo ahora: Pulso solo guarda un hash.",
        )}
      </div>
      <div className="row">
        <button type="button" className="primary" onClick={onClose}>
          {tr("Done", "Listo")}
        </button>
      </div>
    </>
  );
};

const InviteShown = ({
  titleId,
  member,
  invite,
  onClose,
}: {
  titleId: string;
  member: Member;
  invite: string;
  onClose: () => void;
}) => (
  <ShownOnce
    titleId={titleId}
    title={tr(`Invitation link for ${member.name}`, `Enlace de invitación para ${member.name}`)}
    label={tr("Invitation link", "Enlace de invitación")}
    value={inviteLink(invite)}
    onClose={onClose}
  >
    <p className="muted" style={{ margin: 0 }}>
      {tr(
        `Send this link to ${member.email}. It works once and expires in 7 days. Opening it lets them choose a password.`,
        `Envía este enlace a ${member.email}. Sirve una vez y caduca en 7 días. Al abrirlo podrá elegir su contraseña.`,
      )}
    </p>
  </ShownOnce>
);

/** Invites a member, or edits the name, role and apps of an existing one. */
const MemberForm = ({
  titleId,
  apps,
  member,
  onSaved,
  onClose,
}: {
  titleId: string;
  apps: AppInfo[];
  member?: Member;
  onSaved: () => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState(member?.name ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [role, setRole] = useState<Role>(member?.role ?? "viewer");
  const [appIds, setAppIds] = useState<string[] | null>(member?.appIds ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ member: Member; invite: string } | null>(null);
  const roleName = useId();
  const valid = !!name.trim() && !!email.trim() && (role === "admin" || appIds === null || appIds.length > 0);

  if (created) return <InviteShown titleId={titleId} member={created.member} invite={created.invite} onClose={onClose} />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const access = { name: name.trim(), role, appIds: role === "admin" ? null : appIds };
    try {
      if (member) {
        await api(`/api/access/members/${encodeURIComponent(member.id)}`, { method: "PATCH", body: access });
        onSaved();
        onClose();
      } else {
        setCreated(
          await api<{ member: Member; invite: string }>("/api/access/members", {
            method: "POST",
            body: { ...access, email: email.trim() },
          }),
        );
        onSaved();
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={submit}>
      <h2 id={titleId}>
        {member ? tr(`Edit ${member.name}`, `Editar a ${member.name}`) : tr("Invite member", "Invitar miembro")}
      </h2>
      <label className="field">
        <span>{tr("Name", "Nombre")}</span>
        <input data-autofocus required maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Email</span>
        <input
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          readOnly={!!member}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <fieldset className="choices">
        <legend>{tr("Role", "Rol")}</legend>
        {ROLES.map((r) => (
          <label key={r.id} className="choice">
            <input type="radio" name={roleName} value={r.id} checked={role === r.id} onChange={() => setRole(r.id)} />
            <span>
              {roleLabel(r.id)}
              <small>{r.description}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {role === "admin" ? (
        <p className="muted small" style={{ margin: 0 }}>
          {tr("Admins can open every app.", "Los administradores pueden abrir todas las apps.")}
        </p>
      ) : (
        <AppPicker apps={apps} value={appIds} onChange={setAppIds} />
      )}
      {member && (
        <p className="muted small" style={{ margin: 0 }}>
          {tr(
            "Changing the role or apps signs them out on every device.",
            "Cambiar el rol o las apps cierra su sesión en todos sus dispositivos.",
          )}
        </p>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="primary" disabled={!valid || busy}>
          {member ? tr("Save", "Guardar") : tr("Create invitation", "Crear invitación")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

/** Asks before a destructive action and shows its error in place. */
const Confirm = ({
  titleId,
  title,
  action,
  onConfirm,
  onClose,
  children,
}: {
  titleId: string;
  title: string;
  action: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) => {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <>
      <h2 id={titleId}>{title}</h2>
      {children}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button type="button" className="danger" disabled={busy} onClick={() => void run()}>
          {action}
        </button>
        <button type="button" data-autofocus onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </>
  );
};

const ResetAccess = ({
  titleId,
  member,
  onSaved,
  onClose,
}: {
  titleId: string;
  member: Member;
  onSaved: () => void;
  onClose: () => void;
}) => {
  const [invite, setInvite] = useState<{ member: Member; invite: string } | null>(null);
  if (invite) return <InviteShown titleId={titleId} member={invite.member} invite={invite.invite} onClose={onClose} />;
  return (
    <Confirm
      titleId={titleId}
      title={tr(`Reset access for ${member.name}?`, `¿Restablecer el acceso de ${member.name}?`)}
      action={tr("Reset access", "Restablecer acceso")}
      onClose={onClose}
      onConfirm={async () => {
        setInvite(
          await api<{ member: Member; invite: string }>(`/api/access/members/${encodeURIComponent(member.id)}/invite`, {
            method: "POST",
          }),
        );
        onSaved();
      }}
    >
      <p style={{ margin: 0 }}>
        {tr(
          "Their password stops working and they are signed out on every device. You get a new invitation link to send them so they can choose a new password.",
          "Su contraseña deja de funcionar y se cierra su sesión en todos sus dispositivos. Recibirás un enlace de invitación nuevo para que elija otra contraseña.",
        )}
      </p>
    </Confirm>
  );
};

type MemberDialog = { kind: "invite" } | { kind: "edit" | "reset" | "remove"; member: Member };

const memberStatus = (m: Member) => {
  if (m.status === "active") return <span className="badge">{tr("Active", "Activo")}</span>;
  if (m.inviteExpiresAt && m.inviteExpiresAt > Date.now())
    return (
      <span>
        <span className="badge">{tr("Invited", "Invitado")}</span>{" "}
        <span className="muted small">
          {tr("expires", "caduca")} {date(m.inviteExpiresAt)}
        </span>
      </span>
    );
  return <span className="badge">{tr("Invitation expired", "Invitación caducada")}</span>;
};

const Members = ({ apps, selfId }: { apps: AppInfo[]; selfId: string | null }) => {
  const { data, error, loading, reload } = useApi<Member[]>("/api/access/members");
  const [dialog, setDialog] = useState<MemberDialog | null>(null);
  const titleId = useId();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const close = () => setDialog(null);

  return (
    <section className={`card${loading ? " loading" : ""}`} aria-labelledby={headingId}>
      <div className="card-head">
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {tr("Members", "Miembros")}
        </h2>
        <span className="sub">
          {tr("People who sign in with email and password", "Personas que entran con email y contraseña")}
        </span>
        <span className="spacer" />
        <button type="button" className="primary with-icon" aria-haspopup="dialog" onClick={() => setDialog({ kind: "invite" })}>
          <UserPlus size={16} aria-hidden="true" />
          {tr("Invite member", "Invitar miembro")}
        </button>
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && <div className="empty">{tr("Loading…", "Cargando…")}</div>
      ) : data.length === 0 ? (
        <div className="empty">
          {tr(
            "No members yet. Invite people so they sign in with their own password instead of the admin token.",
            "Aún no hay miembros. Invita a personas para que entren con su propia contraseña en lugar del token de administrador.",
          )}
        </div>
      ) : (
        <DataTable
          rows={data}
          columns={[
            {
              key: "name",
              label: tr("Name", "Nombre"),
              render: (m) => (
                <>
                  <strong>{m.name}</strong> {m.id === selfId && <span className="muted small">{tr("(you)", "(tú)")}</span>}
                </>
              ),
            },
            { key: "email", label: "Email", render: (m) => <span className="nowrap">{m.email}</span> },
            { key: "role", label: tr("Role", "Rol"), render: (m) => <span className="badge">{roleLabel(m.role)}</span> },
            { key: "apps", label: "Apps", render: (m) => appsText(m.role === "admin" ? null : m.appIds, apps) },
            { key: "status", label: tr("Status", "Estado"), render: memberStatus },
            {
              key: "last",
              label: tr("Last sign-in", "Último acceso"),
              render: (m) =>
                m.lastLoginAt ? <span title={date(m.lastLoginAt)}>{ago(m.lastLoginAt)}</span> : tr("Never", "Nunca"),
            },
            {
              key: "actions",
              label: tr("Actions", "Acciones"),
              render: (m) =>
                m.id === selfId ? null : (
                  <div className="row-actions">
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={tr(`Edit ${m.name}`, `Editar a ${m.name}`)}
                      onClick={() => setDialog({ kind: "edit", member: m })}
                    >
                      {tr("Edit", "Editar")}
                    </button>
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={tr(`Reset access for ${m.name}`, `Restablecer acceso de ${m.name}`)}
                      onClick={() => setDialog({ kind: "reset", member: m })}
                    >
                      {tr("Reset access", "Restablecer acceso")}
                    </button>
                    <button
                      type="button"
                      className="danger"
                      aria-haspopup="dialog"
                      aria-label={tr(`Remove ${m.name}`, `Quitar a ${m.name}`)}
                      onClick={() => setDialog({ kind: "remove", member: m })}
                    >
                      {tr("Remove", "Quitar")}
                    </button>
                  </div>
                ),
            },
          ]}
        />
      )}
      {dialog && (
        <Dialog labelledBy={titleId} onClose={close}>
          {dialog.kind === "invite" || dialog.kind === "edit" ? (
            <MemberForm
              titleId={titleId}
              apps={apps}
              {...(dialog.kind === "edit" ? { member: dialog.member } : {})}
              onSaved={reload}
              onClose={close}
            />
          ) : dialog.kind === "reset" ? (
            <ResetAccess titleId={titleId} member={dialog.member} onSaved={reload} onClose={close} />
          ) : (
            <Confirm
              titleId={titleId}
              title={tr(`Remove ${dialog.member.name}?`, `¿Quitar a ${dialog.member.name}?`)}
              action={tr("Remove", "Quitar")}
              onClose={close}
              onConfirm={async () => {
                await api(`/api/access/members/${encodeURIComponent(dialog.member.id)}`, { method: "DELETE" });
                close();
                reload();
                // The row that opened the dialog is gone: keep focus in the section.
                requestAnimationFrame(() => heading.current?.focus());
              }}
            >
              <p style={{ margin: 0 }}>
                {tr(
                  `${dialog.member.email} loses access right away and is signed out on every device.`,
                  `${dialog.member.email} pierde el acceso al momento y se cierra su sesión en todos sus dispositivos.`,
                )}
              </p>
            </Confirm>
          )}
        </Dialog>
      )}
    </section>
  );
};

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

  if (created)
    return (
      <ShownOnce
        titleId={titleId}
        title={tr(`Token “${created.token.name}” created`, `Token «${created.token.name}» creado`)}
        label={tr("API token", "Token de API")}
        value={created.secret}
        onClose={onClose}
      >
        <p className="muted" style={{ margin: 0 }}>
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
      <div className="row presets" role="group" aria-label={tr("Presets", "Ajustes rápidos")}>
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            aria-pressed={same(scopes, p.scopes)}
            onClick={() => {
              setScopes(p.scopes);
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
              onChange={(e) => setScopes(e.target.checked ? [...scopes, s.id] : scopes.filter((x) => x !== s.id))}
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
      <AppPicker apps={apps} value={appIds} onChange={setAppIds} />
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
      <div className="row">
        <button className="primary" disabled={!valid || busy}>
          {tr("Create token", "Crear token")}
        </button>
        <button type="button" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

const expires = (t: ApiToken) => {
  if (t.expiresAt === null) return tr("Never", "Nunca");
  if (t.expiresAt <= Date.now()) return <span className="badge">{tr("Expired", "Caducado")}</span>;
  return date(t.expiresAt);
};

const Tokens = ({ apps }: { apps: AppInfo[] }) => {
  const { data, error, loading, reload } = useApi<ApiToken[]>("/api/access/tokens");
  const [dialog, setDialog] = useState<{ kind: "create" } | { kind: "revoke"; token: ApiToken } | null>(null);
  const titleId = useId();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const close = () => setDialog(null);
  const scopeLabel = (s: TokenScope) => SCOPES.find((x) => x.id === s)?.label ?? s;

  return (
    <section className={`card${loading ? " loading" : ""}`} aria-labelledby={headingId}>
      <div className="card-head">
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {tr("API tokens", "Tokens de API")}
        </h2>
        <span className="sub">
          {tr(
            "For the MCP server, the CLI and CI. They cannot sign in to the dashboard.",
            "Para el servidor MCP, la CLI y CI. No sirven para entrar al dashboard.",
          )}
        </span>
        <span className="spacer" />
        <button type="button" className="primary with-icon" aria-haspopup="dialog" onClick={() => setDialog({ kind: "create" })}>
          <KeyRound size={16} aria-hidden="true" />
          {tr("Create token", "Crear token")}
        </button>
      </div>
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && <div className="empty">{tr("Loading…", "Cargando…")}</div>
      ) : data.length === 0 ? (
        <div className="empty">{tr("No API tokens yet.", "Aún no hay tokens de API.")}</div>
      ) : (
        <DataTable
          rows={data}
          columns={[
            { key: "name", label: tr("Name", "Nombre"), render: (t) => <strong>{t.name}</strong> },
            { key: "prefix", label: "Token", render: (t) => <code className="nowrap">{t.prefix}…</code> },
            {
              key: "scopes",
              label: tr("Permissions", "Permisos"),
              render: (t) => (
                <span className="badges">
                  {t.scopes.map((s) => (
                    <span key={s} className="badge">
                      {scopeLabel(s)}
                    </span>
                  ))}
                </span>
              ),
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
              label: tr("Actions", "Acciones"),
              render: (t) => (
                <button
                  type="button"
                  className="danger"
                  aria-haspopup="dialog"
                  aria-label={tr(`Revoke ${t.name}`, `Revocar ${t.name}`)}
                  onClick={() => setDialog({ kind: "revoke", token: t })}
                >
                  {tr("Revoke", "Revocar")}
                </button>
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
                requestAnimationFrame(() => heading.current?.focus());
              }}
            >
              <p style={{ margin: 0 }}>
                {tr(
                  "Anything that uses this token stops working right away. This cannot be undone.",
                  "Todo lo que use este token dejará de funcionar al momento. No se puede deshacer.",
                )}
              </p>
            </Confirm>
          )}
        </Dialog>
      )}
    </section>
  );
};

/** Members and API tokens. Only principals with the admin permission reach it; the server checks too. */
export const AccessScreen = () => {
  const { can, principal } = useAccess();
  const admin = can("admin");
  const { data: apps } = useApi<AppInfo[]>(admin ? "/api/apps" : null);
  if (!admin)
    return (
      <div className="card empty" role="alert">
        {tr("Only admins can manage access.", "Solo los administradores pueden gestionar el acceso.")}{" "}
        <a href="#/">{tr("Back to the portfolio", "Volver al portafolio")}</a>
      </div>
    );
  return (
    <div className="stack">
      <PageHead title={tr("Access", "Acceso")}>
        <span className="period">{tr("Who can use this dashboard and the API", "Quién puede usar este dashboard y la API")}</span>
      </PageHead>
      <Members apps={apps ?? []} selfId={principal?.kind === "member" ? principal.id : null} />
      <Tokens apps={apps ?? []} />
    </div>
  );
};
