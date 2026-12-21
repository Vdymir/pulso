import { tr } from "./locale.ts";
import { Activity } from "lucide-react";
import { useEffect, useState } from "react";
import { AccessScreen } from "./Access.tsx";
import { api, onUnauthorized, type Principal, restoreSession } from "./api.ts";
import { AppView } from "./AppView.tsx";
import { replaceHash, useHash } from "./hooks.ts";
import { AcceptInvite } from "./Invite.tsx";
import { Portfolio } from "./Portfolio.tsx";
import { SecurityScreen } from "./Security.tsx";
import { AccessProvider } from "./session.tsx";
import { AccountContext, PortfolioShell } from "./shell.tsx";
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

  return (
    <AccessProvider principal={principal}>
      <AccountContext value={{ principal, isAdmin, signOut: () => void signOut() }}>
        <a
          className="skip-link"
          href="#main"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById("main")?.focus();
          }}
        >
          {tr("Skip to content", "Saltar al contenido")}
        </a>
        {parts[0] === "apps" && parts[1] ? (
          <AppView key={parts[1]} appId={parts[1]} tab={parts[2] ?? "overview"} sub={parts.slice(3)} />
        ) : parts[0] === "access" ? (
          <PortfolioShell current="access">
            <AccessScreen />
          </PortfolioShell>
        ) : parts[0] === "security" ? (
          <PortfolioShell current={parts[1] === "activity" || parts[1] === "system" ? `security/${parts[1]}` : "security"}>
            <SecurityScreen view={parts[1]} sub={parts.slice(2)} />
          </PortfolioShell>
        ) : (
          <Portfolio />
        )}
      </AccountContext>
    </AccessProvider>
  );
};
