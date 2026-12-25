// The platform tools that resolve native stacks: finding them, running them and reading what they print.

export interface Toolchain {
  /** Command and leading arguments that run R8 retrace: `retrace` or `java -cp r8.jar ...Retrace`. */
  retrace: string[] | null;
  /** llvm-symbolizer (any platform) or atos (macOS) for Apple frames. */
  symbolizer: { kind: "llvm" | "atos"; command: string } | null;
  /** Optional swift-demangle, used after llvm-symbolizer, which does not demangle Swift names. */
  swiftDemangle: string | null;
}

const which = (name: string) => Bun.which(name);

/**
 * Finds the toolchain from PULSO_RETRACE, PULSO_R8_JAR (with PULSO_JAVA or java), PULSO_SYMBOLIZER and
 * PULSO_SWIFT_DEMANGLE, then from the PATH. A missing tool leaves that platform's stacks as sent.
 */
export const resolveToolchain = (env: Record<string, string | undefined> = process.env): Toolchain => {
  const set = (name: string) => env[name]?.trim() || undefined;
  const jar = set("PULSO_R8_JAR");
  const exists = (path: string) => Bun.file(path).size > 0;
  const java = set("PULSO_JAVA") ?? which("java");
  const retraceBin = set("PULSO_RETRACE") ?? (jar ? undefined : which("retrace"));
  const retrace = retraceBin
    ? [retraceBin]
    : jar && java && exists(jar)
      ? [java, "-cp", jar, "com.android.tools.r8.retrace.Retrace"]
      : null;
  const symbolizer =
    set("PULSO_SYMBOLIZER") ?? which("llvm-symbolizer") ?? (process.platform === "darwin" ? which("atos") : null);
  return {
    retrace,
    symbolizer: symbolizer ? { kind: /(^|[/\\])atos$/.test(symbolizer) ? "atos" : "llvm", command: symbolizer } : null,
    swiftDemangle: set("PULSO_SWIFT_DEMANGLE") ?? which("swift-demangle"),
  };
};

/** What the dashboard shows about the toolchain. Never paths, which reveal the server's layout. */
export const describeToolchain = (t: Toolchain) => ({
  retrace: t.retrace !== null,
  symbolizer: t.symbolizer ? (t.symbolizer.kind === "atos" ? "atos" : "llvm-symbolizer") : null,
});

const MAX_OUTPUT = 4_000_000;

/** Runs a tool without a shell. Stack text goes through stdin so it never lands on disk. */
export const run = async (command: string[], options: { timeoutMs: number; stdin?: string }) => {
  const proc = Bun.spawn(command, {
    stdin: new TextEncoder().encode(options.stdin ?? ""),
    stdout: "pipe",
    stderr: "ignore",
    timeout: options.timeoutMs,
  });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`${command[0]} exited with ${code}`);
  return out.slice(0, MAX_OUTPUT);
};

/** Allows `limit` tool processes at once, so a burst of dashboard reads cannot fork without bound. */
export const semaphore = (limit: number) => {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
};

export type Resolved = { fn: string; file: string | null; line: number | null };

/** Parses `atos -i` output: one group per address, inlined frames first, groups ended by a blank line. */
export const parseAtos = (output: string, count: number): (Resolved[] | null)[] => {
  const groups = output.replace(/\r/g, "").split(/\n\n/);
  return Array.from({ length: count }, (_, i) => {
    const lines = (groups[i] ?? "").split("\n").filter((l) => l.trim());
    const frames = lines.flatMap((line): Resolved[] => {
      const withFile = /^(.*) \(in .+?\) \((.+):(\d+)\)$/.exec(line);
      if (withFile) return [{ fn: withFile[1]!, file: withFile[2]!, line: Number(withFile[3]) }];
      const symbol = /^(.*) \(in .+?\)( \+ \d+)?$/.exec(line);
      return symbol ? [{ fn: symbol[1]!, file: null, line: null }] : [];
    });
    return frames.length ? frames : null;
  });
};

/**
 * Parses `llvm-symbolizer --output-style=JSON`, inlined frames first. LLVM 13 to 18 print one object per
 * line; newer versions print one array for every address given on the command line.
 */
export const parseLlvm = (output: string, count: number): (Resolved[] | null)[] => {
  let entries: unknown[] = [];
  try {
    const trimmed = output.trim();
    entries = trimmed.startsWith("[")
      ? (JSON.parse(trimmed) as unknown[])
      : trimmed
          .split("\n")
          .filter((l) => l.trim().startsWith("{"))
          .map((l) => JSON.parse(l) as unknown);
  } catch {
    entries = [];
  }
  return Array.from({ length: count }, (_, i) => {
    const symbols = (entries[i] as { Symbol?: Record<string, unknown>[] } | undefined)?.Symbol ?? [];
    const frames = symbols
      .filter((s) => typeof s.FunctionName === "string" && s.FunctionName !== "??" && s.FunctionName !== "")
      .map((s) => ({
        fn: s.FunctionName as string,
        file: typeof s.FileName === "string" && s.FileName ? s.FileName : null,
        line: typeof s.Line === "number" && s.Line > 0 ? s.Line : null,
      }));
    return frames.length ? frames : null;
  });
};
