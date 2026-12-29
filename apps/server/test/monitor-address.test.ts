import { describe, expect, it } from "bun:test";
import { createDestinations, hostOf, isLoopback, parseIp } from "../src/monitor-address.ts";

const open = createDestinations();
const reaches = (host: string, destinations = open, port = "") => {
  const url = new URL(`http://${host}${port && `:${port}`}/`);
  return destinations.permits(url, hostOf(url));
};
/** Everything that could be allowed, so what stays closed is closed for good. */
const wide = createDestinations("0.0.0.0/0, ::/0, evil.example.invalid");

describe("addresses that monitors never reach by default", () => {
  it.each([
    ["loopback", ["127.0.0.1", "127.255.255.254", "[::1]"]],
    ["private", ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "[fc00::1]", "[fd12:3456::1]"]],
    ["carrier-grade NAT", ["100.64.0.1", "100.127.255.255"]],
    ["link-local", ["169.254.0.1", "169.254.169.254", "169.254.170.2", "[fe80::1]", "[febf::1]"]],
    ["other cloud metadata", ["100.100.100.200", "168.63.129.16", "192.0.0.192", "[fd00:ec2::254]", "[fd20:ce::254]"]],
    ["unspecified", ["0.0.0.0", "0.1.2.3", "[::]"]],
    ["multicast and broadcast", ["224.0.0.1", "239.255.255.255", "255.255.255.255", "[ff02::1]"]],
    ["reserved", ["240.0.0.1", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "192.88.99.1", "[2001:db8::1]"]],
    ["IPv4-mapped", ["[::ffff:127.0.0.1]", "[::ffff:a00:1]", "[::ffff:169.254.169.254]", "[0:0:0:0:0:ffff:7f00:1]"]],
    ["IPv4-compatible and translated", ["[::127.0.0.1]", "[::ffff:0:127.0.0.1]"]],
    ["NAT64", ["[64:ff9b::7f00:1]", "[64:ff9b::169.254.169.254]", "[64:ff9b:1::1]"]],
    ["6to4 and Teredo", ["[2002:7f00:1::]", "[2002:808:808::1]", "[2001:0:1::1]"]],
    ["decimal, octal, hex and short", ["2130706433", "0177.0.0.1", "0x7f.0.0.1", "0x7f000001", "127.1", "0", "3232235777"]],
    ["Unicode digits and dots", ["１２７.0.0.1", "127。0。0。1", "%31%32%37.0.0.1", "127.0.0.1."]],
  ])("%s", (_, hosts) => {
    for (const host of hosts) expect([host, reaches(host)]).toEqual([host, false]);
  });

  it("but reach the public ones, up to the edges of the blocked ranges", () => {
    for (const host of [
      "8.8.8.8",
      "9.255.255.255",
      "11.0.0.0",
      "100.63.255.255",
      "100.128.0.0",
      "126.255.255.255",
      "128.0.0.0",
      "172.15.255.255",
      "172.32.0.0",
      "223.255.255.255",
      "[2606:4700::1111]",
      "[::ffff:8.8.8.8]",
      "[64:ff9b::8.8.8.8]",
    ])
      expect([host, reaches(host)]).toEqual([host, true]);
  });

  it("nor anything that is not an address", () => {
    const url = new URL("http://a.example.invalid/");
    for (const text of ["", "localhost", "127.0.0.01", "1.2.3", "1.2.3.256", "fe80::1%en0", "1:2:3", "::1::", "12345::"])
      expect([text, parseIp(text), open.permits(url, text)]).toEqual([text, null, false]);
  });
});

describe("ports", () => {
  it("are the ones of web services, unless the operator opens another", () => {
    for (const port of ["80", "443", "8080", "8443"]) expect(reaches("8.8.8.8", open, port)).toBe(true);
    for (const port of ["22", "25", "3306", "6379", "9200", "65535"]) expect(reaches("8.8.8.8", open, port)).toBe(false);
    const some = createDestinations("8.8.8.8:3000");
    expect(reaches("8.8.8.8", some, "3000")).toBe(true);
    expect(reaches("8.8.8.8", some, "3001")).toBe(false);
    expect(reaches("8.8.4.4", some, "3000")).toBe(false);
  });
});

describe("what the operator allows", () => {
  it("is exact: this host, address or network, and nothing near it", () => {
    const some = createDestinations("api.internal, db.internal:9000 10.1.0.0/16,[fd12::5]:8080");
    const at = (url: string, address: string) => some.permits(new URL(url), address);
    expect(at("http://api.internal/", "192.168.1.9")).toBe(true);
    expect(at("http://API.internal.:5000/", "127.0.0.1")).toBe(true);
    expect(at("http://x.api.internal/", "192.168.1.9")).toBe(false);
    expect(at("http://api.internal.example.invalid/", "192.168.1.9")).toBe(false);
    expect(at("http://db.internal:9000/", "192.168.1.9")).toBe(true);
    expect(at("http://db.internal/", "192.168.1.9")).toBe(false);
    expect(at("http://10.1.255.255:7000/", "10.1.255.255")).toBe(true);
    expect(at("http://10.2.0.0/", "10.2.0.0")).toBe(false);
    expect(at("http://[::ffff:10.1.0.1]/", "::ffff:10.1.0.1")).toBe(true);
    expect(at("http://[fd12::5]:8080/", "fd12::5")).toBe(true);
    expect(at("http://[fd12::5]/", "fd12::5")).toBe(false);
  });

  it("never opens cloud metadata, link-local, tunnels or what is not one host", () => {
    for (const host of [
      "169.254.169.254",
      "169.254.170.2",
      "[::ffff:169.254.169.254]",
      "[64:ff9b::a9fe:a9fe]",
      "[::ffff:0:169.254.169.254]",
      "[2002:a9fe:a9fe::]",
      "[fd00:ec2::254]",
      "[fe80::1]",
      "100.100.100.200",
      "168.63.129.16",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
    ])
      expect([host, reaches(host, wide)]).toEqual([host, false]);
    expect(wide.permits(new URL("http://evil.example.invalid/"), "169.254.169.254")).toBe(false);
    expect(reaches("127.0.0.1", wide, "9999")).toBe(true);
  });

  it("is refused at start when it is not clear", () => {
    for (const entry of [
      "*.internal",
      "http://api.internal",
      "10.0.0.0/33",
      "10.0.0/8",
      "a.internal:0",
      "a.internal:99999",
      "a/b",
      "u@h",
    ])
      expect(() => createDestinations(entry)).toThrow("PULSO_MONITOR_ALLOW");
  });
});

it("says before saving what no request could reach", () => {
  const may = (url: string, destinations = open) => destinations.mayPermit(new URL(url));
  expect(may("http://127.0.0.1/")).toBe(false);
  expect(may("http://2130706433/")).toBe(false);
  expect(may("https://api.example.invalid/health")).toBe(true);
  expect(may("https://api.example.invalid:6379/")).toBe(false);
  expect(may("https://api.example.invalid:6379/", createDestinations("api.example.invalid:6379"))).toBe(true);
});

it("knows this machine", () => {
  expect(["127.0.0.1", "::1", "::ffff:127.0.0.1", "8.8.8.8", "::2"].map(isLoopback)).toEqual([true, true, true, false, false]);
});
