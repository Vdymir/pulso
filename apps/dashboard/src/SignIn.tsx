import "./styles/setup.css";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ApiError, api, type Principal } from "./api.ts";
import { Language } from "./Language.tsx";
import { tr } from "./locale.ts";

/** The pulse of the logo on a flat trace across the page: a recorder that waits for a signal. */
const Trace = () => (
  <svg className="set-trace" viewBox="0 0 1440 80" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <path d="M0 48H834l7-28 10 46 6-18H1440" />
  </svg>
);

/** One column with the brand, a form or a message, and the language. Sign-in and invitations share it. */
export const AuthCard = ({
  labelledBy,
  onSubmit,
  children,
}: {
  labelledBy: string;
  onSubmit?: (e: React.FormEvent) => void;
  children: ReactNode;
}) => (
  <main className="set-auth">
    <Trace />
    <div>
      <p className="brand" aria-hidden="true">
        {/* The same mark as in the rail. */}
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
        </svg>
        Pulso
      </p>
      {onSubmit ? (
        <form aria-labelledby={labelledBy} onSubmit={onSubmit} noValidate>
          {children}
        </form>
      ) : (
        <section aria-labelledby={labelledBy}>{children}</section>
      )}
      <Language />
    </div>
  </main>
);

/** Turns a failed sign-in into a message for the person signing in. */
export const authError = (err: unknown, wrongCredentials: string) => {
  if (err instanceof ApiError) {
    if (err.status === 401) return wrongCredentials;
    if (err.status === 429 && err.retryAfter) {
      const minutes = Math.ceil(err.retryAfter / 60);
      return tr(
        `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
        `Demasiados intentos. Vuelve a intentarlo en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`,
      );
    }
    return err.message;
  }
  return tr("Could not reach the server. Check your connection.", "No se pudo contactar con el servidor. Revisa tu conexión.");
};

/** Sign-in with email and password, or with the server’s ADMIN_TOKEN as the owner. */
export const SignIn = ({ notice, onSignedIn }: { notice?: string | null; onSignedIn: (p: Principal) => void }) => {
  const titleId = useId();
  const [mode, setMode] = useState<"password" | "token">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // Focus the first field on load and whenever the way to sign in changes.
  useEffect(() => field.current?.focus(), [mode]);
  const ready = mode === "password" ? !!email.trim() && !!password : !!token.trim();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = mode === "password" ? { email: email.trim(), password } : { token: token.trim() };
      onSignedIn(await api<Principal>("/api/auth/login", { method: "POST", body }));
    } catch (err) {
      setError(
        authError(
          err,
          mode === "password"
            ? tr("Wrong email or password.", "Email o contraseña incorrectos.")
            : tr("That admin token is not valid.", "Ese token de administrador no es válido."),
        ),
      );
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(mode === "password" ? "token" : "password");
    setError(null);
  };

  return (
    <AuthCard labelledBy={titleId} onSubmit={submit}>
      <h1 id={titleId}>{tr("Sign in", "Entrar")}</h1>
      {notice && !error && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
      {mode === "password" ? (
        <>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              name="username"
              autoComplete="username"
              ref={field}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{tr("Password", "Contraseña")}</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <p className="muted">
            {tr("Enter the server’s", "Introduce el")} <code>ADMIN_TOKEN</code>{" "}
            {tr("to sign in as the owner.", "del servidor para entrar como propietario.")}
          </p>
          <label className="field">
            <span>{tr("Admin token", "Token de administrador")}</span>
            <input
              type="password"
              name="admin-token"
              autoComplete="off"
              ref={field}
              required
              placeholder="adm_…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </label>
        </>
      )}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      <button className="primary" disabled={!ready || busy}>
        {busy ? tr("Signing in…", "Entrando…") : tr("Sign in", "Entrar")}
      </button>
      <button type="button" className="link-button" onClick={switchMode}>
        {mode === "password"
          ? tr("Use the server’s admin token instead", "Usar el token de administrador del servidor")
          : tr("Use email and password instead", "Usar email y contraseña")}
      </button>
    </AuthCard>
  );
};
