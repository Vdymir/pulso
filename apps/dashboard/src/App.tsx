import { tr, locale, switchLanguage } from "./locale.ts";
import { useEffect, useState } from "react";
import { api, getToken, onUnauthorized, setToken } from "./api.ts";
import { AppView } from "./AppView.tsx";
import { useHash } from "./hooks.ts";
import { Portfolio } from "./Portfolio.tsx";

const Language = () => (
  <select value={locale} aria-label={tr("Language", "Idioma")} onChange={(e) => switchLanguage(e.target.value)}>
    <option value="en" lang="en">
      English
    </option>
    <option value="es" lang="es">
      Español
    </option>
  </select>
);

const Login = ({ onDone }: { onDone: () => void }) => {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setToken(value.trim());
    try {
      await api("/api/apps");
      onDone();
    } catch {
      setToken(null);
      setError(tr("Invalid token", "Token no válido"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card login stack" onSubmit={submit}>
      <div className="row">
        <h1>Pulso</h1>
        <span className="spacer" />
        <Language />
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {tr("Enter the server’s", "Introduce el")} <code>ADMIN_TOKEN</code> {tr("to sign in.", "del servidor.")}
      </p>
      <input
        type="password"
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="adm_…"
        aria-label={tr("Admin token", "Token de administrador")}
      />
      {error && <div className="error-box">{error}</div>}
      <button className="primary" disabled={!value.trim() || busy}>
        {tr("Sign in", "Entrar")}
      </button>
    </form>
  );
};

export const App = () => {
  const [authed, setAuthed] = useState(() => !!getToken());
  const hash = useHash();
  useEffect(
    () =>
      onUnauthorized(() => {
        setToken(null);
        setAuthed(false);
      }),
    [],
  );
  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  return (
    <div className="layout">
      <header className="topbar">
        <a className="brand" href="#/">
          Pulso
        </a>
        <span className="muted small">{tr("App analytics", "Mide tus apps")}</span>
        <span className="spacer" />
        <Language />
        <button
          type="button"
          onClick={() => {
            setToken(null);
            setAuthed(false);
          }}
        >
          {tr("Sign out", "Salir")}
        </button>
      </header>
      {parts[0] === "apps" && parts[1] ? (
        <AppView key={parts[1]} appId={parts[1]} tab={parts[2] ?? "overview"} sub={parts.slice(3)} />
      ) : (
        <Portfolio />
      )}
    </div>
  );
};
