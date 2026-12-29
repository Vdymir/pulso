// pulso probe: watches Pulso from another machine, and tells people by itself when Pulso cannot. It needs neither the
// source nor the database of Pulso. See docs/external-probes.md.
import { look } from "./probe-check.js";
import { createCensor, readConfig } from "./probe-config.js";
import { deliver, REASON_TEXT } from "./probe-message.js";
import { REPORT_EVERY_MS } from "./probe-report.js";
import { EXIT, run } from "./probe-run.js";
import { clearPause, loadState, MAX_PAUSE_MS, pausedUntil, setPause, statePath } from "./probe-state.js";

export const PROBE_OPTIONS = {
  once: { type: "boolean" },
  every: { type: "string" },
  interval: { type: "string" },
  timeout: { type: "string" },
  failures: { type: "string" },
  recoveries: { type: "string" },
  control: { type: "string" },
  state: { type: "string" },
  name: { type: "string" },
  for: { type: "string" },
};
const WATCH = ["once", "every", "interval", "timeout", "failures", "recoveries", "control", "state", "name"];
const COMMANDS = {
  watch: WATCH,
  test: ["timeout", "control", "name"],
  pause: ["for", "state"],
  resume: ["state"],
  status: ["state"],
};

export const probeUsage = (tr) =>
  [
    "pulso probe --endpoint URL [--interval 60 --timeout 10 --failures 3 --recoveries 2 --control URL,URL --name NAME --state FILE]",
    "pulso probe --endpoint URL --once [--every 1h …]",
    "pulso probe test --endpoint URL [--control URL --name NAME]",
    "pulso probe pause --endpoint URL --for 2h [--state FILE]",
    "pulso probe resume|status --endpoint URL [--state FILE]",
    "  " +
      tr(
        "It watches Pulso from another machine. It reads PULSO_PROBE_DESTINATIONS and, to report to Pulso, PULSO_PROBE_TOKEN, or the files of PULSO_PROBE_DESTINATIONS_FILE and PULSO_PROBE_TOKEN_FILE. With --once: 0 up, 2 down, 3 no network, 1 error.",
        "Vigila Pulso desde otra máquina. Lee PULSO_PROBE_DESTINATIONS y, para informar a Pulso, PULSO_PROBE_TOKEN, o los archivos de PULSO_PROBE_DESTINATIONS_FILE y PULSO_PROBE_TOKEN_FILE. Con --once: 0 activo, 2 caído, 3 sin red, 1 error.",
      ),
  ].join("\n");

/** A whole number of a flag, or its default. */
const numberOf = (values, name, { min, max, start }, tr) => {
  if (values[name] === undefined) return start;
  const n = /^\d{1,6}$/.test(values[name]) ? Number(values[name]) : NaN;
  if (!(n >= min && n <= max))
    throw Error(tr(`Expected --${name} from ${min} to ${max}`, `Se espera --${name} de ${min} a ${max}`));
  return n;
};
/** "30m", "2h" or "1d", in milliseconds. */
const durationOf = (value, name, max, tr) => {
  const [, n, unit] = /^(\d{1,4})([mhd])$/.exec(value ?? "") ?? [];
  const ms = Number(n) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[unit ?? "m"];
  if (!(ms > 0 && ms <= max))
    throw Error(
      tr(
        `Expected --${name} such as 30m, 2h or 1d, up to ${max / 86_400_000}d`,
        `Se espera --${name} como 30m, 2h o 1d, hasta ${max / 86_400_000}d`,
      ),
    );
  return ms;
};

const checkFlags = (positionals, values, tr) => {
  const command = positionals[1] ?? "watch";
  if (positionals.length > 2 || (positionals[1] !== undefined && command === "watch") || !Object.hasOwn(COMMANDS, command))
    throw Error(probeUsage(tr));
  const extra = Object.keys(values).find((name) => !["lang", "endpoint", ...COMMANDS[command]].includes(name));
  if (extra) throw Error(tr(`probe does not take --${extra} here`, `probe no admite --${extra} aquí`));
  if (!values.endpoint) throw Error(probeUsage(tr));
  if (values.every !== undefined && !values.once) throw Error(tr("--every goes with --once", "--every va con --once"));
  return command;
};

