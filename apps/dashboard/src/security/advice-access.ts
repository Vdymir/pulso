// Advice for the checks about HTTPS, sign-in, members and API tokens.
import type { SecurityCheck } from "../api.ts";
import { ago } from "../format.ts";
import { tr } from "../locale.ts";
import { DEPLOY_DOCS, plural } from "./text.ts";

export interface Advice {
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
export const ACCESS_ADVICE: Record<string, (check: SecurityCheck, n: number) => Advice> = {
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
