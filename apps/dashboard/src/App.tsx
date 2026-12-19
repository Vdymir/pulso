import { tr } from "./locale.ts";
import { Activity, LogOut, ShieldCheck, ShieldHalf } from "lucide-react";
import { useEffect, useState } from "react";
import { AccessScreen } from "./Access.tsx";
import { api, onUnauthorized, type Principal, restoreSession } from "./api.ts";
import { AppView } from "./AppView.tsx";
import { replaceHash, useHash } from "./hooks.ts";
import { AcceptInvite } from "./Invite.tsx";
import { Language } from "./Language.tsx";
import { Portfolio } from "./Portfolio.tsx";
import { SecurityScreen } from "./Security.tsx";
import { AccessProvider, roleLabel } from "./session.tsx";
import { SignIn } from "./SignIn.tsx";

export const App = () => {
  /** undefined while the session is being restored, null when signed out. */
  const [principal, setPrincipal] = useState<Principal | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const hash = useHash();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [hash]);
  useEffect(
    () =>
      onUnauthorized(() => {
        setPrincipal(null);
        setNotice(tr("Your session has ended. Sign in again.", "Tu sesión ha terminado. Vuelve a entrar."));
      }),
    [],
  );
  useEffect(() => {
    let live = true;
    restoreSession().then(
      (p) => live && setPrincipal(p),
      () => {
        if (!live) return;
        setPrincipal(null);
        setNotice(
          tr(
            "Could not reach the server. Try signing in again.",
            "No se pudo contactar con el servidor. Intenta entrar de nuevo.",
          ),
        );
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const signedIn = (p: Principal) => {
    setNotice(null);
    setPrincipal(p);
  };

  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "invite" && parts[1])
    return (
      <AcceptInvite
        key={parts[1]}
        token={parts[1]}
        onAccepted={(p) => {
          // The invitation secret must not stay in the address bar or the history.
          replaceHash("/");
          signedIn(p);
        }}
      />
    );
  if (principal === undefined)
    return (
      <div className="boot" role="status">
        <Activity size={28} aria-hidden="true" />
        <span className="visually-hidden">{tr("Loading…", "Cargando…")}</span>
      </div>
    );
  if (!principal) return <SignIn notice={notice} onSignedIn={signedIn} />;

  const signOut = async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      // The session is gone either way.
    }
    setPrincipal(null);
    replaceHash("/");
  };
  const isAdmin = principal.permissions.includes("admin");
  const who = principal.kind === "owner" ? tr("Admin token", "Token de administrador") : principal.name;

  return (
    <AccessProvider principal={principal}>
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
            <Activity size={24} strokeWidth={2.5} aria-hidden="true" />
            <span className="brand-name">Pulso</span>
          </a>
          <span className="spacer" />
          {isAdmin && (
            <a className="topbar-link" href="#/access" aria-current={parts[0] === "access" ? "page" : undefined}>
              <ShieldCheck size={16} aria-hidden="true" />
              {tr("Access", "Acceso")}
            </a>
          )}
          {isAdmin && (
            <a className="topbar-link" href="#/security" aria-current={parts[0] === "security" ? "page" : undefined}>
              <ShieldHalf size={16} aria-hidden="true" />
              {tr("Security", "Seguridad")}
            </a>
          )}
          <span className="topbar-break" aria-hidden="true" />
          <span className="who" title={principal.email ?? who}>
            <span className="visually-hidden">{tr("Signed in as", "Sesión de")} </span>
            <span className="who-name">{who}</span> <span className="badge">{roleLabel(principal.role)}</span>
          </span>
          <Language />
          <button className="sign-out" type="button" onClick={() => void signOut()}>
            <LogOut size={16} />
            {tr("Sign out", "Salir")}
          </button>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="layout">
        {parts[0] === "apps" && parts[1] ? (
          <AppView key={parts[1]} appId={parts[1]} tab={parts[2] ?? "overview"} sub={parts.slice(3)} />
        ) : parts[0] === "access" ? (
          <div className="portfolio">
            <AccessScreen />
          </div>
        ) : parts[0] === "security" ? (
          <div className="portfolio">
            <SecurityScreen view={parts[1]} sub={parts.slice(2)} />
          </div>
        ) : (
          <div className="portfolio">
            <Portfolio />
          </div>
        )}
      </main>
    </AccessProvider>
  );
};
