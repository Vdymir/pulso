// @effect-diagnostics-next-line nodeBuiltinImport:off -- private modes and an atomic rename need node:fs.
import { mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { type DB, json as toJson, parse } from "./db.ts";
import { nowMillis, shortId } from "./util.ts";

/**
 * Native symbolication. Pulso keeps the stack an SDK sent and resolves it on read with the platform's
 * own tools: R8 `retrace` for obfuscated Android stacks and `llvm-symbolizer` or `atos` for Apple frames.
 * A debug file only applies to the exact build it came from: an R8 mapping to one app version and build
 * number, a dSYM slice to one Mach-O UUID.
 */

// ───────── Apple frames ─────────

/**
 * One Apple frame as SDKs send it (protocol/README.md): the image name, the offset of the instruction
 * from the start of the image's __TEXT segment, and the image's Mach-O UUID.
 */
export const APPLE_FRAME =
  /^(\s*)at (.+?) \+ 0x([0-9a-fA-F]{1,16}) \{([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12})\}\s*$/;

/** A Java or Kotlin frame, as `Throwable.printStackTrace` and Android ANR traces print it. */
const JVM_FRAME = /^\s*at [\w$.<>-]+\(.*\)\s*$/m;

export interface MachOSlice {
  arch: string;
  uuid: string;
  /** Virtual address of the __TEXT segment. Offsets in Apple frames are relative to it. */
  textVmaddr: bigint;
  fileType: number;
  bytes: Uint8Array;
}

const MH_DSYM = 0xa;
const LC_SEGMENT = 0x1;
const LC_SEGMENT_64 = 0x19;
const LC_UUID = 0x1b;

const ARCHS: Record<string, string> = {
  "7:3": "i386",
  "16777223:3": "x86_64",
  "16777223:8": "x86_64h",
  "12:9": "armv7",
  "12:11": "armv7s",
  "12:12": "armv7k",
  "16777228:0": "arm64",
  "16777228:1": "arm64",
  "16777228:2": "arm64e",
  "33554444:1": "arm64_32",
};

const formatUuid = (b: Uint8Array) => {
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const thinSlice = (bytes: Uint8Array): MachOSlice | null => {
  if (bytes.byteLength < 28) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const is64 = magic === 0xfeedfacf;
  if (!is64 && magic !== 0xfeedface) return null;
  const cpu = view.getUint32(4, true);
  const sub = view.getUint32(8, true) & 0x00ffffff;
  const fileType = view.getUint32(12, true);
  const count = view.getUint32(16, true);
  let offset = is64 ? 32 : 28;
  let uuid: string | null = null;
  let textVmaddr: bigint | null = null;
  for (let i = 0; i < count && offset + 8 <= bytes.byteLength; i++) {
    const cmd = view.getUint32(offset, true);
    const size = view.getUint32(offset + 4, true);
    if (size < 8 || offset + size > bytes.byteLength) return null;
    if (cmd === LC_UUID && size >= 24) uuid = formatUuid(bytes.subarray(offset + 8, offset + 24));
    if ((cmd === LC_SEGMENT_64 || cmd === LC_SEGMENT) && size >= 40) {
      const name = new TextDecoder().decode(bytes.subarray(offset + 8, offset + 24)).replace(/\0.*$/s, "");
      if (name === "__TEXT")
        textVmaddr = cmd === LC_SEGMENT_64 ? view.getBigUint64(offset + 24, true) : BigInt(view.getUint32(offset + 24, true));
    }
    offset += size;
  }
  if (!uuid || textVmaddr === null) return null;
  return { arch: ARCHS[`${cpu}:${sub}`] ?? `cpu${cpu}`, uuid, textVmaddr, fileType, bytes };
};

/** Splits a thin or universal Mach-O file into its slices. Returns an empty list for anything else. */
export const parseMachO = (bytes: Uint8Array): MachOSlice[] => {
  if (bytes.byteLength < 8) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, false);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const wide = magic === 0xcafebabf;
    const count = view.getUint32(4, false);
    // Java class files share the 0xcafebabe magic; their next word is a version, never a small count.
    if (count === 0 || count > 32) return [];
    const slices: MachOSlice[] = [];
    for (let i = 0; i < count; i++) {
      const at = 8 + i * (wide ? 32 : 20);
      if (at + (wide ? 32 : 20) > bytes.byteLength) return [];
      const start = wide ? Number(view.getBigUint64(at + 8, false)) : view.getUint32(at + 8, false);
      const size = wide ? Number(view.getBigUint64(at + 16, false)) : view.getUint32(at + 12, false);
      if (start + size > bytes.byteLength) return [];
      const slice = thinSlice(bytes.subarray(start, start + size));
      if (!slice) return [];
      slices.push(slice);
    }
    return slices;
  }
  const slice = thinSlice(bytes);
  return slice ? [slice] : [];
};

