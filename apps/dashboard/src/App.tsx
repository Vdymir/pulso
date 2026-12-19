import { useEffect, useState } from "react";
import { api, getToken, onUnauthorized, setToken } from "./api.ts";
import { AppView } from "./AppView.tsx";
import { useHash } from "./hooks.ts";
import { Portfolio } from "./Portfolio.tsx";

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
      setError("Token no válido");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card login stack" onSubmit={submit}>
      <h1>Pulso</h1>
      <p className="muted" style={{ margin: 0 }}>
        Introduce el <code>ADMIN_TOKEN</code> del servidor.
      </p>
      <input type="password" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="adm_…" aria-label="Token de administrador" />
      {error && <div className="error-box">{error}</div>}
      <button className="primary" disabled={!value.trim() || busy}>
        Entrar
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
        <span className="muted small">Mide tus apps</span>
        <span className="spacer" />
        <button
          type="button"
          onClick={() => {
            setToken(null);
            setAuthed(false);
          }}
        >
          Salir
        </button>
      </header>
      {parts[0] === "apps" && parts[1] ? (
        <AppView key={parts[1]} appId={parts[1]} tab={parts[2] ?? "resumen"} sub={parts.slice(3)} />
      ) : (
        <Portfolio />
      )}
    </div>
  );
};
