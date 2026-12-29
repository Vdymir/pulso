// One trace with both sides (apps/server/src/distributed-trace-schemas.ts).
import type { BackendKind } from "./backend-traces.ts";

interface Joined {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  offsetMs: number;
  durationMs: number;
  status: "ok" | "error" | null;
  attrs: Record<string, string | number | boolean>;
}
export interface JoinedAppSpan extends Joined {
  side: "app";
  platform: string | null;
  appVersion: string | null;
  sessionId: string | null;
}
export interface JoinedBackendSpan extends Joined {
  side: "backend";
  service: string;
  environment: string;
  version: string | null;
  kind: BackendKind;
  /** How its place under its parent is known. */
  placed: "clock" | "centered" | "start";
}
export type JoinedSpan = JoinedAppSpan | JoinedBackendSpan;

export interface JoinedRequest {
  spanId: string;
  name: string;
  method: string | null;
  host: string | null;
  path: string | null;
  /** 0 when there was no answer. */
  httpStatus: number | null;
  durationMs: number;
  propagated: boolean | null;
  session: { id: string; userKey: string } | null;
  backend:
    | {
        state: "received";
        services: string[];
        entries: number;
        spans: number;
        errors: number;
        durationMs: number;
        outsideMs: number | null;
        answer: string;
      }
    | { state: "not_received"; reasons: string[] };
}
export interface DistributedTrace {
  traceId: string;
  app: { startedAt: number; spans: number; omittedSpans: number; repeatedSpans: number } | null;
  backend: { spans: number; omittedSpans: number; services: string[] } | null;
  durationMs: number;
  requests: JoinedRequest[];
  spans: JoinedSpan[];
  unlinked: { startedAt: number; durationMs: number; reasons: string[]; spans: JoinedBackendSpan[] } | null;
}
