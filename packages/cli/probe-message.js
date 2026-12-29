// The messages of the probe, in the words and formats of the alerts of Pulso (apps/server/src/alert-render.ts), so that
// whoever receives those can receive these.
import { createHmac } from "node:crypto";
import { parseJson, send } from "./probe-http.js";

const time = (at) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const minutes = (ms) => Math.max(1, Math.round(ms / 60_000));
const span = (ms) => {
  const total = minutes(ms);
  if (total < 60) return `${total} min`;
  if (total < 2_880) return `${Math.floor(total / 60)} h ${total % 60} min`;
  return `${Math.floor(total / 1_440)} d ${Math.floor((total % 1_440) / 60)} h`;
};

export const REASON_TEXT = {
  en: {
    timeout: "it did not answer in time",
    connection: "the connection failed",
    dns: "its name was not found",
    tls: "its TLS certificate or connection is not valid",
    http_error: "the server in front of it answered with an error",
    redirect: "its address redirects to another one",
    not_pulso: "something that is not Pulso answered",
    database: "it answers, but cannot read its database",
    background: "it answers, but its alerts or its monitors stopped working",
  },
  es: {
    timeout: "no respondió a tiempo",
    connection: "falló la conexión",
    dns: "no se encontró su nombre",
    tls: "su certificado o su conexión TLS no es válida",
    http_error: "el servidor que tiene delante respondió con un error",
    redirect: "su dirección redirige a otra",
    not_pulso: "respondió algo que no es Pulso",
    database: "responde, pero no puede leer su base de datos",
    background: "responde, pero sus alertas o sus monitores dejaron de funcionar",
  },
};
const TEXT = {
  en: {
    pulso_down: { down: "Pulso is down", stalled: "Pulso stopped sending alerts" },
    pulso_still_down: { down: "Pulso is still down", stalled: "Pulso still does not send alerts" },
    pulso_recovered: { down: "Pulso is back", stalled: "Pulso sends alerts again" },
    test: "Test of the Pulso probe",
    testLine: "The messages of the probe reach this destination.",
    why: "What the probe sees",
    since: (at) => `Since ${at}`,
    again: "It had come back less than 30 minutes before.",
    meanwhile: "Until it is back, Pulso does not send its own alerts, and it may not receive data from your apps.",
    was: (from, to, ms) => `From ${from} to ${to}, ${ms}`,
    seen: "Seen from",
    open: "Open Pulso",
  },
  es: {
    pulso_down: { down: "Pulso está caído", stalled: "Pulso dejó de enviar alertas" },
    pulso_still_down: { down: "Pulso sigue caído", stalled: "Pulso sigue sin enviar alertas" },
    pulso_recovered: { down: "Pulso volvió", stalled: "Pulso vuelve a enviar alertas" },
    test: "Prueba de la sonda de Pulso",
    testLine: "Los mensajes de la sonda llegan a este destino.",
    why: "Lo que ve la sonda",
    since: (at) => `Desde ${at}`,
    again: "Había vuelto menos de 30 minutos antes.",
    meanwhile: "Hasta que vuelva, Pulso no envía sus propias alertas y puede que no reciba datos de tus apps.",
    was: (from, to, ms) => `De ${from} a ${to}, ${ms}`,
    seen: "Visto desde",
    open: "Abrir Pulso",
  },
};

export const describe = ({ kind, facts }, locale, name) => {
  const t = TEXT[locale];
  const lines = [];
  if (kind === "test") lines.push(t.testLine);
  else {
    const reason = REASON_TEXT[locale][facts.reason] + (facts.status && facts.status !== 200 ? ` (HTTP ${facts.status})` : "");
    lines.push(`${t.why}: ${reason}`);
    if (facts.endedAt === null) {
      lines.push(t.since(time(facts.startedAt)));
      if (facts.again) lines.push(t.again);
      if (facts.outageKind === "down") lines.push(t.meanwhile);
    } else lines.push(t.was(time(facts.startedAt), time(facts.endedAt), span(facts.endedAt - facts.startedAt)));
  }
  if (name) lines.push(`${t.seen}: ${name}`);
  return { title: kind === "test" ? t.test : t[kind][facts.outageKind], lines, open: t.open };
};

