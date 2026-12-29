// What a notification about monitored services says, in English and Spanish. The names in it were written by people: they
// lose what could break a line or change its order, and each channel escapes the rest (alert-render.ts).
import { DateTime } from "effect";
import type { CertificateProblem } from "./monitor-history-schemas.ts";
import type { CheckReason } from "./monitor-reasons.ts";
import type { EndReason } from "./service-incidents.ts";

export type ServiceKind = "service_down" | "service_reminder" | "service_recovered" | "service_ended" | "certificate";

/** What happened, with the first few incidents or certificates. Times are Unix milliseconds. */
export interface ServiceFacts {
  /** How many there are, listed or not. */
  total: number;
  items: {
    incidentId: string;
    service: string;
    environment: string;
    monitor: string;
    startedAt: number;
    /** False when it began then or before. */
    startedExact: boolean;
    endedAt: number | null;
    endReason: EndReason | null;
    downMs: number;
    unobservedMs: number;
    reason: CheckReason | null;
    status: number | null;
    /** It had already recovered, and fell again. */
    again: boolean;
  }[];
  /** Only for `certificate`. */
  certificates?: {
    service: string;
    environment: string;
    monitor: string;
    problem: CertificateProblem | null;
    validTo: number | null;
    daysLeft: number | null;
  }[];
}

const TEXT = {
  en: {
    title: {
      service_down: "Service down",
      service_reminder: "Service still down",
      service_recovered: "Service recovered",
      service_ended: "Service not watched any more",
      certificate: "TLS certificate",
    },
    count: {
      service_down: (n: number) => `${n} monitors are down`,
      service_reminder: (n: number) => `${n} monitors are still down and nobody acknowledged it`,
      service_recovered: (n: number) => `${n} monitors recovered`,
      service_ended: (n: number) => `${n} monitors were down and are not watched any more`,
      certificate: (n: number) => `${n} certificates need attention`,
    },
    since: (time: string, exact: boolean) => (exact ? `down since ${time}` : `down since ${time} or before`),
    again: (time: string) => `down again. The incident began at ${time}`,
    recovered: (from: string, to: string, down: string) => `down from ${from} to ${to}, ${down} in all`,
    unobserved: (span: string) => `Pulso was not looking for ${span} of that time`,
    ended: {
      paused: "the monitor was paused",
      target_changed: "the monitor now checks something else",
      deleted: "the monitor was deleted",
      unobserved: "there were no results for too long",
      recovered: "",
    } satisfies Record<EndReason, string>,
    unknown: (time: string, why: string) => `last seen down at ${time}, and ${why}. Nobody knows whether it recovered`,
    reason: {
      status: "unexpected status",
      text: "the expected text is missing",
      timeout: "no answer in time",
      connection: "could not connect",
      tls: "TLS or certificate error",
      dns_not_found: "the host does not exist",
      bad_response: "the answer could not be read",
      redirects: "redirect not allowed",
      blocked: "",
      no_network: "",
      dns_unavailable: "",
      internal: "",
    } satisfies Record<CheckReason, string>,
    problem: {
      expired: "it expired",
      not_yet_valid: "it is not valid yet",
      other_name: "it is for another name",
      self_signed: "it is signed by itself",
      untrusted: "Pulso does not trust who signs it",
      other: "it is not valid",
    } satisfies Record<CertificateProblem, string>,
    expires: (days: number, time: string) =>
      days < 1 ? `it expires in less than a day, at ${time}` : `it expires in ${days} ${days === 1 ? "day" : "days"}, at ${time}`,
    more: (n: number) => `And ${n} more`,
    footer: "Checked from the Pulso server.",
  },
  es: {
    title: {
      service_down: "Servicio caído",
      service_reminder: "El servicio sigue caído",
      service_recovered: "Servicio recuperado",
      service_ended: "El servicio ya no se vigila",
      certificate: "Certificado TLS",
    },
    count: {
      service_down: (n: number) => `${n} monitores están caídos`,
      service_reminder: (n: number) => `${n} monitores siguen caídos y nadie los ha reconocido`,
      service_recovered: (n: number) => `${n} monitores se recuperaron`,
      service_ended: (n: number) => `${n} monitores estaban caídos y ya no se vigilan`,
      certificate: (n: number) => `${n} certificados necesitan atención`,
    },
    since: (time: string, exact: boolean) => (exact ? `caído desde ${time}` : `caído desde ${time} o antes`),
    again: (time: string) => `caído otra vez. El incidente empezó a las ${time}`,
    recovered: (from: string, to: string, down: string) => `caído de ${from} a ${to}, ${down} en total`,
    unobserved: (span: string) => `Pulso no miraba durante ${span} de ese tiempo`,
    ended: {
      paused: "el monitor se puso en pausa",
      target_changed: "el monitor ahora comprueba otra cosa",
      deleted: "el monitor se borró",
      unobserved: "pasó demasiado tiempo sin resultados",
      recovered: "",
    } satisfies Record<EndReason, string>,
    unknown: (time: string, why: string) => `visto caído por última vez a las ${time}, y ${why}. Nadie sabe si se recuperó`,
    reason: {
      status: "estado inesperado",
      text: "falta el texto esperado",
      timeout: "sin respuesta a tiempo",
      connection: "no se pudo conectar",
      tls: "error de TLS o del certificado",
      dns_not_found: "el host no existe",
      bad_response: "no se pudo leer la respuesta",
      redirects: "redirección no permitida",
      blocked: "",
      no_network: "",
      dns_unavailable: "",
      internal: "",
    } satisfies Record<CheckReason, string>,
    problem: {
      expired: "caducó",
      not_yet_valid: "aún no es válido",
      other_name: "es de otro nombre",
      self_signed: "está firmado por sí mismo",
      untrusted: "Pulso no confía en quien lo firma",
      other: "no es válido",
    } satisfies Record<CertificateProblem, string>,
    expires: (days: number, time: string) =>
      days < 1 ? `caduca en menos de un día, a las ${time}` : `caduca en ${days} ${days === 1 ? "día" : "días"}, a las ${time}`,
    more: (n: number) => `Y ${n} más`,
    footer: "Comprobado desde el servidor de Pulso.",
  },
} as const;

