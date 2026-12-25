// Readers for uploaded debug files: Mach-O (dSYM), ELF and R8 mappings.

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

// ───────── ELF files ─────────

export interface ElfFile {
  /** The GNU build ID in lowercase hex, which Android tombstones and Dart stack traces print. */
  buildId: string;
  arch: string;
  /** False for a stripped library: only exported symbols, no file names or lines. */
  debugInfo: boolean;
}

const ELF_MACHINES: Record<number, string> = { 3: "x86", 40: "arm", 62: "x86_64", 183: "arm64", 243: "riscv64" };
const NT_GNU_BUILD_ID = 3;
const SHT_NOTE = 7;
const PT_NOTE = 4;

/**
 * Reads the GNU build ID, architecture and whether DWARF is present from an ELF file: an unstripped Android
 * library or a Flutter `.symbols` file. Returns null for anything else or an ELF file without a build ID.
 */
export const parseElf = (bytes: Uint8Array): ElfFile | null => {
  if (bytes.byteLength < 52 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return null;
  const wide = bytes[4] === 2;
  const little = bytes[5] === 1;
  if ((!wide && bytes[4] !== 1) || (!little && bytes[5] !== 2)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  const word = (at: number) => (wide ? Number(view.getBigUint64(at, little)) : u32(at));
  const inside = (at: number, size: number) => at >= 0 && size >= 0 && at + size <= bytes.byteLength;
  try {
    const machine = u16(18);
    const [phoff, shoff] = wide ? [word(32), word(40)] : [u32(28), u32(32)];
    const [phentsize, phnum, shentsize, shnum, shstrndx] = wide
      ? [u16(54), u16(56), u16(58), u16(60), u16(62)]
      : [u16(42), u16(44), u16(46), u16(48), u16(50)];
    /** The build ID in one note segment or section, if it holds one. */
    const buildIdIn = (offset: number, size: number) => {
      if (!inside(offset, size)) return null;
      for (let at = offset; at + 12 <= offset + size;) {
        const [namesz, descsz, type] = [u32(at), u32(at + 4), u32(at + 8)];
        const desc = at + 12 + ((namesz + 3) & ~3);
        if (!inside(desc, descsz)) return null;
        const name = new TextDecoder().decode(bytes.subarray(at + 12, at + 12 + namesz)).replace(/\0+$/, "");
        if (type === NT_GNU_BUILD_ID && name === "GNU" && descsz > 0)
          return Array.from(bytes.subarray(desc, desc + descsz), (b) => b.toString(16).padStart(2, "0")).join("");
        at = desc + ((descsz + 3) & ~3);
      }
      return null;
    };
    let buildId: string | null = null;
    const sections: { name: number; type: number; offset: number; size: number }[] = [];
    if (shoff && inside(shoff, shentsize * shnum))
      for (let i = 0; i < shnum; i++) {
        const at = shoff + i * shentsize;
        sections.push({
          name: u32(at),
          type: u32(at + 4),
          offset: wide ? word(at + 24) : u32(at + 16),
          size: wide ? word(at + 32) : u32(at + 20),
        });
      }
    for (const section of sections) if (!buildId && section.type === SHT_NOTE) buildId = buildIdIn(section.offset, section.size);
    // Without section headers, the note segments still carry the build ID.
    if (!buildId && phoff && inside(phoff, phentsize * phnum))
      for (let i = 0; i < phnum && !buildId; i++) {
        const at = phoff + i * phentsize;
        if (u32(at) === PT_NOTE) buildId = buildIdIn(wide ? word(at + 8) : u32(at + 4), wide ? word(at + 32) : u32(at + 16));
      }
    if (!buildId) return null;
    const names = sections[shstrndx];
    const sectionName = (offset: number) => {
      if (!names || !inside(names.offset + offset, 1)) return "";
      const start = names.offset + offset;
      const end = bytes.indexOf(0, start);
      return new TextDecoder().decode(bytes.subarray(start, end < 0 ? bytes.byteLength : end));
    };
    const debugInfo = sections.some((section) => sectionName(section.name) === ".debug_info");
    return { buildId, arch: ELF_MACHINES[machine] ?? `machine${machine}`, debugInfo };
  } catch {
    return null;
  }
};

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
