import "./styles/setup.css";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AppInfo,
  type AuditEntry,
  type AuditPage,
  api,
  type CheckLevel,
  type SecurityCheck,
  type SecurityReport,
  UnauthorizedError,
} from "./api.ts";
import { ago, date, int } from "./format.ts";
import { useApi } from "./hooks.ts";
import { locale, tr } from "./locale.ts";
import { LevelIcon, levelOf } from "./level.tsx";
import { Loading, PageHead, Section, Tabs } from "./section.tsx";
import { useAccess } from "./session.tsx";
import { CheckAgain, checkedAt, CheckItem, SystemStatus } from "./System.tsx";

const DEPLOY_DOCS = tr("https://pulso.vdymirlabs.com/docs/deploy/", "https://pulso.vdymirlabs.com/es/docs/deploy/");

/** "1 app" or "3 apps". */
const plural = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;
/** `plural` in the current language. */
const count = (n: number, en: [one: string, many: string], es: [one: string, many: string]) =>
  tr(plural(n, ...en), plural(n, ...es));

/** "A", "A and B", "A, B and C". */
const list = (items: string[]) => {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${tr("and", "y")} ${items.at(-1)}`;
};

const quote = (s: string) => tr(`“${s}”`, `«${s}»`);

const fullDate = (ts: number) => new Date(ts).toLocaleString(locale, { dateStyle: "medium", timeStyle: "medium" });

// ───────── Recommendations ─────────

interface Advice {
  /** What is wrong, shown on the card. */
  title: string;
  /** What a passing check means, shown in the collapsed list. */
  passed: string;
  why: string;
  fix: string;
  link?: { href: string; label: string; external?: boolean };
  /** Where each app of the check is fixed. */
  appSection?: "privacy" | "settings";
}

const access = (label: string) => ({ href: "#/access", label });
const docs = { href: DEPLOY_DOCS, label: tr("Deployment guide", "Guía de despliegue"), external: true };
const dataText = (check: SecurityCheck, key: string) => {
  const value = check.data?.[key];
  return typeof value === "string" ? value : null;
};
const dataNumber = (check: SecurityCheck, key: string) => {
  const value = check.data?.[key];
  return typeof value === "number" ? value : null;
};

/** The dashboard owns the words of each check the server reports. */
const ADVICE: Record<string, (check: SecurityCheck, n: number) => Advice> = {
  https: (c) => {
    const url = dataText(c, "publicUrl");
    const local = c.level === "info";
    return {
      title: local
        ? tr("Pulso runs on a local address without HTTPS", "Pulso funciona en una dirección local sin HTTPS")
        : tr("Pulso is not served over HTTPS", "Pulso no se sirve por HTTPS"),
      passed: tr("Served over HTTPS", "Se sirve por HTTPS"),
      why:
        (local
          ? tr(
              "That is fine on your own computer, but any address other people use must be HTTPS.",
              "Está bien en tu propio ordenador, pero cualquier dirección que usen otras personas debe ser HTTPS.",
            )
          : tr(
              "Without HTTPS, passwords, sessions, tokens and your users' data travel unencrypted, and session cookies cannot be marked Secure.",
              "Sin HTTPS, las contraseñas, sesiones, tokens y los datos de tus usuarios viajan sin cifrar, y las cookies de sesión no pueden ser Secure.",
            )) + (url ? ` ${tr("Public URL:", "URL pública:")} ${url}` : ""),
      fix: tr(
        "Put Pulso behind a reverse proxy with a TLS certificate (Caddy, nginx or your platform's load balancer) and set PUBLIC_URL to its https:// address.",
        "Pon Pulso detrás de un proxy inverso con certificado TLS (Caddy, nginx o el balanceador de tu plataforma) y define PUBLIC_URL con su dirección https://.",
      ),
      link: docs,
    };
  },
  admin_token: (c) => {
    const temporary = dataText(c, "source") === "temporary";
    const length = dataNumber(c, "length");
    return {
      title: temporary
        ? tr("The admin token is temporary", "El token de administrador es temporal")
        : tr("The admin token is short", "El token de administrador es corto"),
      passed: tr("The admin token is configured and long", "El token de administrador está configurado y es largo"),
      why: temporary
        ? tr(
            "ADMIN_TOKEN is not set, so Pulso made one up at startup and printed it in the logs. It changes on every restart, and anyone who can read the logs has full control.",
            "ADMIN_TOKEN no está definido, así que Pulso generó uno al arrancar y lo escribió en los registros. Cambia en cada reinicio y quien lea los registros tiene control total.",
          )
        : tr(
            `It has ${length ?? "fewer than 32"} characters. It grants full control of every app, member and token, so it must be hard to guess.`,
            `Tiene ${length ?? "menos de 32"} caracteres. Da control total sobre todas las apps, miembros y tokens, así que debe ser difícil de adivinar.`,
          ),
      fix: tr(
        "Generate at least 32 random characters, for example with openssl rand -hex 32, set them in ADMIN_TOKEN or ADMIN_TOKEN_FILE and restart Pulso.",
        "Genera al menos 32 caracteres aleatorios, por ejemplo con openssl rand -hex 32, ponlos en ADMIN_TOKEN o ADMIN_TOKEN_FILE y reinicia Pulso.",
      ),
      link: docs,
    };
  },
  owner_bearer: (c) => {
    const at = dataNumber(c, "lastUsedAt");
    return {
      title: tr("A tool uses the admin token", "Una herramienta usa el token de administrador"),
      passed: tr(
        "No tool used the admin token in the last 30 days",
        "Ninguna herramienta usó el token de administrador en los últimos 30 días",
      ),
      why:
        (at
          ? tr(
              `The API was called with ADMIN_TOKEN as a bearer token ${ago(at)}.`,
              `Se llamó a la API con ADMIN_TOKEN como bearer token ${ago(at)}.`,
            ) + " "
          : "") +
        tr(
          "It has every permission and cannot be limited to some apps or revoked without changing it everywhere.",
          "Tiene todos los permisos y no se puede limitar a algunas apps ni revocar sin cambiarlo en todas partes.",
        ),
      fix: tr(
        "Create an API token with only the permissions and apps the tool needs, use it in the tool, and keep ADMIN_TOKEN for emergencies.",
        "Crea un token de API con solo los permisos y apps que necesita la herramienta, úsalo en ella y guarda ADMIN_TOKEN para emergencias.",
      ),
      link: access(tr("Create an API token", "Crear un token de API")),
    };
  },
  team_accounts: () => ({
    title: tr("Nobody has a team account", "Nadie tiene una cuenta del equipo"),
    passed: tr("People sign in with their own accounts", "Las personas entran con su propia cuenta"),
    why: tr(
      "Everyone who opens the dashboard shares the admin token: the activity log cannot tell people apart, and removing one person means changing the token for all.",
      "Todos los que abren el dashboard comparten el token de administrador: el registro de actividad no distingue a las personas y quitar a una obliga a cambiar el token para todas.",
    ),
    fix: tr(
      "Invite each person as a member with the role they need.",
      "Invita a cada persona como miembro con el rol que necesite.",
    ),
    link: access(tr("Invite members", "Invitar miembros")),
  }),
  inactive_members: (_c, n) => ({
    title: tr(
      `${plural(n, "member has", "members have")} not signed in for 90 days`,
      `${plural(n, "miembro no ha", "miembros no han")} entrado en 90 días`,
    ),
    passed: tr("Every member signed in within 90 days", "Todos los miembros entraron en los últimos 90 días"),
    why: tr(
      "Unused accounts still work. If one of their passwords leaks, nobody would notice it being used.",
      "Las cuentas sin uso siguen funcionando. Si se filtra una de sus contraseñas, nadie notaría que se usa.",
    ),
    fix: tr(
      "Remove people who no longer need access, or reset their access if they do.",
      "Quita a quienes ya no necesiten acceso, o restablece su acceso si lo necesitan.",
    ),
    link: access(tr("Review members", "Revisar miembros")),
  }),
  expired_invites: (_c, n) => ({
    title: tr(
      `${plural(n, "invitation has", "invitations have")} expired`,
      plural(n, "invitación ha caducado", "invitaciones han caducado"),
    ),
    passed: tr("No expired invitations", "No hay invitaciones caducadas"),
    why: tr(
      n === 1
        ? "It can no longer be used, but someone may still be waiting for access, and it clutters the member list."
        : "They can no longer be used, but someone may still be waiting for access, and they clutter the member list.",
      n === 1
        ? "Ya no se puede usar, pero quizá alguien siga esperando acceso, y ensucia la lista de miembros."
        : "Ya no se pueden usar, pero quizá alguien siga esperando acceso, y ensucian la lista de miembros.",
    ),
    fix: tr(
      "Reset access to send a new link, or remove the invitation.",
      "Restablece el acceso para enviar un enlace nuevo, o quita la invitación.",
    ),
    link: access(tr("Review invitations", "Revisar invitaciones")),
  }),
  admins: (_c, n) => ({
    title: tr(
      plural(n, "person is an admin", "people are admins"),
      plural(n, "persona es administradora", "personas son administradoras"),
    ),
    passed: tr("3 admins or fewer", "3 administradores o menos"),
    why: tr(
      "Admins can change every app, member and token. The fewer people with that power, the less one stolen account can do.",
      "Los administradores pueden cambiar todas las apps, miembros y tokens. Cuantas menos personas tengan ese poder, menos daño hace una cuenta robada.",
    ),
    fix: tr(
      "Give the editor or viewer role to people who do not manage access.",
      "Da el rol de editor o lector a quienes no gestionan el acceso.",
    ),
    link: access(tr("Review roles", "Revisar roles")),
  }),
  tokens_no_expiry: (_c, n) => ({
    title: tr(
      plural(n, "API token never expires", "API tokens never expire"),
      plural(n, "token de API no caduca nunca", "tokens de API no caducan nunca"),
    ),
    passed: tr("Every API token expires", "Todos los tokens de API caducan"),
    why: tr(
      "A token that leaks from a script, a CI log or a laptop keeps working forever.",
      "Un token que se filtra desde un script, un registro de CI o un portátil sigue funcionando para siempre.",
    ),
    fix: tr(
      n === 1
        ? "Create a replacement with an expiry date, update the tools that use it, then revoke the old one."
        : "Create replacements with an expiry date, update the tools that use them, then revoke the old ones.",
      n === 1
        ? "Crea un sustituto con fecha de caducidad, actualiza las herramientas que lo usan y revoca el antiguo."
        : "Crea sustitutos con fecha de caducidad, actualiza las herramientas que los usan y revoca los antiguos.",
    ),
    link: access(tr("Review API tokens", "Revisar tokens de API")),
  }),
  tokens_unused: (_c, n) => ({
    title: tr(
      `${plural(n, "API token has", "API tokens have")} not been used for 90 days`,
      `${plural(n, "token de API lleva", "tokens de API llevan")} 90 días sin usarse`,
    ),
    passed: tr("Every API token is in use", "Todos los tokens de API se usan"),
    why: tr(
      "Tokens nobody uses still grant access, and nobody notices when they leak.",
      "Los tokens que nadie usa siguen dando acceso, y nadie nota si se filtran.",
    ),
    fix: tr(
      `${n === 1 ? "Revoke it" : "Revoke them"}. Create a new one if a tool needs it again.`,
      `${n === 1 ? "Revócalo" : "Revócalos"}. Crea uno nuevo si una herramienta vuelve a necesitarlo.`,
    ),
    link: access(tr("Review API tokens", "Revisar tokens de API")),
  }),
  tokens_broad: (_c, n) => ({
    title: tr(
      `${plural(n, "API token can", "API tokens can")} change every app`,
      `${plural(n, "token de API puede", "tokens de API pueden")} cambiar todas las apps`,
    ),
    passed: tr("No API token can change every app", "Ningún token de API puede cambiar todas las apps"),
    why: tr(
      `${n === 1 ? "It has" : "They have"} the write or manage permission on all apps, including apps created later. A leak affects everything.`,
      `${n === 1 ? "Tiene" : "Tienen"} permiso de escritura o de gestión en todas las apps, incluidas las que se creen después. Una filtración lo afecta todo.`,
    ),
    fix: tr(
      "Limit each token to the apps and permissions its tool needs.",
      "Limita cada token a las apps y permisos que necesita su herramienta.",
    ),
    link: access(tr("Review API tokens", "Revisar tokens de API")),
  }),
  revenuecat_signature: (_c, n) => ({
    title: tr(
      `RevenueCat webhooks are not signed in ${plural(n, "app", "apps")}`,
      `Los webhooks de RevenueCat no están firmados en ${plural(n, "app", "apps")}`,
    ),
    passed: tr("RevenueCat webhooks are signed", "Los webhooks de RevenueCat están firmados"),
    why: tr(
      "These apps receive RevenueCat events, but Pulso cannot check that each one really comes from RevenueCat and was not changed on the way.",
      "Estas apps reciben eventos de RevenueCat, pero Pulso no puede comprobar que cada uno venga de verdad de RevenueCat y no se haya modificado.",
    ),
    fix: tr(
      "Copy the signing secret of the webhook in RevenueCat into the Settings of each app.",
      "Copia el signing secret del webhook de RevenueCat en los Ajustes de cada app.",
    ),
    appSection: "settings",
  }),
  scrubbing_off: (_c, n) => ({
    title: tr(
      `Personal data scrubbing is off in ${plural(n, "app", "apps")}`,
      `La limpieza de datos personales está desactivada en ${plural(n, "app", "apps")}`,
    ),
    passed: tr("Personal data scrubbing is on in every app", "La limpieza de datos personales está activa en todas las apps"),
    why: tr(
      "Emails, card numbers, tokens and other personal data that reach Pulso by mistake are stored as they arrive.",
      "Los emails, números de tarjeta, tokens y otros datos personales que lleguen a Pulso por error se guardan tal cual.",
    ),
    fix: tr(
      "Turn scrubbing on in the Privacy settings of each app, unless you have a documented reason not to.",
      "Activa la limpieza en los ajustes de Privacidad de cada app, salvo que tengas un motivo documentado.",
    ),
    appSection: "privacy",
  }),
  retention_unset: (_c, n) => ({
    title: tr(
      `${plural(n, "app keeps", "apps keep")} data forever`,
      `${plural(n, "app conserva", "apps conservan")} los datos para siempre`,
    ),
    passed: tr("Every app has a retention period", "Todas las apps tienen un periodo de conservación"),
    why: tr(
      "Data stays until someone deletes it by hand. Privacy laws such as the GDPR ask you to keep personal data only as long as you need it.",
      "Los datos se quedan hasta que alguien los borra a mano. Leyes como el RGPD piden guardar los datos personales solo el tiempo necesario.",
    ),
    fix: tr(
      "Choose how long to keep each kind of data in the Privacy settings of each app.",
      "Elige cuánto tiempo conservar cada tipo de dato en los ajustes de Privacidad de cada app.",
    ),
    appSection: "privacy",
  }),
  ingest_unlimited: (_c, n) => ({
    title: tr(
      `${plural(n, "app has", "apps have")} no ingest limit`,
      `${plural(n, "app no tiene", "apps no tienen")} límite de ingesta`,
    ),
    passed: tr("Every app has an ingest limit", "Todas las apps tienen un límite de ingesta"),
    why: tr(
      "The public key travels inside the app, so anyone can copy it and send events until the disk is full. A bug that sends in a loop does the same.",
      "La clave pública va dentro de la app, así que cualquiera puede copiarla y enviar eventos hasta llenar el disco. Un error que envía en bucle hace lo mismo.",
    ),
    fix: tr(
      "Set a limit well above your busiest minute in the Settings of each app, or PULSO_INGEST_LIMIT for all of them.",
      "Define un límite bastante por encima de tu minuto de más tráfico en los Ajustes de cada app, o PULSO_INGEST_LIMIT para todas.",
    ),
    appSection: "settings",
  }),
  ingest_throttled: (_c, n) => ({
    title: tr(
      `${plural(n, "app", "apps")} went over the ingest limit in the last 24 hours`,
      `${plural(n, "app superó", "apps superaron")} el límite de ingesta en las últimas 24 horas`,
    ),
    passed: tr("No app went over its ingest limit in the last 24 hours", "Ninguna app superó su límite en las últimas 24 horas"),
    why: tr(
      "Devices keep what Pulso refuses and send it later, but their queues are small. If this goes on, they drop the oldest events.",
      "Los dispositivos guardan lo que Pulso rechaza y lo envían después, pero sus colas son pequeñas. Si se alarga, descartan los eventos más antiguos.",
    ),
    fix: tr(
      "Look for an event that repeats too much in the Events section. Raise the limit if the traffic is real, or rotate the public key if someone is misusing it.",
      "Busca un evento que se repita demasiado en la sección Eventos. Sube el límite si el tráfico es real, o rota la clave pública si alguien abusa de ella.",
    ),
    appSection: "settings",
  }),
  backups: (c) => {
    const { state, lastAt, error } = c.data ?? {};
    const last = typeof lastAt === "number" ? fullDate(lastAt) : null;
    const passed = tr("Backups are up to date", "Las copias de seguridad están al día");
    const why = tr(
      "Everything lives in one database file. If the disk fails or someone deletes the volume, only a backup brings it back.",
      "Todo está en un único archivo de base de datos. Si falla el disco o alguien borra el volumen, solo una copia lo recupera.",
    );
    const link = { href: `${DEPLOY_DOCS}#${tr("backups", "copias-de-seguridad")}`, label: tr("Backup guide", "Guía de copias") };
    if (state === "pending") {
      return {
        title: tr("The first backup has not finished yet", "La primera copia de seguridad aún no ha terminado"),
        passed,
        why,
        fix: tr("Check again in a few minutes.", "Vuelve a comprobarlo en unos minutos."),
        link,
      };
    }
    if (state === "failed" || state === "stale") {
      const since = last
        ? tr(`The last good backup is from ${last}.`, `La última copia válida es del ${last}.`)
        : tr("There is no good backup.", "No hay ninguna copia válida.");
      return {
        title:
          state === "failed"
            ? tr("The last backup failed", "La última copia de seguridad falló")
            : tr("The newest backup is too old", "La copia de seguridad más reciente es demasiado antigua"),
        passed,
        why: `${since} ${tr("Newer data would be lost.", "Los datos posteriores se perderían.")}`,
        fix: error
          ? tr(`Fix this error: ${error}`, `Corrige este error: ${error}`)
          : tr(
              "Look for backup errors in the server log and check PULSO_BACKUP_DIR.",
              "Busca errores de copia en el registro del servidor y revisa PULSO_BACKUP_DIR.",
            ),
        link,
      };
    }
    return {
      title: tr("Pulso is not making backups", "Pulso no está haciendo copias de seguridad"),
      passed,
      why,
      fix: tr(
        "Set PULSO_BACKUP_DIR to a directory on another disk. You can ignore this if another tool backs up the database.",
        "Define PULSO_BACKUP_DIR con un directorio en otro disco. Puedes ignorarlo si otra herramienta ya copia la base.",
      ),
      link,
    };
  },
  failed_logins: (_c, n) => ({
    title: tr(
      `${plural(n, "failed sign-in", "failed sign-ins")} in the last 24 hours`,
      `${plural(n, "intento fallido", "intentos fallidos")} de entrar en las últimas 24 horas`,
    ),
    passed: tr("Few failed sign-ins in the last 24 hours", "Pocos intentos fallidos de entrar en las últimas 24 horas"),
    why: tr(
      "Many failures in a short time can mean someone is guessing passwords or the admin token. Pulso slows down repeated attempts, but a patient attacker can keep trying.",
      "Muchos fallos en poco tiempo pueden indicar que alguien intenta adivinar contraseñas o el token de administrador. Pulso frena los intentos repetidos, pero un atacante paciente puede seguir probando.",
    ),
    fix: tr(
      "Check the emails and addresses in the activity log. Reset access for targeted members and block unknown addresses at your proxy or firewall.",
      "Revisa los emails y direcciones del registro de actividad. Restablece el acceso de los miembros afectados y bloquea las direcciones desconocidas en tu proxy o firewall.",
    ),
    link: { href: "#/security/activity/auth", label: tr("See sign-in activity", "Ver actividad de acceso") },
  }),
  access_denied: (_c, n) => ({
    title: tr(
      `${plural(n, "request was", "requests were")} denied in the last 7 days`,
      `${plural(n, "petición denegada", "peticiones denegadas")} en los últimos 7 días`,
    ),
    passed: tr("No denied requests in the last 7 days", "Ninguna petición denegada en los últimos 7 días"),
    why: tr(
      "Someone tried something their role or token does not allow. It is usually a tool with too few permissions or an old link, but it can be someone probing.",
      "Alguien intentó algo que su rol o token no permite. Suele ser una herramienta con pocos permisos o un enlace antiguo, pero puede ser alguien tanteando.",
    ),
    fix: tr(
      "See who it was in the activity log. Grant the permission if the request was legitimate; otherwise remove that access.",
      "Mira quién fue en el registro de actividad. Concede el permiso si la petición era legítima; si no, retira ese acceso.",
    ),
    link: { href: "#/security/activity/denied", label: tr("See denied requests", "Ver peticiones denegadas") },
  }),
};

