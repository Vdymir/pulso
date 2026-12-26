import { useEffect, useId, useRef, useState } from "react";
import { api, type Principal } from "./api.ts";
import { tr } from "./locale.ts";
import { AuthCard, authError } from "./SignIn.tsx";

export const MIN_PASSWORD = 12;

/** Builds the link an admin sends with an invitation. The secret stays in the hash, so it never reaches server logs. */
export const inviteLink = (secret: string) => `${location.origin}${location.pathname}#/invite/${encodeURIComponent(secret)}`;

/** Opens an invitation (or access reset) link: the member chooses a password and lands signed in. */
export const AcceptInvite = ({ token, onAccepted }: { token: string; onAccepted: (p: Principal) => void }) => {
  const titleId = useId();
  const ruleId = useId();
  const [invite, setInvite] = useState<{ email: string; name: string } | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<{ text: string; field?: "password" | "repeat" } | null>(null);
  const fields = { password: useRef<HTMLInputElement>(null), repeat: useRef<HTMLInputElement>(null) };
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ email: string; name: string }>("/api/auth/invite", { method: "POST", body: { token } }).then(
      (data) => live && setInvite(data),
      (err: unknown) => live && setInvalid(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wrong = (field: "password" | "repeat", text: string) => {
      setError({ text, field });
      fields[field].current?.focus();
    };
    if (password.trim().length < MIN_PASSWORD)
      return wrong("password", tr("Use at least 12 characters.", "Usa al menos 12 caracteres."));
    if (password !== repeat) return wrong("repeat", tr("The passwords do not match.", "Las contraseñas no coinciden."));
    setBusy(true);
    setError(null);
    try {
      onAccepted(await api<Principal>("/api/auth/accept", { method: "POST", body: { token, password } }));
    } catch (err) {
      setError({
        text: authError(err, tr("This invitation is invalid or has expired.", "Esta invitación no es válida o ha caducado.")),
      });
      setBusy(false);
    }
  };

  if (invalid)
    return (
      <AuthCard labelledBy={titleId}>
        <h1 id={titleId}>{tr("Invitation", "Invitación")}</h1>
        <div className="error-box" role="alert">
          {invalid}
        </div>
        <p className="muted">
          {tr(
            "Ask an admin for a new link. Each link works once and expires after 7 days.",
            "Pide un enlace nuevo a un administrador. Cada enlace sirve una vez y caduca a los 7 días.",
          )}
        </p>
        <a href="#/">{tr("Go to sign in", "Ir a la pantalla de entrada")}</a>
      </AuthCard>
    );

  if (!invite)
    return (
      <AuthCard labelledBy={titleId}>
        <h1 id={titleId}>{tr("Invitation", "Invitación")}</h1>
        <p className="muted" role="status">
          {tr("Checking your invitation…", "Comprobando tu invitación…")}
        </p>
      </AuthCard>
    );

  return (
    <AuthCard labelledBy={titleId} onSubmit={submit}>
      <h1 id={titleId}>{tr("Choose your password", "Elige tu contraseña")}</h1>
      <p className="muted">
        {tr(
          `Welcome, ${invite.name}. Choose a password to finish setting up your access.`,
          `Hola, ${invite.name}. Elige una contraseña para terminar de configurar tu acceso.`,
        )}
      </p>
      <label className="field">
        <span>Email</span>
        <input type="email" name="username" autoComplete="username" readOnly value={invite.email} />
      </label>
      <div className="field">
        <label className="field">
          <span>{tr("New password", "Nueva contraseña")}</span>
          <input
            type="password"
            name="new-password"
            autoComplete="new-password"
            autoFocus
            required
            minLength={MIN_PASSWORD}
            maxLength={256}
            ref={fields.password}
            aria-describedby={ruleId}
            aria-invalid={error?.field === "password" || undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <small id={ruleId} className="muted">
          {tr("At least 12 characters.", "Al menos 12 caracteres.")}
        </small>
      </div>
      <label className="field">
        <span>{tr("Repeat the password", "Repite la contraseña")}</span>
        <input
          type="password"
          name="repeat-password"
          ref={fields.repeat}
          aria-invalid={error?.field === "repeat" || undefined}
          autoComplete="new-password"
          required
          maxLength={256}
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
        />
      </label>
      {error && (
        <div className="error-box" role="alert">
          {error.text}
        </div>
      )}
      <button className="primary" disabled={!password || !repeat || busy}>
        {busy ? tr("Saving…", "Guardando…") : tr("Set password and sign in", "Guardar contraseña y entrar")}
      </button>
    </AuthCard>
  );
};
