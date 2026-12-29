// Where a monitor may connect. Whoever manages an app chooses its URLs, so every destination counts as hostile: Pulso
// sits inside a private network and would otherwise lend its place in it. Only public addresses are reachable, except
// the ones that whoever runs the server lists in PULSO_MONITOR_ALLOW.

interface Ip {
  readonly family: 4 | 6;
  readonly value: bigint;
}
type Range = readonly [family: 4 | 6, base: bigint, prefix: number];

const parseV4 = (text: string): bigint | null => {
  const parts = text.split(".");
  // Without leading zeros, which some parsers read as octal. URLs and DNS always give the plain form.
  if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return null;
  return parts.reduce((value, p) => (value << 8n) | BigInt(p), 0n);
};

const parseV6 = (text: string): bigint | null => {
  let source = text.toLowerCase();
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(source);
  if (dotted) {
    const v4 = parseV4(dotted[2]!);
    if (v4 === null) return null;
    source = `${dotted[1]}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half === "" ? [] : half.split(":")));
  const [head = [], tail = []] = groups;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array.from({ length: missing }, () => "0"), ...tail];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.reduce((value, g) => (value << 16n) | BigInt(`0x${g}`), 0n);
};

const within = (ip: Ip, [family, base, prefix]: Range) => {
  const shift = BigInt((family === 4 ? 32 : 128) - prefix);
  return ip.family === family && ip.value >> shift === base >> shift;
};

/** An address, or null when it is not one. IPv4 written as IPv6 (::ffff:10.0.0.1) counts as the IPv4 that it reaches. */
export const parseIp = (text: string): Ip | null => {
  const v4 = parseV4(text);
  if (v4 !== null) return { family: 4, value: v4 };
  const v6 = parseV6(text);
  if (v6 === null) return null;
  return v6 >> 32n === 0xffffn ? { family: 4, value: v6 & 0xffffffffn } : { family: 6, value: v6 };
};

const range = (text: string): Range => {
  const [address = "", prefix] = text.split("/");
  const ip = parseIp(address)!;
  return [ip.family, ip.value, Number(prefix)];
};

/**
 * Closed whatever the operator allows. Link-local and the other addresses where clouds answer with credentials, and what
 * is not one host. Tunnels (6to4, Teredo, local NAT64) hide an IPv4 address inside, so they would be a way around.
 */
const NEVER = [
  "0.0.0.0/8",
  "169.254.0.0/16",
  "100.100.100.200/32", // Alibaba Cloud
  "168.63.129.16/32", // Azure, although it looks public
  "192.0.0.192/32", // Oracle Cloud
  "224.0.0.0/4",
  "240.0.0.0/4",
  "fe80::/10",
  "ff00::/8",
  "fd00:ec2::/32", // AWS
  "fd20:ce::254/128", // Google Cloud
  "2001::/32",
  "2002::/16",
  "::ffff:0:0:0/96",
  "64:ff9b:1::/48",
].map(range);

/** Closed unless the operator allows them. */
const PRIVATE = [
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "2001::/23",
  "2001:db8::/32",
  "3fff::/20",
].map(range);
const GLOBAL_V6 = range("2000::/3");
const COMPATIBLE_V6 = range("::/96");
const NAT64 = range("64:ff9b::/96");
const LOOPBACK = [range("127.0.0.0/8"), range("::1/128")];

type Kind = "public" | "private" | "never";
const kindOf = (ip: Ip): Kind => {
  // The public NAT64 prefix reaches the IPv4 address at its end.
  if (within(ip, NAT64)) return kindOf({ family: 4, value: ip.value & 0xffffffffn });
  if (NEVER.some((r) => within(ip, r))) return "never";
  if (within(ip, COMPATIBLE_V6)) return ip.value === 1n ? "private" : "never";
  if (PRIVATE.some((r) => within(ip, r))) return "private";
  return ip.family === 4 || within(ip, GLOBAL_V6) ? "public" : "private";
};

export const isLoopback = (address: string) => {
  const ip = parseIp(address);
  return ip !== null && LOOPBACK.some((r) => within(ip, r));
};

/** Enough for web services, and too few to look for other open ports in somebody else's machine. */
export const PUBLIC_PORTS: readonly number[] = [80, 443, 8080, 8443];

/** The host of a URL as people write it: without the brackets of IPv6 or the final dot of a full DNS name. */
export const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
const portOf = (url: URL) => Number(url.port) || (url.protocol === "https:" ? 443 : 80);

interface Allowed {
  /** A name, or else a network. */
  readonly host: string | null;
  readonly range: Range | null;
  /** Null for every port. */
  readonly port: number | null;
}

const parseEntry = (entry: string): Allowed => {
  const invalid = () => new Error(`PULSO_MONITOR_ALLOW: "${entry}" is not a host, host:port, IP address or CIDR network`);
  const cidr = /^([0-9a-f.:]+)\/(\d{1,3})$/i.exec(entry);
  if (cidr) {
    const ip = parseIp(cidr[1]!);
    if (!ip || Number(cidr[2]) > (ip.family === 4 ? 32 : 128)) throw invalid();
    return { host: null, range: [ip.family, ip.value, Number(cidr[2])], port: null };
  }
  const bare = parseIp(entry);
  if (bare) return { host: null, range: [bare.family, bare.value, bare.family === 4 ? 32 : 128], port: null };
  const parts = /^(\[[0-9a-f.:]+\]|[^[\]:/?#@\\*\s]+)(?::(\d{1,5}))?$/i.exec(entry);
  if (!parts || !URL.canParse(`http://${parts[1]}`)) throw invalid();
  const port = parts[2] === undefined ? null : Number(parts[2]);
  if (port !== null && (port < 1 || port > 65_535)) throw invalid();
  const host = hostOf(new URL(`http://${parts[1]}`));
  const ip = parseIp(host);
  return ip ? { host: null, range: [ip.family, ip.value, ip.family === 4 ? 32 : 128], port } : { host, range: null, port };
};

/** Decides on destinations. `allow` is the value of PULSO_MONITOR_ALLOW, separated by commas or spaces. */
export const createDestinations = (allow = "") => {
  const entries = allow
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(parseEntry);
  const named = (url: URL) => entries.some((e) => e.host === hostOf(url) && (e.port === null || e.port === portOf(url)));

  /** Whether `url` may be requested at `address`, one of those that its host has right now. */
  const permits = (url: URL, address: string) => {
    const ip = parseIp(address);
    if (!ip) return false;
    const kind = kindOf(ip);
    if (kind === "never") return false;
    const port = portOf(url);
    if (named(url) || entries.some((e) => e.range && within(ip, e.range) && (e.port === null || e.port === port))) return true;
    return kind === "public" && PUBLIC_PORTS.includes(port);
  };

  /** What can be said when somebody writes the URL, without asking DNS. A name is checked again at each request. */
  const mayPermit = (url: URL) => {
    const host = hostOf(url);
    if (parseIp(host)) return permits(url, host);
    return PUBLIC_PORTS.includes(portOf(url)) || named(url) || entries.some((e) => e.range !== null);
  };
  return { permits, mayPermit };
};
export type Destinations = ReturnType<typeof createDestinations>;
