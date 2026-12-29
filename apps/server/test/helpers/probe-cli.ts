// The parts of `pulso probe`, which is plain JavaScript without types, and local servers for it to look at.
import type { ProbeReport } from "../../src/probe-schemas.ts";

const load = (name: string): Promise<any> => import(new URL(`../../../../packages/cli/${name}.js`, import.meta.url).href);
export const CLI = new URL("../../../../packages/cli/index.js", import.meta.url).pathname;
export const check = await load("probe-check");
export const config = await load("probe-config");
export const message = await load("probe-message");
export const reports = (await load("probe-report")) as {
  reportOf: (state: unknown, context: unknown, now: number) => ProbeReport;
};
export const runs = await load("probe-run");
export const states = await load("probe-state");
export const tracker = await load("probe-tracker");

export const ok = { type: "ok", reason: null, status: 200 };
export const down = { type: "down", reason: "timeout", status: null };
export const stalled = { type: "stalled", reason: "background", status: 200 };
export const unknown = { type: "unknown", reason: "dns", status: null };
export const tr = (en: string) => en;
