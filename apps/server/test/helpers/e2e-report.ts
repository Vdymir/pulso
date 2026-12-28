// A `report.json` of E2E 0.26.1 with @e2e-dev/mobile 0.13.1, with the fields that real runs on iOS and Android wrote.
import { randomUUIDv7 } from "bun";

export interface RunOptions {
  project?: string;
  digest?: string;
  version?: string;
  platform?: string;
  /** The line of the `expect`, or none. */
  line?: number | undefined;
  isFailed?: boolean;
  status?: string;
  attempts?: number;
  /** Whether a step passed before. */
  isAlive?: boolean;
  category?: string;
  code?: string;
  phase?: string;
  locator?: string;
  /** The text of the screen when it failed. It has the error by default. */
  screen?: string;
  message?: string;
  isTampered?: boolean;
  isExpected?: boolean;
  isAgent?: boolean;
  isPartial?: boolean;
  hasError?: boolean;
}

const FILE = "tests/regression.e2e.ts";

/** Writes a run in a folder, as `e2e run --output` does. */
export const e2eReport = async (dir: string, options: RunOptions) => {
  const { line, isFailed = false, isAlive = true, platform = "ios", code = "ASSERTION_FAILED", attempts = 1 } = options;
  const { locator = 'getByText("Paid 40")', category = "test", phase = "body" } = options;
  const status = options.status ?? (isFailed ? "failed" : "passed");
  const screen = `#root screen\n #n1 text "${options.screen ?? options.message}"\n`;
  const name = "issue/attempt-1/screen-at-failure.txt";
  if (isFailed) await Bun.write(`${dir}/results/${name}`, options.isTampered ? "other" : screen, { createPath: true });
  const sha256 = new Bun.CryptoHasher("sha256").update(screen).digest("hex");
  const isAssertion = code === "ASSERTION_FAILED";
  const error = { category, code, message: `${code}: ${locator}`, retryable: false, phase };
  const at = (n: number) => ({ source: { file: FILE, line: n, column: 3 } });
  const steps = [
    { kind: "app", api: "app.open", label: "", status: "passed", ...at(6) },
    ...(isAlive ? [{ kind: "locator", api: "locator.tap", label: "", status: "passed", ...at(7) }] : []),
    ...(options.isAgent ? [{ kind: "agent", api: "agent.act", label: "", status: "passed", ...at(8) }] : []),
    ...(line === undefined
      ? []
      : [
          isAssertion
            ? {
                kind: "assertion",
                api: "expect.toBeVisible",
                label: locator,
                status: isFailed ? "failed" : "passed",
                ...at(line),
              }
            : { kind: "locator", api: "locator.tap", label: "", status: "failed", ...at(8) },
        ]),
  ];
  const attempt = {
    id: randomUUIDv7(),
    index: 0,
    status: isFailed ? "failed" : "passed",
    steps,
    artifacts: isFailed ? [{ id: "screen", kind: "log", mediaType: "text/plain", path: name, sha256 }] : [],
    ...(isFailed
      ? {
          error: {
            ...error,
            details: { locator, expected: "visible", observed: "no node" },
            ...at(isAssertion ? (line ?? 1) : 8),
          },
          failure: { screen: "screen" },
        }
      : {}),
    ...(options.isExpected ? { expectedFailure: { reason: "expected to fail" } } : {}),
    secondaryErrors: [],
    cleanup: "complete",
  };
  const result = {
    kind: "test",
    titlePath: ["issue"],
    file: FILE,
    targetId: platform,
    platform,
    repeat: 0,
    selected: true,
    status,
    attempts: status === "skipped" ? [] : Array.from({ length: attempts }, () => attempt),
  };
  const run = {
    id: randomUUIDv7(),
    runner: { name: "e2e", version: options.version ?? "0.26.1" },
    status: isFailed ? "failed" : "passed",
    startedAt: "2026-12-28T22:56:38.665Z",
    finishedAt: "2026-12-28T22:56:53.483Z",
    project: { id: options.project, configDigest: options.digest ?? "b".repeat(64) },
    targets: [{ id: platform, platform, engine: { name: "mobile", version: "0.13.1", spiVersion: 1 } }],
    results: options.isPartial ? [result, result] : [result],
    errors: options.hasError ? [error] : [],
    usage: { modelTokens: 0 },
  };
  await Bun.write(`${dir}/report.json`, JSON.stringify({ schemaVersion: "report-1", run }), { createPath: true });
};
