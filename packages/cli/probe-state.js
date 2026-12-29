// What the probe remembers between runs, in one file that only its user can read. It never holds a secret: destinations
// are there by ID. A lock keeps two probes from sharing it, and a second file holds the pause, so that somebody can set
// one while the probe runs.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { REASONS } from "./probe-check.js";
import { parseJson } from "./probe-http.js";
import { emptyState, MAX_REPORTS } from "./probe-tracker.js";

const MAX_BYTES = 262_144;
/** A lock that nobody renewed for this long belongs to a probe that died. */
const LOCK_STALE_MS = 60_000;
const LOCK_RENEW_MS = 10_000;
export const MAX_PAUSE_MS = 14 * 86_400_000;

export const statePath = (values) =>
  values.state
    ? resolve(values.state)
    : join(homedir(), ".pulso", `probe-${createHash("sha256").update(values.endpoint).digest("hex").slice(0, 12)}.json`);

const read = (path) => {
  try {
    if (statSync(path).size > MAX_BYTES) return { text: "" };
    return { text: readFileSync(path, "utf8") };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

/** Writes a whole file or none of it, and only for this user. */
const write = (path, value) => {
  const temporary = `${path}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  const file = openSync(temporary, "wx", 0o600);
  try {
    writeSync(file, JSON.stringify(value));
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
};

const isTime = (x) => Number.isSafeInteger(x) && x >= 0;
const isId = (x) => typeof x === "string" && /^[a-z0-9-]{1,64}$/.test(x);
const isObject = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
const isListOf = (x, check) => Array.isArray(x) && x.length <= 100 && x.every((item) => isObject(item) && check(item));
const isPart = (x) => isId(x.id) && ["down", "stalled"].includes(x.kind) && REASONS.includes(x.reason) && isTime(x.startedAt);
const isNotice = (x) => isObject(x) && typeof x.heard === "boolean" && [x.reminders, x.attempts, x.nextAt].every(isTime);
const isState = (x) =>
  isObject(x) &&
  x.version === 1 &&
  typeof x.endpoint === "string" &&
  (x.outage === null ||
    (isObject(x.outage) &&
      isPart(x.outage) &&
      isTime(x.outage.lastFailureAt) &&
      isTime(x.outage.upMs) &&
      (x.outage.status === null || isTime(x.outage.status)) &&
      (x.outage.okSince === null || isTime(x.outage.okSince)) &&
      typeof x.outage.again === "boolean" &&
      isObject(x.outage.notices) &&
      Object.values(x.outage.notices).every(isNotice))) &&
  [x.lastEndedAt, x.lastReportAt].every((at) => at === null || isTime(at)) &&
  isListOf(
    x.recoveries,
    (r) => isPart(r) && typeof r.destination === "string" && [r.endedAt, r.attempts, r.nextAt].every(isTime),
  ) &&
  isListOf(x.reports, (r) => isPart(r) && [r.lastFailureAt, r.endedAt, r.upMs].every(isTime)) &&
  x.reports.length <= MAX_REPORTS;

/** The clock went back since the file was written: what it says about the future happened now at the latest. */
const notAhead = (state, now) => {
  const past = (at) => (at === null ? null : Math.min(at, now));
  const { outage } = state;
  state.lastEndedAt = past(state.lastEndedAt);
  state.lastReportAt = past(state.lastReportAt);
  if (outage) {
    for (const key of ["startedAt", "lastFailureAt", "okSince"]) outage[key] = past(outage[key]);
    for (const notice of Object.values(outage.notices)) notice.nextAt = Math.min(notice.nextAt, now + 3_600_000);
  }
  for (const r of state.recoveries) Object.assign(r, { nextAt: Math.min(r.nextAt, now + 3_600_000), endedAt: past(r.endedAt) });
  for (const r of state.reports) for (const key of ["startedAt", "lastFailureAt", "endedAt"]) r[key] = past(r[key]);
  return state;
};

/** Reads the state. A file that makes no sense is put aside, and the probe starts over. */
export const loadState = (path, endpoint, { now, tr, warn }) => {
  const found = read(path);
  if (!found) return emptyState(endpoint);
  const state = parseJson(found.text);
  if (!isState(state)) {
    renameSync(path, `${path}.corrupt`);
    warn(
      tr(
        `The state file is damaged. It is now ${path}.corrupt, and the probe starts over.`,
        `El archivo de estado está dañado. Ahora es ${path}.corrupt, y la sonda empieza de cero.`,
      ),
    );
    return emptyState(endpoint);
  }
  if (state.endpoint !== endpoint)
    throw Error(
      tr(
        `${path} is the state of a probe of another server. Choose another file with --state.`,
        `${path} es el estado de una sonda de otro servidor. Elige otro archivo con --state.`,
      ),
    );
  return notAhead(state, now);
};
export const saveState = write;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const ageOf = (path) => {
  try {
    // In both directions: the clock may have changed.
    return Math.abs(Date.now() - statSync(path).mtimeMs);
  } catch {
    return null;
  }
};

/**
 * Takes the state file for this process, and keeps it until `release`. It waits `patienceMs` for another probe to
 * finish or to be known dead. Answers null when that one goes on.
 */
export const lockState = async (path, patienceMs) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const mine = randomUUID();
  const isMine = () => {
    try {
      return readFileSync(lock, "utf8") === mine;
    } catch {
      return false;
    }
  };
  const deadline = performance.now() + patienceMs;
  for (;;) {
    try {
      writeFileSync(lock, mine, { flag: "wx", mode: 0o600 });
      // Two probes can find the same dead lock. The one whose lock was taken away sees it here.
      await wait(100);
      if (isMine()) break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const age = ageOf(lock);
    if (age !== null && age > LOCK_STALE_MS) {
      rmSync(lock, { force: true });
      continue;
    }
    if (performance.now() >= deadline) return null;
    await wait(250);
  }
  const renewal = setInterval(() => {
    try {
      if (isMine()) utimesSync(lock, new Date(), new Date());
    } catch {
      // It is checked again before each round.
    }
  }, LOCK_RENEW_MS);
  renewal.unref();
  return {
    isMine,
    release: () => {
      clearInterval(renewal);
      if (isMine()) rmSync(lock, { force: true });
    },
  };
};

const pausePath = (path) => `${path}.pause`;
/** Until when messages are held, or null. A file that makes no sense holds nothing. */
export const pausedUntil = (path, now) => {
  let until;
  try {
    until = parseJson(read(pausePath(path))?.text ?? "null")?.until;
  } catch {
    return null;
  }
  return isTime(until) && until > now && until <= now + MAX_PAUSE_MS ? until : null;
};
export const setPause = (path, until) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  write(pausePath(path), { until });
};
export const clearPause = (path) => rmSync(pausePath(path), { force: true });