/** Words for a check this dashboard does not know, from a newer server. */
const genericAdvice = (check: SecurityCheck): Advice => ({
  title: tr(`Check ${quote(check.id)}`, `Comprobación ${quote(check.id)}`),
  passed: tr(`Check ${quote(check.id)}`, `Comprobación ${quote(check.id)}`),
  why:
    tr(
      "The server reported a check this version of the dashboard does not describe yet.",
      "El servidor informó de una comprobación que esta versión del dashboard aún no describe.",
    ) + (check.count !== undefined ? ` ${tr("Items found:", "Elementos encontrados:")} ${int(check.count)}.` : ""),
  fix: tr(
    "Update the dashboard to see what it means and how to fix it.",
    "Actualiza el dashboard para ver qué significa y cómo resolverlo.",
  ),
});

const adviceFor = (check: SecurityCheck) =>
  Object.hasOwn(ADVICE, check.id) ? ADVICE[check.id]!(check, check.count ?? 0) : genericAdvice(check);

const ExternalHint = () => <span className="visually-hidden"> {tr("(opens in a new tab)", "(se abre en otra pestaña)")}</span>;

const Recommendation = ({ check }: { check: SecurityCheck }) => {
  const advice = adviceFor(check);
  const apps = check.apps ?? [];
  const section =
    advice.appSection === "privacy"
      ? tr("Privacy", "Privacidad")
      : advice.appSection === "settings"
        ? tr("Settings", "Ajustes")
        : null;
  return (
    <CheckItem check={check} title={advice.title}>
      <p>{advice.why}</p>
      <p>
        <strong>{tr("How to fix it:", "Cómo resolverlo:")}</strong> {advice.fix}
      </p>
      {apps.length > 0 && (
        <ul className="set-check-apps" aria-label={tr("Apps to fix", "Apps que corregir")}>
          {apps.map((a) => (
            <li key={a.id}>
              <a
                href={`#/apps/${encodeURIComponent(a.id)}/${advice.appSection ?? "overview"}`}
                aria-label={section ? `${a.name}: ${section}` : undefined}
              >
                {a.name}
              </a>
            </li>
          ))}
        </ul>
      )}
      {advice.link && (
        <p>
          <a href={advice.link.href} {...(advice.link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
            {advice.link.label}
            {advice.link.external && <ExternalHint />}
          </a>
        </p>
      )}
    </CheckItem>
  );
};

/** Worst first. The server already sends them so, but the order is part of what the page says. */
const WORST: CheckLevel[] = ["risk", "warn", "info"];

const summaryOf = (checks: SecurityCheck[]) => {
  const n = (level: CheckLevel) => checks.filter((c) => levelOf(c) === level).length;
  const parts = [
    n("risk") && count(n("risk"), ["risk", "risks"], ["riesgo", "riesgos"]),
    n("warn") && count(n("warn"), ["warning", "warnings"], ["aviso", "avisos"]),
    n("info") && count(n("info"), ["note", "notes"], ["nota", "notas"]),
  ].filter((p): p is string => !!p);
  const passed = count(n("ok"), ["check passed", "checks passed"], ["comprobación superada", "comprobaciones superadas"]);
  if (!parts.length) return tr(`Nothing to fix: ${passed}.`, `Nada que corregir: ${passed}.`);
  return `${list(parts)}. ${passed}.`;
};

const Recommendations = () => {
  const { data, error, loading, reload } = useApi<SecurityReport>("/api/security");
  const open = WORST.flatMap((level) => data?.checks.filter((c) => levelOf(c) === level) ?? []);
  const passed = data?.checks.filter((c) => levelOf(c) === "ok") ?? [];
  return (
    <Section
      id="security-checks"
      title={tr("Recommendations", "Recomendaciones")}
      note={checkedAt(loading, data ? fullDate(data.checkedAt) : null)}
      tools={<CheckAgain loading={loading} reload={reload} />}
    >
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <Loading height={96} />}
      {data && (
        <div className={loading ? "loading" : undefined}>
          <p>{summaryOf(data.checks)}</p>
          {open.length > 0 && (
            <ul className="set-checks">
              {open.map((c) => (
                <li key={c.id}>
                  <Recommendation check={c} />
                </li>
              ))}
            </ul>
          )}
          {passed.length > 0 && (
            <details className="set-passing">
              <summary>{tr(`Passing checks (${passed.length})`, `Comprobaciones superadas (${passed.length})`)}</summary>
              <ul>
                {passed.map((c) => (
                  <li key={c.id}>
                    <LevelIcon level="ok" />
                    {adviceFor(c).passed}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Section>
  );
};

// ───────── Activity log ─────────

const CATEGORIES: { id: string; label: string; actions: (string | undefined)[] }[] = [
  { id: "all", label: tr("All activity", "Toda la actividad"), actions: [undefined] },
  { id: "auth", label: tr("Sign-in", "Inicio de sesión"), actions: ["auth"] },
  { id: "access", label: tr("Access", "Acceso"), actions: ["member"] },
  { id: "tokens", label: tr("API tokens", "Tokens de API"), actions: ["token"] },
  { id: "apps", label: "Apps", actions: ["app"] },
  { id: "flags", label: "Flags", actions: ["flag"] },
  { id: "issues", label: tr("Issues & feedback", "Incidencias y feedback"), actions: ["issue", "feedback"] },
  { id: "privacy", label: tr("Privacy & user data", "Privacidad y datos de usuarios"), actions: ["privacy", "user"] },
  {
    id: "sourcemaps",
    label: tr("Source maps & debug files", "Source maps y archivos de depuración"),
    actions: ["sourcemap", "debugfile"],
  },
  { id: "denied", label: tr("Denied requests", "Peticiones denegadas"), actions: ["access.denied"] },
];

const PAGE = 50;

/** One action filter of the server. A category with several prefixes merges several of them. */
interface Stream {
  action: string | undefined;
  /** Fetched entries not shown yet. */
  buffer: AuditEntry[];
  before: number | undefined;
  done: boolean;
}

const auditPath = (action: string | undefined, appId: string, before: number | undefined) => {
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (action) query.set("action", action);
  if (appId) query.set("appId", appId);
  if (before !== undefined) query.set("before", String(before));
  return `/api/audit?${query}`;
};

/**
 * Takes up to `n` entries, newest first, across the streams. An entry is only taken once every stream
 * that could hold a newer one has a page loaded, so merged categories stay in order across pages.
 * Entries taken before a failure are returned with the error.
 */
const takeEntries = async (streams: Stream[], appId: string, n: number) => {
  const entries: AuditEntry[] = [];
  try {
    while (entries.length < n) {
      const results = await Promise.allSettled(
        streams
          .filter((s) => !s.buffer.length && !s.done)
          .map(async (s) => {
            const page = await api<AuditPage>(auditPath(s.action, appId, s.before));
            s.buffer.push(...page.entries);
            s.before = page.next ?? undefined;
            s.done = page.next === null;
          }),
      );
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
      let newest: Stream | undefined;
      for (const s of streams) {
        const head = s.buffer[0];
        if (head && (!newest || head.at > newest.buffer[0]!.at)) newest = s;
      }
      const entry = newest?.buffer.shift();
      if (!entry) break;
      entries.push(entry);
    }
    return { entries, error: null };
  } catch (error) {
    return { entries, error };
  }
};

interface Feed {
  entries: AuditEntry[];
  more: boolean;
  loading: boolean;
  error: string | null;
  /** Index of the first entry the last "Load more" added, to move focus there. */
  firstNew: number | null;
  announcement: string;
}

const useAuditFeed = (category: string, appId: string) => {
  const [feed, setFeed] = useState<Feed>({
    entries: [],
    more: false,
    loading: true,
    error: null,
    firstNew: null,
    announcement: "",
  });
  const streams = useRef<Stream[]>([]);
  const generation = useRef(0);
  const busy = useRef(false);

  const load = useCallback(
    async (reset: boolean) => {
      if (busy.current && !reset) return;
      const id = reset ? ++generation.current : generation.current;
      if (reset) {
        const actions = (CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0]!).actions;
        streams.current = actions.map((action) => ({ action, buffer: [], before: undefined, done: false }));
      }
      busy.current = true;
      setFeed((f) => ({ ...f, loading: true, error: null }));
      const result = await takeEntries(streams.current, appId, PAGE);
      if (id !== generation.current) return;
      busy.current = false;
      const more = streams.current.some((s) => s.buffer.length > 0 || !s.done);
      const error =
        result.error === null || result.error instanceof UnauthorizedError
          ? null
          : result.error instanceof Error
            ? result.error.message
            : tr("Could not load the activity log.", "No se pudo cargar el registro de actividad.");
      setFeed((f) => {
        const entries = reset ? result.entries : [...f.entries, ...result.entries];
        const announcement = reset
          ? entries.length
            ? count(entries.length, ["entry shown", "entries shown"], ["entrada mostrada", "entradas mostradas"])
            : tr("No activity matches these filters", "Ninguna actividad coincide con estos filtros")
          : count(
              result.entries.length,
              ["more entry loaded", "more entries loaded"],
              ["entrada más cargada", "entradas más cargadas"],
            );
        return {
          entries,
          more,
          loading: false,
          error,
          firstNew: !reset && result.entries.length ? f.entries.length : null,
          announcement: error ? "" : announcement,
        };
      });
    },
    [category, appId],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  return { ...feed, refresh: () => void load(true), loadMore: () => void load(false) };
};

const ROLE_NOUNS: Record<string, string> = {
  admin: tr("admin", "administrador"),
  editor: tr("editor", "editor"),
  viewer: tr("viewer", "lector"),
};
const PERMISSIONS: Record<string, string> = {
  read: tr("read", "lectura"),
  write: tr("write", "escritura"),
  sourcemaps: "source maps",
  manage: tr("manage apps", "gestionar apps"),
  admin: tr("admin", "administración"),
};
const ISSUE_STATUS: Record<string, string> = {
  open: tr("open", "abierta"),
  resolved: tr("resolved", "resuelta"),
  ignored: tr("ignored", "ignorada"),
};
const FEEDBACK_STATUS: Record<string, string> = {
  new: tr("new", "nuevo"),
  planned: tr("planned", "planificado"),
  done: tr("done", "hecho"),
  dismissed: tr("dismissed", "descartado"),
};
const RUN_STATUS: Record<string, string> = {
  draft: tr("draft", "borrador"),
  running: tr("running", "en curso"),
  stopped: tr("stopped", "detenido"),
};
const FREQUENCY: Record<string, string> = {
  daily: tr("daily", "diario"),
  weekly: tr("weekly", "semanal"),
};
const RETENTION: Record<string, string> = {
  analyticsDays: tr("analytics", "analítica"),
  errorsDays: tr("errors", "errores"),
  feedbackDays: "feedback",
  screenshotDays: tr("screenshots", "capturas"),
  revenueDays: tr("revenue", "ingresos"),
};
const word = (table: Record<string, string>, value: unknown) => {
  const key = String(value);
  return Object.hasOwn(table, key) ? table[key]! : key;
};
const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : null);

/** What people save in an app: its name in English, and in Spanish with its article. */
const SAVED: Record<string, [en: string, es: string]> = {
  report: ["report", "el informe"],
  cohort: ["cohort", "la cohorte"],
  experiment: ["experiment", "el experimento"],
  survey: ["survey", "la encuesta"],
  alert: ["alert rule", "la regla de alerta"],
  digest: ["digest", "el resumen"],
};

/** A readable sentence for an audit entry. Unknown actions read as their name and target. */
export const describeEntry = (entry: AuditEntry, appName: (id: string) => string | null): string => {
  const d = entry.details ?? {};
  const target = entry.target ?? "";
  const email = str(d.email) ?? target;
  const app = entry.appId ? appName(entry.appId) : null;
  const appsText = (ids: unknown) =>
    ids === null
      ? tr("all apps", "todas las apps")
      : Array.isArray(ids) && ids.length
        ? list(ids.map((id) => appName(String(id)) ?? String(id)))
        : tr("no apps", "ninguna app");
  const name = quote(str(d.name) ?? target);
  const destinations = Array.isArray(d.destinations) ? list(d.destinations.map(String)) : "";
  const saved = SAVED[entry.action.split(".")[0]!] ?? ["", ""];

  switch (entry.action) {
    case "auth.login":
      return d.method === "token"
        ? tr("Signed in with the admin token", "Entró con el token de administrador")
        : tr("Signed in", "Entró");
    case "auth.login_failed":
      return target
        ? tr(`Failed sign-in for ${target}`, `Intento fallido de entrar como ${target}`)
        : tr("Failed sign-in with an admin token", "Intento fallido de entrar con un token de administrador");
    case "auth.logout":
      return tr("Signed out", "Salió");
    case "auth.invite_accepted":
      return tr("Accepted the invitation and chose a password", "Aceptó la invitación y eligió una contraseña");
    case "member.invite": {
      const where = d.role === "admin" ? "" : ` ${tr("for", "para")} ${appsText(d.appIds ?? null)}`;
      return tr(
        `Invited ${email} as ${word(ROLE_NOUNS, d.role)}${where}`,
        `Invitó a ${email} como ${word(ROLE_NOUNS, d.role)}${where}`,
      );
    }
    case "member.update": {
      const changes = [
        str(d.name) !== null && tr(`name ${quote(str(d.name) ?? "")}`, `nombre ${quote(str(d.name) ?? "")}`),
        d.role !== undefined && tr(`role ${word(ROLE_NOUNS, d.role)}`, `rol ${word(ROLE_NOUNS, d.role)}`),
        d.appIds !== undefined && `apps: ${appsText(d.appIds)}`,
      ].filter((c): c is string => !!c);
      return changes.length
        ? tr(`Changed ${email}: ${changes.join(", ")}`, `Cambió a ${email}: ${changes.join(", ")}`)
        : tr(`Changed ${email}`, `Cambió a ${email}`);
    }
    case "member.reset":
      return tr(`Reset access for ${email}`, `Restableció el acceso de ${email}`);
    case "member.remove":
      return tr(`Removed ${email}`, `Quitó a ${email}`);
    case "token.create": {
      const scopes = Array.isArray(d.scopes) ? list(d.scopes.map((s) => word(PERMISSIONS, s))) : "";
      const expires =
        typeof d.expiresAt === "number"
          ? tr(`expires ${date(d.expiresAt)}`, `caduca el ${date(d.expiresAt)}`)
          : tr("never expires", "no caduca");
      return tr(
        `Created API token ${name}: ${scopes} on ${appsText(d.appIds ?? null)}, ${expires}`,
        `Creó el token de API ${name}: ${scopes} en ${appsText(d.appIds ?? null)}, ${expires}`,
      );
    }
    case "token.revoke":
      return tr(`Revoked API token ${target}`, `Revocó el token de API ${target}`);
    case "app.create":
      return tr(`Created app ${quote(str(d.name) ?? target)}`, `Creó la app ${quote(str(d.name) ?? target)}`);
    case "app.update": {
      const changes = [
        str(d.name) !== null && tr(`renamed it to ${quote(str(d.name) ?? "")}`, `la renombró a ${quote(str(d.name) ?? "")}`),
        d.signingSecret === "set" && tr("set the RevenueCat signing secret", "definió el signing secret de RevenueCat"),
        d.signingSecret === "removed" && tr("removed the RevenueCat signing secret", "quitó el signing secret de RevenueCat"),
      ].filter((c): c is string => !!c);
      return changes.length
        ? tr(`Changed app settings: ${list(changes)}`, `Cambió los ajustes de la app: ${list(changes)}`)
        : tr("Changed app settings", "Cambió los ajustes de la app");
    }
    case "app.rotate_key":
      return tr("Rotated the public key", "Rotó la clave pública");
    case "app.delete":
      return tr(`Deleted app ${quote(str(d.name) ?? target)}`, `Eliminó la app ${quote(str(d.name) ?? target)}`);
    case "sourcemap.upload": {
      const build = [str(d.platform), str(d.release)].filter(Boolean).join(" ");
      return tr(
        `Uploaded a source map for ${str(d.file) ?? "?"}${build ? ` (${build})` : ""}`,
        `Subió un source map de ${str(d.file) ?? "?"}${build ? ` (${build})` : ""}`,
      );
    }
    case "debugfile.upload":
    case "debugfile.delete": {
      const removed = entry.action === "debugfile.delete";
      const what =
        d.kind === "r8"
          ? tr(
              `the R8 mapping of ${str(d.release) ?? "?"} (${str(d.build) ?? "?"})`,
              `el mapping de R8 de ${str(d.release) ?? "?"} (${str(d.build) ?? "?"})`,
            )
          : d.kind === "elf"
            ? tr(`the ELF symbols ${quote(str(d.name) ?? "?")}`, `los símbolos ELF ${quote(str(d.name) ?? "?")}`)
            : tr(`the dSYM ${quote(str(d.name) ?? "?")}`, `el dSYM ${quote(str(d.name) ?? "?")}`);
      return removed ? tr(`Deleted ${what}`, `Eliminó ${what}`) : tr(`Uploaded ${what}`, `Subió ${what}`);
    }
    case "user.export":
      return tr(`Exported the data of user ${target}`, `Exportó los datos del usuario ${target}`);
    case "user.erase":
      return tr(`Erased the data of user ${target}`, `Borró los datos del usuario ${target}`);
    case "privacy.update": {
      const retention = d.retention && typeof d.retention === "object" ? (d.retention as Record<string, unknown>) : {};
      const kept = Object.entries(retention)
        .filter(([, days]) => typeof days === "number")
        .map(([key, days]) =>
          tr(`${word(RETENTION, key)} ${int(days as number)} days`, `${word(RETENTION, key)} ${int(days as number)} días`),
        );
      const deleted =
        d.deleted && typeof d.deleted === "object"
          ? Object.values(d.deleted as Record<string, unknown>).reduce<number>(
              (sum, v) => sum + (typeof v === "number" ? v : 0),
              0,
            )
          : 0;
      const changes = [
        typeof d.scrub === "boolean" &&
          (d.scrub ? tr("scrubbing on", "limpieza activada") : tr("scrubbing off", "limpieza desactivada")),
        Array.isArray(d.scrubKeys) &&
          d.scrubKeys.length > 0 &&
          count(d.scrubKeys.length, ["extra key", "extra keys"], ["clave extra", "claves extra"]),
        kept.length ? kept.join(", ") : tr("keep data forever", "conservar los datos para siempre"),
        deleted > 0 &&
          count(
            deleted,
            ["old record deleted", "old records deleted"],
            ["registro antiguo borrado", "registros antiguos borrados"],
          ),
      ].filter((c): c is string => !!c);
      return tr(`Changed privacy settings: ${changes.join(", ")}`, `Cambió los ajustes de privacidad: ${changes.join(", ")}`);
    }
    case "app.limits":
      return d.eventsPerMinute === null
        ? tr("Set the ingest limit to the server default", "Puso el límite de ingesta por defecto del servidor")
        : d.eventsPerMinute === 0
          ? tr("Removed the ingest limit", "Quitó el límite de ingesta")
          : tr(
              `Set the ingest limit to ${int(Number(d.eventsPerMinute))} events per minute`,
              `Puso el límite de ingesta en ${int(Number(d.eventsPerMinute))} eventos por minuto`,
            );
    case "issue.update":
      return tr(
        `Marked issue ${target} as ${word(ISSUE_STATUS, d.status)}`,
        `Marcó la incidencia ${target} como ${word(ISSUE_STATUS, d.status)}`,
      );
    case "feedback.update":
      return tr(
        `Marked feedback ${target} as ${word(FEEDBACK_STATUS, d.status)}`,
        `Marcó el feedback ${target} como ${word(FEEDBACK_STATUS, d.status)}`,
      );
    case "flag.update": {
      const rules = typeof d.rules === "number" ? d.rules : 0;
      const rollout = d.rollout && typeof d.rollout === "object" ? str((d.rollout as Record<string, unknown>).percentage) : null;
      const changes = [
        d.enabled === false ? tr("disabled", "desactivado") : tr("enabled", "activado"),
        rules > 0 && count(rules, ["rule", "rules"], ["regla", "reglas"]),
        rollout !== null && tr(`${rollout}% rollout`, `despliegue al ${rollout} %`),
      ].filter((c): c is string => !!c);
      const where = app ? tr(` in ${app}`, ` en ${app}`) : "";
      return tr(
        `Changed flag ${target}${where}: ${changes.join(", ")}`,
        `Cambió el flag ${target}${where}: ${changes.join(", ")}`,
      );
    }
    case "flag.delete": {
      const where = app ? tr(` in ${app}`, ` en ${app}`) : "";
      return tr(`Deleted flag ${target}${where}`, `Eliminó el flag ${target}${where}`);
    }
    case "report.create":
    case "cohort.create":
    case "experiment.create":
    case "survey.create":
      return tr(`Created ${saved[0]} ${name}`, `Creó ${saved[1]} ${name}`);
    case "report.update":
    case "cohort.update":
    case "survey.update":
      return tr(`Changed ${saved[0]} ${name}`, `Cambió ${saved[1]} ${name}`);
    case "experiment.update": {
      const status =
        d.previousStatus === undefined
          ? ""
          : tr(
              `: from ${word(RUN_STATUS, d.previousStatus)} to ${word(RUN_STATUS, d.status)}`,
              `: de ${word(RUN_STATUS, d.previousStatus)} a ${word(RUN_STATUS, d.status)}`,
            );
      return tr(`Changed ${saved[0]} ${name}${status}`, `Cambió ${saved[1]} ${name}${status}`);
    }
    case "report.delete":
    case "cohort.delete":
    case "experiment.delete":
    case "survey.delete":
    case "alert.delete":
    case "digest.delete":
      return tr(`Deleted ${saved[0]} ${name}`, `Borró ${saved[1]} ${name}`);
    case "survey.start":
      return tr(`Started survey ${name}`, `Puso en marcha la encuesta ${name}`);
    case "survey.stop":
      return tr(`Stopped survey ${name}`, `Detuvo la encuesta ${name}`);
    case "alert.create":
    case "alert.update":
    case "digest.create":
    case "digest.update": {
      const settings = [
        d.enabled === false && tr("paused", "en pausa"),
        d.frequency !== undefined && word(FREQUENCY, d.frequency),
        destinations && tr(`sent to ${destinations}`, `con envío a ${destinations}`),
      ].filter((c): c is string => !!c);
      const detail = settings.length ? `: ${settings.join(", ")}` : "";
      return entry.action.endsWith(".create")
        ? tr(`Created ${saved[0]} ${name}${detail}`, `Creó ${saved[1]} ${name}${detail}`)
        : tr(`Changed ${saved[0]} ${name}${detail}`, `Cambió ${saved[1]} ${name}${detail}`);
    }
    case "alert.test":
      return tr(`Sent a test notification to ${target}`, `Envió una notificación de prueba a ${target}`);
    case "digest.test":
      return tr(
        `Sent digest ${name} now${destinations ? ` to ${destinations}` : ""}`,
        `Envió ahora el resumen ${name}${destinations ? ` a ${destinations}` : ""}`,
      );
    case "alert.failed": {
      const attempts = typeof d.attempts === "number" ? d.attempts : 1;
      const error = str(d.error) ? `: ${str(d.error)}` : "";
      return tr(
        `Could not deliver a notification to ${target} after ${plural(attempts, "attempt", "attempts")}${error}`,
        `No pudo entregar una notificación a ${target} tras ${plural(attempts, "intento", "intentos")}${error}`,
      );
    }
    case "access.denied": {
      const request = `${str(d.method) ?? ""} ${str(d.route) ?? ""}`.trim();
      const reason =
        d.reason === "permission"
          ? tr(`needs ${word(PERMISSIONS, d.needs)}`, `requiere ${word(PERMISSIONS, d.needs)}`)
          : d.reason === "app"
            ? tr("app outside their access", "app fuera de su acceso")
            : null;
      return tr(`Denied ${request}`, `Denegó ${request}`) + (reason ? ` (${reason})` : "");
    }
    default:
      return target ? `${entry.action}: ${target}` : entry.action;
  }
};

const ACTOR_KINDS: Record<string, string> = {
  owner: tr("admin token", "token de administrador"),
  member: tr("member", "miembro"),
  token: tr("API token", "token de API"),
};

const Who = ({ entry }: { entry: AuditEntry }) => {
  const actor = entry.actor;
  // Deliveries fail in the background: nobody asked for them.
  if (!actor && entry.action === "alert.failed") return <strong>Pulso</strong>;
  if (!actor) return <span>{tr("Unknown", "Desconocido")}</span>;
  const kind = word(ACTOR_KINDS, actor.kind);
  const name = actor.kind === "owner" ? tr("Owner", "Propietario") : (actor.name ?? actor.id ?? kind);
  return (
    <span>
      <strong>{name}</strong> ({kind}
      {actor.via === "bearer" ? `, ${tr("via API", "vía API")}` : ""})
    </span>
  );
};

const DAY = 86_400_000;
/** "Today", "Yesterday" or the date, in the reader's time zone. */
export const dayOf = (ts: number, now = Date.now()) => {
  const start = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  // Rounded, because a day has 23 or 25 hours when the clock changes.
  const days = Math.round((start(now) - start(ts)) / DAY);
  if (days <= 0) return tr("Today", "Hoy");
  if (days === 1) return tr("Yesterday", "Ayer");
  return new Date(ts).toLocaleDateString(locale, { dateStyle: "full" });
};

const Entry = ({ entry, appName }: { entry: AuditEntry; appName: (id: string) => string | null }) => {
  const alert = entry.action === "auth.login_failed" || entry.action === "access.denied";
  const app = entry.appId
    ? (appName(entry.appId) ?? (entry.action === "app.delete" ? str(entry.details?.name) : null) ?? entry.appId)
    : null;
  return (
    <div className="set-entry">
      <time className="sub" dateTime={new Date(entry.at).toISOString()} title={fullDate(entry.at)}>
        {Date.now() - entry.at < DAY ? ago(entry.at) : new Date(entry.at).toLocaleTimeString(locale, { timeStyle: "short" })}
        <span className="visually-hidden">, {fullDate(entry.at)}</span>
      </time>
      <p className="audit-text">
        {alert && <LevelIcon level="watch" size={12} />}
        {describeEntry(entry, appName)}
      </p>
      <p className="sub">
        <Who entry={entry} />
        {app && (
          <>
            {" · "}
            <span>
              <span className="visually-hidden">{tr("App:", "App:")} </span>
              {app}
            </span>
          </>
        )}
        {entry.client && (
          <>
            {" · "}
            <span>{tr(`from ${entry.client}`, `desde ${entry.client}`)}</span>
          </>
        )}
      </p>
    </div>
  );
};

const ActivityLog = ({ initialCategory }: { initialCategory: string | undefined }) => {
  const [category, setCategory] = useState(
    CATEGORIES.some((c) => c.id === initialCategory) ? (initialCategory as string) : "all",
  );
  const [appId, setAppId] = useState("");
  const { data: apps } = useApi<AppInfo[]>("/api/apps");
  const feed = useAuditFeed(category, appId);
  const firstNew = useRef<HTMLLIElement>(null);
  const appName = (id: string) => apps?.find((a) => a.id === id)?.name ?? null;

  useEffect(() => {
    // "Load more" may disappear once everything is loaded: keep keyboard users on the new entries.
    if (feed.firstNew !== null) firstNew.current?.focus();
  }, [feed.firstNew]);

  return (
    <Section
      id="security-activity"
      title={tr("Activity log", "Registro de actividad")}
      note={tr(
        "Who changed what and from where, newest first. Entries are kept for one year.",
        "Quién cambió qué y desde dónde, de lo más reciente a lo más antiguo. Se conserva un año.",
      )}
      tools={
        <>
          <span className="set-filters">
            <select value={category} aria-label={tr("Category", "Categoría")} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <select value={appId} aria-label="App" onChange={(e) => setAppId(e.target.value)}>
              <option value="">{tr("All apps", "Todas las apps")}</option>
              {(apps ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </span>
          <button type="button" aria-disabled={feed.loading || undefined} onClick={feed.refresh}>
            {tr("Refresh", "Actualizar")}
          </button>
        </>
      }
    >
      <p className="visually-hidden" role="status">
        {feed.loading ? tr("Loading activity…", "Cargando actividad…") : feed.announcement}
      </p>
      {feed.error && (
        <div className="error-box" role="alert">
          {feed.error}
        </div>
      )}
      {feed.entries.length === 0 ? (
        feed.loading ? (
          <Loading />
        ) : (
          !feed.error && (
            <p className="empty">
              {category === "all" && !appId
                ? tr("No activity recorded yet.", "Aún no hay actividad registrada.")
                : tr("No activity matches these filters.", "Ninguna actividad coincide con estos filtros.")}
            </p>
          )
        )
      ) : (
        <ol className={`set-log${feed.loading ? " loading" : ""}`} aria-label={tr("Activity", "Actividad")}>
          {feed.entries.map((entry, i) => {
            const day = dayOf(entry.at);
            const before = feed.entries[i - 1];
            const isNew = i === feed.firstNew;
            return (
              <li key={entry.id} ref={isNew ? firstNew : undefined} tabIndex={isNew ? -1 : undefined}>
                {(!before || dayOf(before.at) !== day) && <h3>{day}</h3>}
                <Entry entry={entry} appName={appName} />
              </li>
            );
          })}
        </ol>
      )}
      {feed.more && (
        <button
          type="button"
          className="more"
          aria-disabled={feed.loading || undefined}
          onClick={() => {
            if (!feed.loading) feed.loadMore();
          }}
        >
          {feed.error ? tr("Try again", "Reintentar") : tr("Load more", "Cargar más")}
        </button>
      )}
    </Section>
  );
};

// ───────── Screen ─────────

/** Recommendations, the activity log and the system status. Only principals with the admin permission reach it; the server checks too. */
export const SecurityScreen = ({ view, sub }: { view: string | undefined; sub: string[] }) => {
  const { can } = useAccess();
  const tab = view === "activity" || view === "system" ? view : "checks";
  const first = useRef(true);
  useEffect(() => {
    // Moving between sections replaces the content below the tabs: put focus on its heading.
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById(`security-${tab}`)?.querySelector<HTMLElement>("h2")?.focus();
  }, [tab]);

  if (!can("admin"))
    return (
      <div className="error-box" role="alert">
        {tr("Only admins can see security.", "Solo los administradores pueden ver la seguridad.")}{" "}
        <a href="#/">{tr("Back to the portfolio", "Volver al portafolio")}</a>
      </div>
    );
  return (
    <div className="stack">
      <PageHead title={tr("Security", "Seguridad")}>
        <span className="period">
          {tr("How this server is set up and who did what", "Cómo está configurado este servidor y quién hizo qué")}
        </span>
      </PageHead>
      <Tabs
        label={tr("Security sections", "Secciones de seguridad")}
        current={tab}
        items={[
          { id: "checks", label: tr("Checks", "Comprobaciones"), href: "#/security" },
          { id: "activity", label: tr("Activity log", "Registro de actividad"), href: "#/security/activity" },
          { id: "system", label: tr("System", "Sistema"), href: "#/security/system" },
        ]}
      />
      {tab === "activity" ? (
        <ActivityLog key={sub[0] ?? ""} initialCategory={sub[0]} />
      ) : tab === "system" ? (
        <SystemStatus />
      ) : (
        <Recommendations />
      )}
    </div>
  );
};