const slackEscape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const discordEscape = (s) => s.replace(/([\\*_~`|[\]()<>#@])/g, "\\$1");

/** The request that carries a message to its destination. */
export const render = (d, message, { endpoint, name, now }) => {
  const { title, lines, open } = describe(message, d.locale, name);
  const json = { "content-type": "application/json", "user-agent": "Pulso-Probe/1" };
  const calm = message.kind === "pulso_recovered" || message.kind === "test";
  switch (d.type) {
    case "webhook": {
      const body = JSON.stringify({
        type: "pulso.alert",
        version: 1,
        id: message.id,
        kind: message.kind,
        // Not one of the apps of the server: this is about Pulso itself.
        app: { id: "pulso", name: "Pulso" },
        title,
        text: lines.join("\n"),
        facts: { ...message.facts, probe: name },
        url: endpoint,
        at: now,
      });
      const headers = { ...json, "x-pulso-delivery": message.id, "x-pulso-timestamp": String(now) };
      if (d.secret)
        headers["x-pulso-signature"] = `sha256=${createHmac("sha256", d.secret).update(`${now}.${body}`).digest("hex")}`;
      return { url: d.url, headers, body };
    }
    case "slack": {
      const section = (text) => ({ type: "section", text: { type: "mrkdwn", text, verbatim: true } });
      return {
        url: d.url,
        headers: json,
        body: JSON.stringify({
          text: slackEscape([title, lines[0]].join("\n")),
          blocks: [
            { type: "header", text: { type: "plain_text", text: title } },
            section(lines.map(slackEscape).join("\n")),
            section(`<${endpoint}|${slackEscape(open)}>`),
          ],
        }),
      };
    }
    case "discord": {
      const url = new URL(d.url);
      url.searchParams.set("wait", "true");
      return {
        url: url.href,
        headers: json,
        body: JSON.stringify({
          username: "Pulso",
          allowed_mentions: { parse: [] },
          embeds: [
            {
              title,
              description: `${lines.map(discordEscape).join("\n")}\n${open}: ${endpoint}`,
              timestamp: new Date(now).toISOString(),
              color: calm ? 0x2e9e6b : 0xd64545,
            },
          ],
        }),
      };
    }
    case "telegram":
      return {
        url: `https://api.telegram.org/bot${d.botToken}/sendMessage`,
        headers: json,
        body: JSON.stringify({
          chat_id: d.chatId,
          ...(d.threadId ? { message_thread_id: d.threadId } : {}),
          text: `${title}\n${lines.join("\n")}\n\n${open}: ${endpoint}`,
          entities: [{ type: "bold", offset: 0, length: title.length }],
          link_preview_options: { is_disabled: true },
        }),
      };
    default:
      return {
        url: d.endpoint,
        headers: { ...json, authorization: `Bearer ${d.apiKey}`, "idempotency-key": `${message.id}-${d.id}` },
        body: JSON.stringify({
          from: d.from,
          to: d.to,
          subject: `[Pulso] ${title}`,
          text: [...lines, "", `${open}: ${endpoint}`].join("\n"),
        }),
      };
  }
};

/** Sends a message once. `error` is a status or a reason, never what the other side said. `wait` is in milliseconds. */
export const deliver = async (destination, message, context) => {
  const answer = await send({ ...render(destination, message, context), method: "POST", timeoutMs: 10_000 });
  if (answer.failed) return { ok: false, error: answer.failed };
  if (answer.status >= 200 && answer.status < 300) return { ok: true };
  const asked = Number(answer.headers["retry-after"] ?? parseJson(answer.body ?? "")?.parameters?.retry_after);
  return { ok: false, error: `HTTP ${answer.status}`, ...(asked > 0 ? { wait: asked * 1000 } : {}) };
};