const utc = (at) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const test = async (config, { tr, print, warn }) => {
  const check = await look(config);
  const why = check.reason ? `: ${tr(REASON_TEXT.en[check.reason], REASON_TEXT.es[check.reason])}` : "";
  const says = {
    ok: tr("Pulso answers", "Pulso responde"),
    down: tr("Pulso fails", "Pulso falla") + why,
    stalled: tr("Pulso fails", "Pulso falla") + why,
    unknown: tr("Neither Pulso nor a control answers", "No responden ni Pulso ni ningún control"),
  };
  (check.type === "ok" ? print : warn)(says[check.type]);
  const now = Date.now();
  const message = { id: `test-${now}`, kind: "test", facts: {} };
  const results = await Promise.all(
    config.destinations.map((d) => deliver(d, message, { endpoint: config.endpoint, name: config.name, now })),
  );
  config.destinations.forEach(({ id }, i) =>
    results[i].ok
      ? print(tr(`${id} took the test`, `${id} recibió la prueba`))
      : warn(tr(`${id} did not take the test`, `${id} no recibió la prueba`) + `: ${results[i].error}`),
  );
  return check.type === "ok" && results.every((r) => r.ok) ? EXIT.up : EXIT.error;
};

const status = (path, endpoint, { tr, print, warn }) => {
  const now = Date.now();
  const state = loadState(path, endpoint, { now, tr, warn });
  const { outage } = state;
  const until = pausedUntil(path, now);
  print(
    outage
      ? tr(`Down since ${utc(outage.startedAt)}: `, `Caído desde ${utc(outage.startedAt)}: `) +
          tr(REASON_TEXT.en[outage.reason], REASON_TEXT.es[outage.reason])
      : tr("No outage", "Sin caídas"),
  );
  if (until !== null) print(tr(`Messages are held until ${utc(until)}`, `Los mensajes se retienen hasta ${utc(until)}`));
  if (state.lastReportAt !== null)
    print(tr(`Last report to Pulso: ${utc(state.lastReportAt)}`, `Último informe a Pulso: ${utc(state.lastReportAt)}`));
  if (state.reports.length > 0)
    print(
      tr(`Outages that Pulso has to receive: ${state.reports.length}`, `Caídas que Pulso debe recibir: ${state.reports.length}`),
    );
};

/** Answers the exit code. */
export const probe = async ({ positionals, values, endpointOf, tr }) => {
  const command = checkFlags(positionals, values, tr);
  const endpoint = endpointOf(values.endpoint);
  const path = statePath({ state: values.state, endpoint });
  let censor = String;
  // With the time: this is read in the log of a service.
  const line = (text) => `${new Date().toISOString()} ${censor(text)}`;
  const print = (text) => console.log(line(text));
  const warn = (text) => console.error(line(text));
  if (command === "resume") {
    clearPause(path);
    print(tr("Messages are sent again", "Los mensajes se envían de nuevo"));
    return EXIT.up;
  }
  if (command === "pause") {
    const until = Date.now() + durationOf(values.for, "for", MAX_PAUSE_MS, tr);
    setPause(path, until);
    print(
      tr(`No messages until ${utc(until)}. The probe still looks.`, `Sin mensajes hasta ${utc(until)}. La sonda sigue mirando.`),
    );
    return EXIT.up;
  }
  if (command === "status") {
    status(path, endpoint, { tr, print, warn });
    return EXIT.up;
  }
  const seconds = (name, limits) => numberOf(values, name, limits, tr) * 1000;
  const intervalMs = seconds("interval", { min: 5, max: 3600, start: 60 });
  const numbers = {
    intervalMs,
    timeoutMs: seconds("timeout", { min: 1, max: 60, start: 10 }),
    failures: numberOf(values, "failures", { min: 2, max: 10, start: 3 }, tr),
    recoveries: numberOf(values, "recoveries", { min: 1, max: 10, start: 2 }, tr),
    // How often Pulso should hear from this probe.
    everyMs: values.once ? durationOf(values.every ?? "1h", "every", 7 * 86_400_000, tr) : Math.max(intervalMs, REPORT_EVERY_MS),
  };
  const config = readConfig({ values, endpoint, numbers, tr, warn });
  censor = createCensor(config);
  if (["localhost", "127.0.0.1", "[::1]"].includes(new URL(endpoint).hostname))
    warn(
      tr(
        "The probe is on the machine of Pulso, so it cannot tell when that machine is down",
        "La sonda está en la máquina de Pulso, así que no puede avisar si esa máquina se cae",
      ),
    );
  try {
    return command === "test" ? await test(config, { tr, print, warn }) : await run({ config, path, values, tr, print, warn });
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- the original error could still hold a secret
    throw Error(censor(error?.message ?? "error"));
  }
};