/** "2026-12-28 12:05 UTC": the same for everyone who reads it, wherever they are. */
export const utc = (at: number) => `${DateTime.formatIso(DateTime.makeUnsafe(at)).slice(0, 16).replace("T", " ")} UTC`;
/** "2 h 5 min": the two largest units. */
export const span = (ms: number) => {
  const minutes = Math.max(Math.round(ms / 60_000), 1);
  const parts = [
    [Math.floor(minutes / 1440), "d"],
    [Math.floor(minutes / 60) % 24, "h"],
    [minutes % 60, "min"],
  ] as const;
  const first = parts.findIndex(([n]) => n > 0);
  return parts
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}`)
    .join(" ");
};
/** A name on one line and in its own order, whatever it holds. */
const plain = (name: string) =>
  name
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .trim()
    .slice(0, 80)
    .replace(/[\uD800-\uDBFF]$/, "");

export const describeService = (app: string, kind: ServiceKind, f: ServiceFacts, locale: "en" | "es") => {
  const t = TEXT[locale];
  const nameOf = (x: { service: string; environment: string; monitor: string }) =>
    `${plain(x.service)} (${plain(x.environment)}), ${plain(x.monitor)}`;
  const reasonOf = ({ reason, status }: ServiceFacts["items"][number]) => {
    const text = reason === null ? "" : t.reason[reason];
    return text && `: ${text}${status === null ? "" : ` (${status})`}`;
  };
  const incident = (x: ServiceFacts["items"][number]) => {
    if (kind === "service_recovered")
      return (
        t.recovered(utc(x.startedAt), utc(x.endedAt ?? x.startedAt), span(x.downMs)) +
        (x.unobservedMs >= 60_000 ? `. ${t.unobserved(span(x.unobservedMs))}` : "")
      );
    if (kind === "service_ended") return t.unknown(utc(x.endedAt ?? x.startedAt), t.ended[x.endReason ?? "unobserved"]);
    const since = x.again && kind === "service_down" ? t.again(utc(x.startedAt)) : t.since(utc(x.startedAt), x.startedExact);
    return `${since}${reasonOf(x)}`;
  };
  const lines =
    kind === "certificate"
      ? (f.certificates ?? []).map(
          (c) =>
            `${nameOf(c)}: ${
              c.problem !== null || c.validTo === null
                ? t.problem[c.problem ?? "other"]
                : t.expires(c.daysLeft ?? 0, utc(c.validTo))
            }`,
        )
      : f.items.map((x) => `${nameOf(x)}: ${incident(x)}`);
  // With several, how many goes first: it is all that a push notification or a template shows.
  if (f.total > 1) lines.unshift(t.count[kind](f.total));
  const listed = kind === "certificate" ? (f.certificates ?? []).length : f.items.length;
  if (f.total > listed) lines.push(t.more(f.total - listed));
  return { title: `[${app}] ${t.title[kind]}`, lines: [...lines, t.footer] };
};
