// External probes of the server (apps/server/src/probe-schemas.ts).

export interface ProbeOutage {
  id: string;
  /** `stalled`: Pulso answered, but its alerts or monitors had stopped. */
  kind: "down" | "stalled";
  /** Such as "timeout". A newer server may send ones this dashboard does not know. */
  reason: string;
  startedAt: number;
  lastFailureAt: number;
  endedAt: number;
  /** Of that time, how much it did answer. */
  upMs: number;
  receivedAt: number;
}

export interface Probe {
  id: string;
  name: string;
  prefix: string;
  destinations: string[];
  createdAt: number;
  createdBy: string | null;
  state: "waiting" | "reporting" | "silent";
  lastReportAt: number | null;
  everySeconds: number | null;
  pausedUntil: number | null;
  /** How far ahead the clock of the probe is. */
  clockOffsetMs: number | null;
  /** The newest first. */
  outages: ProbeOutage[];
}

/** What GET /api/probes returns. */
export interface ProbesReport {
  probes: Probe[];
  destinations: { id: string; name: string; type: string }[];
}

/** What creating a probe or replacing its credential returns. */
export interface ProbeSecret {
  probe: Probe;
  secret: string;
}
