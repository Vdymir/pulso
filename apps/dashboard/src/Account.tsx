import { useId, useRef, useState } from "react";
import { api } from "./api.ts";
import { counted } from "./format.ts";
import { useApi } from "./hooks.ts";
import { MIN_PASSWORD } from "./Invite.tsx";
import { tr } from "./locale.ts";
import { Row } from "./PreferenceRow.tsx";
import { Section } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { authError } from "./SignIn.tsx";

const wrongPassword = tr("The current password is wrong.", "La contraseña actual no es correcta.");

const PasswordForm = ({ email, onDone }: { email: string | undefined; onDone: (changed: boolean) => void }) => {
  const ruleId = useId();
  const [values, setValues] = useState({ current: "", password: "", repeat: "" });
  const [error, setError] = useState<{ text: string; field?: keyof typeof values } | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wrong = (field: keyof typeof values, text: string) => {
      setError({ text, field });
      form.current?.querySelector<HTMLInputElement>(`[data-field="${field}"]`)?.focus();
    };
    if (values.password.trim().length < MIN_PASSWORD)
      return wrong("password", tr("Use at least 12 characters.", "Usa al menos 12 caracteres."));
    if (values.password !== values.repeat)
      return wrong("repeat", tr("The passwords do not match.", "Las contraseñas no coinciden."));
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/password", { method: "POST", body: { current: values.current, password: values.password } });
      onDone(true);
    } catch (err) {
      setBusy(false);
      if ((err as { status?: number }).status === 403) wrong("current", wrongPassword);
      else
        setError({
          text: authError(err, tr("Your session has ended. Sign in again.", "Tu sesión ha terminado. Vuelve a entrar.")),
        });
    }
  };

  const field = (name: keyof typeof values, label: string, autoComplete: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        type="password"
        data-field={name}
        autoComplete={autoComplete}
        autoFocus={name === "current"}
        required
        maxLength={256}
        aria-describedby={name === "password" ? ruleId : undefined}
        aria-invalid={error?.field === name || undefined}
        value={values[name]}
        onChange={(e) => setValues({ ...values, [name]: e.target.value })}
      />
    </label>
  );

  return (
    <form ref={form} className="set-form set-fields password-form" onSubmit={(e) => void submit(e)}>
      {/* Tells password managers which account changes. */}
      <input type="text" name="username" autoComplete="username" value={email ?? ""} readOnly hidden />
      {field("current", tr("Current password", "Contraseña actual"), "current-password")}
      <div className="field">
        {field("password", tr("New password", "Nueva contraseña"), "new-password")}
        <small id={ruleId}>{tr("At least 12 characters.", "Al menos 12 caracteres.")}</small>
      </div>
      {field("repeat", tr("Repeat the new password", "Repite la nueva contraseña"), "new-password")}
      {error && (
        <div className="error-box" role="alert">
          {error.text}
        </div>
      )}
      <div className="set-acts">
        <button className="primary" disabled={busy || !values.current || !values.password || !values.repeat}>
          {busy ? tr("Saving…", "Guardando…") : tr("Change password", "Cambiar contraseña")}
        </button>
        <button type="button" onClick={() => onDone(false)}>
          {tr("Cancel", "Cancelar")}
        </button>
      </div>
    </form>
  );
};

/** What belongs to the person and not to the browser: their password and their other sessions. */
export const Account = () => {
  const { principal } = useAccess();
  const isMember = principal?.kind === "member";
  const sessions = useApi<{ count: number }>("/api/auth/sessions/others");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const count = sessions.data?.count ?? 0;

  const closeOthers = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { closed } = await api<{ closed: number }>("/api/auth/sessions/others", { method: "DELETE" });
      sessions.setData({ count: 0 });
      setDone(
        tr(
          `Signed out of ${counted(closed, "other session", "other sessions")}.`,
          `Se ${closed === 1 ? "cerró" : "cerraron"} ${counted(closed, "sesión", "sesiones")}.`,
        ),
      );
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title={tr("Your account", "Tu cuenta")} note={tr("Applies on every device", "Se aplica en todos tus dispositivos")}>
      {isMember && (
        <Row
          name={tr("Password", "Contraseña")}
          hint={tr("Changing it signs you out everywhere else.", "Al cambiarla se cierran tus demás sesiones.")}
        >
          {editing ? (
            <PasswordForm
              email={principal.email}
              onDone={(changed) => {
                setEditing(false);
                if (!changed) return;
                sessions.setData({ count: 0 });
                setDone(
                  tr(
                    "Password changed. Your other sessions are closed.",
                    "Contraseña cambiada. Tus demás sesiones están cerradas.",
                  ),
                );
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setDone(null);
                setEditing(true);
              }}
            >
              {tr("Change password", "Cambiar contraseña")}
            </button>
          )}
        </Row>
      )}
      <Row
        name={tr("Other sessions", "Otras sesiones")}
        hint={
          isMember
            ? tr("Other browsers where you are signed in.", "Otros navegadores en los que tienes la sesión abierta.")
            : tr(
                "Everyone else who signed in with the admin token. They can sign in again while they have it.",
                "Las demás personas que entraron con el token de administrador. Podrán volver a entrar mientras lo tengan.",
              )
        }
      >
        {(problem ?? sessions.error) ? (
          <div className="error-box" role="alert">
            {problem ?? sessions.error}
          </div>
        ) : count > 0 ? (
          <button type="button" className="danger" disabled={busy} onClick={() => void closeOthers()}>
            {tr(`Sign out of ${counted(count, "other session", "other sessions")}`, `Cerrar las demás sesiones (${count})`)}
          </button>
        ) : (
          sessions.data && <span className="muted">{tr("No other sessions", "No hay otras sesiones")}</span>
        )}
      </Row>
      <p role="status" className="account-done">
        {done}
      </p>
    </Section>
  );
};
