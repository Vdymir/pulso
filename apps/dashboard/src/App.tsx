import { tr, locale, switchLanguage } from "./locale.ts";
import { Activity, LogOut } from "lucide-react";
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
        <h1 className="brand">
          <Activity size={24} />
          Pulso
        </h1>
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
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [hash]);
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
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          (document.getElementById("report") ?? document.getElementById("main"))?.focus();
        }}
      >
        {tr("Skip to content", "Saltar al contenido")}
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/">
            <Activity size={24} strokeWidth={2.5} />
            Pulso
          </a>
          <span className="spacer" />
          <Language />
          <button
            className="sign-out"
            type="button"
            onClick={() => {
              setToken(null);
              setAuthed(false);
            }}
          >
            <LogOut size={16} />
            {tr("Sign out", "Salir")}
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="layout">
        {parts[0] === "apps" && parts[1] ? (
          <AppView key={parts[1]} appId={parts[1]} tab={parts[2] ?? "overview"} sub={parts.slice(3)} />
        ) : (
          <div className="portfolio">
            <Portfolio />
          </div>
        )}
      </main>
    </>
  );
};
