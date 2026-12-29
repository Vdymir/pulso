// Runs the probe: one round after another, or a single one that ends with an exit code.
import { look } from "./probe-check.js";
import { deliver, REASON_TEXT } from "./probe-message.js";
import { report, REPORT_EVERY_MS } from "./probe-report.js";
import { loadState, lockState, pausedUntil, saveState } from "./probe-state.js";
import { createTracker, dueMessages, settleMessage } from "./probe-tracker.js";

/** While something is about to be confirmed, looks come at most this far apart. */
const CONFIRM_MS = 20_000;
/** How long to wait for a probe that may have died with the lock: a bit more than it takes to know. */
const PATIENCE_MS = 75_000;
const ONCE_PATIENCE_MS = 15_000;

export const EXIT = { up: 0, error: 1, down: 2, unknown: 3 };

/**
 * One look and everything that follows from it. The state is saved in `path` before and after each thing that leaves the
 * machine.
 */
export const createRounds = ({ config, path, state, tr, print, warn, now = Date.now, looks = look }) => {
  const { destinations, failures, recoveries, intervalMs, everyMs, token } = config;
  const tracker = createTracker(state, { failures, recoveries, maxGapMs: Math.max(3 * intervalMs, 5 * 60_000) });
  let saved = "";
  let lastWord = null;
  let lastTry = null;

  const save = () => {
    const text = JSON.stringify(state);
    if (text === saved) return;
    saveState(path, state);
    saved = text;
  };
  /** Such as with a full disk. What the probe knows is still in memory, and telling it matters more. */
  const trySave = () => {
    try {
      save();
    } catch (error) {
      warn(tr("The state could not be saved", "No se pudo guardar el estado") + `: ${error?.code ?? "error"}`);
    }
  };

  const say = (check) => {
    const word = `${check.type} ${check.reason ?? ""} ${check.status ?? ""}`;
    if (word === lastWord) return;
    lastWord = word;
    const why = check.reason && tr(REASON_TEXT.en[check.reason], REASON_TEXT.es[check.reason]);
    const status = check.status && check.status !== 200 ? ` (HTTP ${check.status})` : "";
    print(
      check.type === "ok"
        ? tr("Pulso answers", "Pulso responde")
        : check.type === "unknown"
          ? tr(
              "This probe has no network, so it says nothing about Pulso",
              "Esta sonda no tiene red, así que no dice nada de Pulso",
            )
          : `${tr("Pulso fails", "Pulso falla")}: ${why}${status}`,
    );
  };

  /** Sends what is due. Answers how many messages did not arrive. */
  const tell = async (check) => {
    // Without network nothing would arrive, and nobody knows how Pulso is now.
    if (check.type === "unknown" || pausedUntil(path, now()) !== null) return 0;
    const due = dueMessages(state, destinations, now());
    const results = await Promise.all(
      due.map((message) =>
        deliver(
          destinations.find((d) => d.id === message.destination),
          message,
          { endpoint: config.endpoint, name: config.name, now: now() },
        ),
      ),
    );
    due.forEach((message, i) => {
      const result = results[i];
      settleMessage(state, message, result, now());
      if (result.ok) print(tr(`Told ${message.destination}: `, `Avisado ${message.destination}: `) + message.kind);
      else
        warn(
          tr(`${message.destination} did not take the message`, `${message.destination} no recibió el mensaje`) +
            `: ${result.error}`,
        );
    });
    return results.filter((r) => !r.ok).length;
  };

  /** Tells Pulso, when it answers and it is time. */
  const inform = async (check, force) => {
    if (!token || (check.type !== "ok" && check.type !== "stalled")) return;
    const at = now();
    const waiting = state.reports.length > 0 ? 30_000 : REPORT_EVERY_MS;
    if (!force && lastTry !== null && at >= lastTry && at - lastTry < waiting) return;
    lastTry = at;
    const context = { check, everyMs, pausedUntil: pausedUntil(path, at) };
    const wrong = await report(state, context, { ...config, now: at });
    if (wrong === "HTTP 401")
      warn(
        tr(
          "Pulso does not know the credential of this probe: it was replaced or deleted",
          "Pulso no conoce la credencial de esta sonda: se reemplazó o se borró",
        ),
      );
    else if (wrong && wrong !== "HTTP 429")
      warn(tr("Pulso did not take the report", "Pulso no aceptó el informe") + `: ${wrong}`);
  };

  const round = async () => {
    const check = await looks(config);
    tracker.observe(check, now());
    say(check);
    trySave();
    const lost = await tell(check);
    trySave();
    return { check, lost };
  };

  return {
    round,
    inform: async (check, force = false) => {
      await inform(check, force);
      trySave();
    },
    save,
    isConfirming: tracker.isConfirming,
  };
};

/** Looks until it is sure of the answer. */
export const once = async (rounds, { config, state, sleep }) => {
  const { failures, recoveries, intervalMs } = config;
  let result;
  for (let i = 0; i < failures + recoveries; i++) {
    if (i > 0) await sleep(Math.min(intervalMs, CONFIRM_MS));
    result = await rounds.round();
    if (result.check.type !== "unknown" && !rounds.isConfirming()) break;
    // The network of the probe gets as many chances as Pulso.
    if (result.check.type === "unknown" && i + 1 >= failures) break;
  }
  await rounds.inform(result.check, true);
  if (result.lost > 0) return EXIT.error;
  if (result.check.type === "unknown") return EXIT.unknown;
  if (result.check.type === "ok") return EXIT.up;
  // It failed only some of the times.
  return state.outage === null ? EXIT.unknown : EXIT.down;
};

export const run = async ({ config, path, values, tr, print, warn }) => {
  const lock = await lockState(path, values.once ? ONCE_PATIENCE_MS : PATIENCE_MS);
  if (!lock) throw Error(tr(`Another probe is using ${path}`, `Otra sonda está usando ${path}`));
  let wake = null;
  let stopped = false;
  const stop = () => {
    // The second time, without waiting for what it is doing.
    if (stopped) process.exit(EXIT.error);
    stopped = true;
    wake?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const sleep = (ms) =>
    new Promise((done) => {
      if (stopped) return done();
      const timer = setTimeout(done, ms);
      wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  try {
    const state = loadState(path, config.endpoint, { now: Date.now(), tr, warn });
    const rounds = createRounds({ config, path, state, tr, print, warn });
    // Before the first message: a probe that cannot remember would repeat it in every run.
    rounds.save();
    if (values.once) return await once(rounds, { config, state, sleep });
    print(tr(`Watching ${config.endpoint}. State in ${path}`, `Vigilando ${config.endpoint}. Estado en ${path}`));
    while (!stopped) {
      if (!lock.isMine()) throw Error(tr(`Another probe took ${path}`, `Otra sonda tomó ${path}`));
      const { check } = await rounds.round();
      await rounds.inform(check);
      const base = rounds.isConfirming() ? Math.min(config.intervalMs, CONFIRM_MS) : config.intervalMs;
      // Up to 10% sooner or later, so that many probes do not look together.
      await sleep(base * (0.9 + Math.random() * 0.2));
    }
    return EXIT.up;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    lock.release();
  }
};
