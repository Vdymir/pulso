// Members, their roles and invitations.
import { useId, useState } from "react";
import { api, type AppInfo, type Member, type Role } from "../api.ts";
import { DataTable } from "../charts.tsx";
import { Dialog } from "../Dialog.tsx";
import { ago, date } from "../format.ts";
import { useApi } from "../hooks.ts";
import { inviteLink } from "../Invite.tsx";
import { tr } from "../locale.ts";
import { Level } from "../level.tsx";
import { Loading, Section } from "../section.tsx";
import { roleLabel } from "../session.tsx";
import { AppPicker, Confirm, ShownOnce } from "./controls.tsx";
import { appsText, errorText, focusSection, ROLES } from "./options.ts";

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
    <p className="muted">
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
        <p className="sub">{tr("Admins can open every app.", "Los administradores pueden abrir todas las apps.")}</p>
      ) : (
        <AppPicker apps={apps} value={appIds} onChange={setAppIds} />
      )}
      {member && (
        <p className="sub">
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
      <div className="set-acts">
        <button className="primary" disabled={!valid || busy}>
          {member ? tr("Save", "Guardar") : tr("Create invitation", "Crear invitación")}
        </button>
        <button type="button" className="quiet" onClick={onClose}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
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
      <p>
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
  if (m.status === "active") return tr("Active", "Activo");
  if (m.inviteExpiresAt && m.inviteExpiresAt > Date.now())
    return (
      <>
        {tr("Invited", "Invitado")}
        <div className="sub">
          {tr("expires", "caduca")} {date(m.inviteExpiresAt)}
        </div>
      </>
    );
  return <Level level="watch">{tr("Invitation expired", "Invitación caducada")}</Level>;
};

export const Members = ({ apps, selfId }: { apps: AppInfo[]; selfId: string | null }) => {
  const { data, error, loading, reload } = useApi<Member[]>("/api/access/members");
  const [dialog, setDialog] = useState<MemberDialog | null>(null);
  const titleId = useId();
  const close = () => setDialog(null);

  return (
    <Section
      id="members"
      label={tr("Members", "Miembros")}
      className={loading ? "loading" : undefined}
      title={tr("Members", "Miembros")}
      note={tr("People who sign in with email and password", "Personas que entran con email y contraseña")}
      tools={
        <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setDialog({ kind: "invite" })}>
          {tr("Invite member", "Invitar miembro")}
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
        <div className="set-empty">
          <h3>{tr("No members yet", "Aún no hay miembros")}</h3>
          <p>
            {tr(
              "Invite people so they sign in with their own password instead of the admin token.",
              "Invita a personas para que entren con su propia contraseña en lugar del token de administrador.",
            )}
          </p>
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
                  <strong>{m.name}</strong> {m.id === selfId && <span className="muted">{tr("(you)", "(tú)")}</span>}
                  <div className="sub">{m.email}</div>
                </>
              ),
            },
            { key: "role", label: tr("Role", "Rol"), render: (m) => roleLabel(m.role) },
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
              label: "",
              render: (m) =>
                m.id === selfId ? null : (
                  <div className="set-row-acts">
                    <button
                      type="button"
                      className="quiet"
                      aria-haspopup="dialog"
                      aria-label={tr(`Edit ${m.name}`, `Editar a ${m.name}`)}
                      onClick={() => setDialog({ kind: "edit", member: m })}
                    >
                      {tr("Edit", "Editar")}
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      aria-haspopup="dialog"
                      aria-label={tr(`Reset access for ${m.name}`, `Restablecer acceso de ${m.name}`)}
                      onClick={() => setDialog({ kind: "reset", member: m })}
                    >
                      {tr("Reset access", "Restablecer acceso")}
                    </button>
                    <button
                      type="button"
                      className="quiet danger"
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
                focusSection("members");
              }}
            >
              <p>
                {tr(
                  `${dialog.member.email} loses access right away and is signed out on every device.`,
                  `${dialog.member.email} pierde el acceso al momento y se cierra su sesión en todos sus dispositivos.`,
                )}
              </p>
            </Confirm>
          )}
        </Dialog>
      )}
    </Section>
  );
};