/** True for the DWARF companion file inside a .dSYM bundle, as opposed to the app binary itself. */
export const isDsym = (slice: MachOSlice) => slice.fileType === MH_DSYM;

// ───────── R8 mappings ─────────

export interface R8Mapping {
  /** R8's `pg_map_id`, a hash of the mapping that identifies one build. */
  mapId: string | null;
  compiler: string | null;
}

/** Recognizes an R8 or ProGuard mapping file: at least one `original -> obfuscated:` class line. */
export const parseR8 = (text: string): R8Mapping | null => {
  if (!/^[^\s#][^\n]* -> [^\n]+:\s*$/m.test(text)) return null;
  const header = (name: string) => new RegExp(`^# ${name}: (.+)$`, "m").exec(text)?.[1]?.trim() ?? null;
  const compiler = header("compiler");
  const version = header("compiler_version");
  return { mapId: header("pg_map_id"), compiler: compiler ? [compiler, version].filter(Boolean).join(" ") : null };
};

// ───────── Toolchain ─────────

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

// ───────── Symbolication ─────────

export type SymbolicationStatus =
  "symbolicated" | "partial" | "missing_debug_files" | "missing_build" | "toolchain_unavailable" | "failed";

export interface Symbolication {
  kind: "r8" | "dsym";
  status: SymbolicationStatus;
  /** The resolved stack, or null when it could not be resolved and the original stack stands. */
  stack: string | null;
  /** Apple images without an uploaded dSYM, as "Name UUID". System libraries never have one. */
  missing?: string[];
  /** Build an Android stack needs a mapping for. */
  release?: string | null;
  build?: string | null;
  /** Internal: a tool failed for part of the stack, so the answer is not cached. */
  retry?: boolean;
}

export interface NativeError {
  id: string;
  stack: string | null;
  platform: string | null;
  app_version: string | null;
  tags: Record<string, unknown> | null;
}

const MAX_OUTPUT = 4_000_000;

/** Runs a tool without a shell. Stack text goes through stdin so it never lands on disk. */
const run = async (command: string[], options: { timeoutMs: number; stdin?: string }) => {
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

const sha256 = (data: Uint8Array | string) => Bun.CryptoHasher.hash("sha256", data, "hex");

/** Allows `limit` tool processes at once, so a burst of dashboard reads cannot fork without bound. */
const semaphore = (limit: number) => {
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

type Resolved = { fn: string; file: string | null; line: number | null };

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

/** Source paths are build machine paths; the file name is what developers recognize and it reveals less. */
const shortFile = (file: string) => file.split(/[/\\]/).pop() || file;

const describe = (r: Resolved) => `${r.fn}${r.file ? ` (${shortFile(r.file)}${r.line ? `:${r.line}` : ""})` : ""}`;

export const createSymbolicator = (
  db: DB,
  options: { toolchain: Toolchain; cacheDir?: string; timeoutMs?: number; concurrency?: number; now?: () => number },
) => {
  const { toolchain } = options;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const limit = semaphore(options.concurrency ?? 2);
  const now = options.now ?? nowMillis;
  // Stored files are written once per content hash for the tools to read: into PULSO_SYMBOL_CACHE_DIR when
  // set (a private directory, such as one on the data volume), otherwise a per-process temporary directory.
  const scratch = options.cacheDir ?? `${tmpdir()}/pulso-symbols-${process.pid}-${shortId().replace(/[^\w]/g, "")}`;
  const written = new Map<string, Promise<string>>();

  const q = {
    insert: db.prepare(
      `INSERT INTO debug_files (id, app_id, kind, key, name, release, build, uuid, arch, text_vmaddr, map_id, size, sha256, uploaded_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (app_id, kind, key) DO UPDATE SET
         name = excluded.name, map_id = excluded.map_id, size = excluded.size, sha256 = excluded.sha256,
         uploaded_at = excluded.uploaded_at, payload = excluded.payload, text_vmaddr = excluded.text_vmaddr
       RETURNING id`,
    ),
    list: db.prepare(
      `SELECT id, kind, name, release, build, uuid, arch, map_id mapId, size, uploaded_at uploadedAt
       FROM debug_files WHERE app_id = ? ORDER BY uploaded_at DESC, rowid DESC LIMIT 500`,
    ),
    remove: db.prepare("DELETE FROM debug_files WHERE app_id = ? AND id = ? RETURNING kind, name, release, build, uuid, arch"),
    mapping: db.prepare("SELECT sha256, payload FROM debug_files WHERE app_id = ? AND kind = 'r8' AND release = ? AND build = ?"),
    dsym: db.prepare(
      "SELECT sha256, arch, text_vmaddr, payload FROM debug_files WHERE app_id = ? AND kind = 'dsym' AND uuid = ?",
    ),
    cached: db.prepare("SELECT result FROM symbolications WHERE app_id = ? AND error_id = ?"),
    cache: db.prepare("INSERT OR REPLACE INTO symbolications (app_id, error_id, result, created_at) VALUES (?, ?, ?, ?)"),
    invalidate: db.prepare("DELETE FROM symbolications WHERE app_id = ?"),
  };

  /** Writes a stored file once per content hash, readable only by the server's user. */
  const materialize = (sha: string, payload: Uint8Array) => {
    const path = `${scratch}/${sha}`;
    let pending = written.get(sha);
    if (!pending) {
      pending = (async () => {
        const file = Bun.file(path);
        // Write beside it and rename, so a tool never reads a half-written file.
        if (!(await file.exists()) || file.size !== payload.byteLength) {
          const partial = `${path}.${shortId().replace(/[^\w]/g, "")}.tmp`;
          await mkdir(scratch, { recursive: true, mode: 0o700 });
          await writeFile(partial, payload, { mode: 0o600 });
          await rename(partial, path);
        }
        return path;
      })();
      pending.catch(() => written.delete(sha));
      written.set(sha, pending);
    }
    return pending;
  };

  const save = (
    appId: string,
    file: {
      kind: "r8" | "dsym";
      name: string;
      release?: string | null;
      build?: string | null;
      uuid?: string | null;
      arch?: string | null;
      textVmaddr?: bigint | null;
      mapId?: string | null;
      payload: Uint8Array;
    },
  ) => {
    const sha = sha256(file.payload);
    const row = q.insert.get(
      shortId(),
      appId,
      file.kind,
      // One mapping per exact Android build, one dSYM per Mach-O UUID: a new upload replaces the old one.
      file.kind === "r8" ? `${file.release}\n${file.build}` : (file.uuid ?? ""),
      file.name,
      file.release ?? null,
      file.build ?? null,
      file.uuid ?? null,
      file.arch ?? null,
      file.textVmaddr === null || file.textVmaddr === undefined ? null : file.textVmaddr.toString(),
      file.mapId ?? null,
      file.payload.byteLength,
      sha,
      now(),
      file.payload,
    ) as { id: string };
    q.invalidate.run(appId);
    return row.id;
  };

  const remove = (appId: string, id: string) => {
    const row = q.remove.get(appId, id) as Record<string, unknown> | undefined;
    if (row) q.invalidate.run(appId);
    return row ?? null;
  };

  const retrace = async (appId: string, e: NativeError): Promise<Symbolication> => {
    const release = e.app_version;
    const build = typeof e.tags?.build === "string" ? e.tags.build : null;
    const base = { kind: "r8" as const, release, build };
    if (!release || !build) return { ...base, status: "missing_build", stack: null };
    const row = q.mapping.get(appId, release, build) as { sha256: string; payload: Uint8Array } | undefined;
    if (!row) return { ...base, status: "missing_debug_files", stack: null };
    if (!toolchain.retrace) return { ...base, status: "toolchain_unavailable", stack: null };
    const mapping = await materialize(row.sha256, row.payload);
    try {
      // Without a stack trace file argument, retrace reads the trace from stdin.
      const out = await limit(() => run([...toolchain.retrace!, "--quiet", mapping], { timeoutMs, stdin: e.stack! }));
      return { ...base, status: "symbolicated", stack: out.replace(/\s+$/, "") };
    } catch {
      return { ...base, status: "failed", stack: null };
    }
  };

  const demangle = async (names: string[]) => {
    if (!toolchain.swiftDemangle || toolchain.symbolizer?.kind !== "llvm" || !names.some((n) => /^_?\$[sS]|^_T0/.test(n)))
      return names;
    try {
      const out = await limit(() => run([toolchain.swiftDemangle!, "--simplified", ...names], { timeoutMs }));
      const lines = out.split("\n");
      return names.map((n, i) => lines[i]?.trim() || n);
    } catch {
      return names;
    }
  };

  const apple = async (appId: string, e: NativeError): Promise<Symbolication> => {
    const lines = e.stack!.split("\n");
    type Frame = { line: number; indent: string; image: string; offset: bigint; uuid: string; adjust: boolean };
    const frames: Frame[] = [];
    let previous = -2;
    lines.forEach((text, line) => {
      const m = APPLE_FRAME.exec(text);
      if (!m) return;
      // Frames after the first of a stack are return addresses: look up the call instruction before them.
      frames.push({
        line,
        indent: m[1]!,
        image: m[2]!,
        offset: BigInt("0x" + m[3]!),
        uuid: m[4]!.toUpperCase(),
        adjust: previous === line - 1,
      });
      previous = line;
    });
    const byImage = new Map<string, Frame[]>();
    for (const f of frames) byImage.set(f.uuid, [...(byImage.get(f.uuid) ?? []), f]);
    const missing: string[] = [];
    const resolved = new Map<number, Resolved[]>();
    let failed = false;
    if (!toolchain.symbolizer) {
      const known = [...byImage.keys()].some((uuid) => q.dsym.get(appId, uuid));
      return { kind: "dsym", status: known ? "toolchain_unavailable" : "missing_debug_files", stack: null };
    }
    for (const [uuid, group] of byImage) {
      const row = q.dsym.get(appId, uuid) as
        { sha256: string; arch: string; text_vmaddr: string; payload: Uint8Array } | undefined;
      if (!row) {
        missing.push(`${group[0]!.image} ${uuid}`);
        continue;
      }
      const path = await materialize(row.sha256, row.payload);
      const base = BigInt(row.text_vmaddr);
      const addresses = group.map((f) => "0x" + (base + f.offset - (f.adjust && f.offset > 0n ? 1n : 0n)).toString(16));
      const command =
        toolchain.symbolizer.kind === "atos"
          ? [toolchain.symbolizer.command, "-i", "-o", path, "-arch", row.arch, "-l", "0x" + base.toString(16), ...addresses]
          : [toolchain.symbolizer.command, "--obj=" + path, "--output-style=JSON", "--inlining", "--demangle", ...addresses];
      try {
        const out = await limit(() => run(command, { timeoutMs }));
        const parsed = toolchain.symbolizer.kind === "atos" ? parseAtos(out, addresses.length) : parseLlvm(out, addresses.length);
        const names = await demangle(parsed.flatMap((p) => p?.map((r) => r.fn) ?? []));
        let n = 0;
        parsed.forEach((p, i) => {
          if (p)
            resolved.set(
              group[i]!.line,
              p.map((r) => ({ ...r, fn: names[n++] ?? r.fn })),
            );
        });
      } catch {
        failed = true;
      }
    }
    if (resolved.size === 0) return { kind: "dsym", status: failed ? "failed" : "missing_debug_files", stack: null, missing };
    const byLine = new Map(frames.map((f) => [f.line, f]));
    const out = lines.flatMap((text, i) => {
      const r = resolved.get(i);
      const f = byLine.get(i);
      if (!r || !f) return [text];
      const where = `${f.image} + 0x${f.offset.toString(16)}`;
      return r.map((x, j) => `${f.indent}at ${describe(x)} ${j < r.length - 1 ? "(inlined)" : `in ${where}`}`);
    });
    return {
      kind: "dsym",
      status: missing.length || failed || resolved.size < frames.length ? "partial" : "symbolicated",
      stack: out.join("\n"),
      missing,
      ...(failed ? { retry: true } : {}),
    };
  };

  /** Which native tool a stack needs, or null when it is not a native stack (JavaScript uses source maps). */
  const kindOf = (e: NativeError): "r8" | "dsym" | null => {
    if (!e.stack) return null;
    if (e.stack.split("\n").some((l) => APPLE_FRAME.test(l))) return "dsym";
    if (e.platform?.toLowerCase() === "android" && JVM_FRAME.test(e.stack)) return "r8";
    return null;
  };

  const symbolicate = async (appId: string, e: NativeError): Promise<Symbolication | null> => {
    const kind = kindOf(e);
    if (!kind) return null;
    const hit = q.cached.get(appId, e.id) as { result: string } | undefined;
    if (hit) return parse<Symbolication>(hit.result);
    const result = kind === "r8" ? await retrace(appId, e) : await apple(appId, e);
    // Toolchain and timeout failures may be transient, so only lasting answers are cached.
    const { retry, ...answer } = result;
    if (!retry && result.status !== "failed" && result.status !== "toolchain_unavailable")
      q.cache.run(appId, e.id, toJson(answer), now());
    return answer;
  };

  return {
    save,
    remove,
    list: (appId: string) => q.list.all(appId),
    symbolicate,
    kindOf,
    toolchain: describeToolchain(toolchain),
  };
};

export type Symbolicator = ReturnType<typeof createSymbolicator>;
