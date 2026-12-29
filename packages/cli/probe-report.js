// What the probe tells Pulso once it answers: that the probe is alive, and the outages that Pulso could not see. Times go
// as "so long ago", because the clocks of both machines may differ. See protocol/probes.md.
import { parseJson, send } from "./probe-http.js";

/** Pulso refuses longer lists. The rest go in the next report. */
const PER_REPORT = 10;
const MAX_AGO_MS = 400 * 86_400_000;
export const REPORT_EVERY_MS = 5 * 60_000;

export const reportOf = (state, { check, everyMs, pausedUntil }, now) => {
  const ago = (at) => Math.min(Math.max(now - at, 0), MAX_AGO_MS);
  return {
    version: 1,
    sentAt: now,
    everySeconds: Math.round(everyMs / 1000),
    state: check.type,
    pausedForSeconds: pausedUntil === null ? null : Math.ceil((pausedUntil - now) / 1000),
    outages: state.reports.slice(0, PER_REPORT).map((o) => ({
      id: o.id,
      kind: o.kind,
      reason: o.reason,
      startedAgoMs: ago(o.startedAt),
      lastFailureAgoMs: ago(o.lastFailureAt),
      endedAgoMs: ago(o.endedAt),
      upMs: Math.min(o.upMs, MAX_AGO_MS),
    })),
  };
};

/** Sends one report, and forgets the outages that Pulso took. Answers what went wrong, or null. */
export const report = async (state, context, { endpoint, token, timeoutMs, now }) => {
  const body = reportOf(state, context, now);
  const answer = await send({
    url: `${endpoint}/v1/probe/report`,
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "user-agent": "Pulso-Probe/1" },
    body: JSON.stringify(body),
    timeoutMs,
  });
  if (answer.failed) return answer.failed;
  if (answer.status !== 200) return `HTTP ${answer.status}`;
  const accepted = parseJson(answer.body ?? "")?.accepted;
  if (!Array.isArray(accepted)) return "not_pulso";
  state.reports = state.reports.filter((o) => !accepted.includes(o.id));
  state.lastReportAt = now;
  return null;
};
