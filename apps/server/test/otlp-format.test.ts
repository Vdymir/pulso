// The reader of OTLP, with what the official senders send and with what nobody should.
import { describe, expect, it } from "bun:test";
import { OTLP_LIMITS, Malformed, readTraceRequest, type TraceRequest } from "../src/otlp-traces.ts";
import { encodeExportResponse, encodeStatus, WireReader } from "../src/otlp-wire.ts";
import { bytes, group, int, message, request, SHOP, span, spanId, together, traceId, varint } from "./helpers/otlp.ts";

const read = (body: Uint8Array): TraceRequest => {
  const steps = readTraceRequest(body);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
};
const one = (body: Uint8Array) => read(body).groups[0]!.spans[0]!;
/**
 * Three spans as OpenTelemetry sends them: the Node SDK 0.303.0, and the Collector 0.167.0 after the same SDK, with its
 * probabilistic_sampler at 100 %. The Collector writes the fields in another order.
 */
const official = (name: string) => Bun.file(new URL(`./fixtures/otlp/${name}.bin`, import.meta.url)).bytes();
const NANO = 1_798_455_600_000_000_000n;

describe("OTLP requests", () => {
  it.each(["node-sdk", "collector"])("reads what an official sender sends: %s", async (name) => {
    const { groups, spans, omitted } = read(await official(name));
    expect({ groups: groups.length, spans, omitted }).toEqual({ groups: 1, spans: 3, omitted: 0 });
    expect(Object.fromEntries(groups[0]!.resource)).toEqual({
      "service.name": "shop",
      "service.version": "1.2.3",
      "deployment.environment.name": "production",
    });
    const [select, render, get] = groups[0]!.spans;
    expect(select).toMatchObject({
      name: "SELECT orders",
      kind: 3,
      startUs: 1_798_455_600_010_000,
      durationUs: 12_500,
      error: true,
    });
    expect(render).toMatchObject({ name: "render", kind: 1, durationUs: 5_000, error: false });
    expect(get).toMatchObject({ name: "GET /orders/:id", kind: 2, durationUs: 40_000, parentId: null, error: true });
    expect(select!.parentId).toEqual(get!.spanId);
    expect(render!.parentId).toEqual(get!.spanId);
    expect(select!.traceId).toEqual(get!.traceId);
    // Only what the allow-list names was read: no statement, address, user, query string or message.
    expect(Object.fromEntries(select!.attributes)).toEqual({
      "db.system.name": "postgresql",
      "db.operation.name": "SELECT",
      "db.collection.name": "orders",
      "server.address": "db.internal",
      "server.port": 5432,
      "exception.type": "TypeError",
    });
    expect(Object.fromEntries(get!.attributes)).toEqual({
      "http.request.method": "GET",
      "http.route": "/orders/:id",
      "http.response.status_code": 500,
    });
    expect(get!.traceState).toBe(name === "collector" ? "ot=th:0" : "");
  });

  it("takes an empty request, and ignores fields that it does not know", () => {
    expect(read(new Uint8Array())).toEqual({ groups: [], spans: 0, omitted: 0 });
    const unknown = [int(900, 7), bytes(901, "later"), together(varint(902 * 8 + 5), new Uint8Array(4))];
    const known = one(together(request([span({ name: "known", extra: unknown })]), ...unknown));
    expect(known.name).toBe("known");
  });

  it("keeps the microseconds of 64-bit times, and refuses the ones that cannot be", () => {
    const timed = (startNano: bigint, endNano: bigint) => read(request([span({ startNano, endNano })])).groups[0]!;
    expect(timed(NANO + 1_999n, NANO + 5_001_999n).spans[0]).toMatchObject({ startUs: 1_798_455_600_000_001, durationUs: 5_000 });
    // The lower half goes round between the start and the end.
    const edge = 4_294_967_296n * 418_730_000n;
    expect(timed(edge - 1_000n, edge + 1_000n).spans[0]!.durationUs).toBe(2);
    for (const [start, end] of [
      [0n, NANO],
      [NANO, NANO - 1_000n],
      [NANO, 0n],
      [NANO, NANO + 31n * 86_400_000_000_000n],
    ] as const)
      expect(timed(start, end).invalid).toEqual({ invalid_time: 1 });
    // The last one that fits. Whoever stores it says that it is in the future.
    expect(timed(2n ** 64n - 1n, 2n ** 64n - 1n).spans[0]!.startUs).toBeGreaterThan(18_446_744_073_709_000);
  });

  it("refuses the identifiers that the specification does not allow, one span at a time", () => {
    const bad = [
      span({ trace: "" }),
      span({ trace: "00".repeat(16) }),
      span({ trace: "ab".repeat(15) }),
      span({ id: "" }),
      span({ id: "00".repeat(8) }),
      span({ parent: "ab" }),
      span({ parent: "00".repeat(8) }),
    ];
    const { groups } = read(request([...bad, span({ name: "good" })]));
    expect(groups[0]!.invalid).toEqual({ invalid_id: bad.length });
    expect(groups[0]!.spans.map((s) => s.name)).toEqual(["good"]);
  });

  it("knows a parent in another process, and reads an unknown kind as internal", () => {
    expect(one(request([span({ parent: spanId(1), flags: 0x301 })])).remoteParent).toBe(true);
    expect(one(request([span({ parent: spanId(1), flags: 0x101 })])).remoteParent).toBe(false);
    expect(one(request([span({ kind: 77 })])).kind).toBe(1);
  });

  it("bounds texts, attributes, events and spans", () => {
    const many = Object.fromEntries(Array.from({ length: OTLP_LIMITS.attributes }, (_, i) => [`other.${i}`, i]));
    const read1 = one(
      request([span({ name: "é".repeat(5_000), attributes: { ...many, "http.route": "/late" }, state: "x".repeat(5_000) })]),
    );
    expect(Buffer.byteLength(read1.name)).toBeLessThanOrEqual(OTLP_LIMITS.textBytes + 3);
    expect(read1.traceState.length).toBe(OTLP_LIMITS.traceStateBytes);
    expect(read1.attributes.size).toBe(0);

    const small = span({ trace: traceId(1), id: spanId(1) });
    const { spans, omitted, groups } = read(request(Array.from({ length: OTLP_LIMITS.spans + 5 }, () => small)));
    expect([spans, omitted, groups[0]!.spans.length]).toEqual([OTLP_LIMITS.spans + 5, 5, OTLP_LIMITS.spans]);
  });

  it("does not go into nested values, however deep they are", () => {
    let nested = bytes(1, "deep");
    for (let i = 0; i < 2_000; i++) nested = message(5, message(1, nested));
    const found = one(request([span({ name: "nested", attributes: { "http.route": nested, "db.system.name": "sqlite" } })]));
    expect(Object.fromEntries(found.attributes)).toEqual({ "db.system.name": "sqlite" });
  });

  it("refuses what is cut, too long or of no known type", () => {
    const whole = request([span({ attributes: { "http.route": "/x" } })]);
    const wrong: Record<string, Uint8Array> = {
      cut: whole.slice(0, -1),
      "a length over the end": together(varint(10), varint(500), new Uint8Array(3)),
      "a length of 2^63": together(varint(10), varint(2n ** 63n)),
      "a number that never ends": new Uint8Array(20).fill(0xff),
      "field 0": new Uint8Array([2, 0]),
      "a group": new Uint8Array([0x0b, 0x0c]),
      "wire type 7": new Uint8Array([0x0f]),
      "a field longer than its message": message(1, together(varint(10), varint(9), new Uint8Array(2)), new Uint8Array()),
      JSON: new TextEncoder().encode('{"resourceSpans":[]}'),
    };
    for (const [what, body] of Object.entries(wrong)) expect(() => read(body), what).toThrow(Malformed);
  });

  it("pauses often, also when there are no spans", () => {
    const pauses = (body: Uint8Array) => [...readTraceRequest(body)].length;
    expect(pauses(request(Array.from({ length: 1_000 }, () => span())))).toBeGreaterThanOrEqual(4);
    expect(pauses(together(...Array.from({ length: 5_000 }, () => message(1))))).toBeGreaterThanOrEqual(20);
    expect(read(together(...Array.from({ length: 5_000 }, () => message(1)))).groups).toEqual([]);
  });

  it("only fails with its own error for bytes that are changed at random", async () => {
    const samples = [
      await official("node-sdk"),
      await official("collector"),
      together(group(SHOP, [span({ error: true, state: "ot=th:8", flags: 0x301 })]), group({}, [span()])),
    ];
    // Always the same numbers, so that a failure can be repeated.
    let seed = 20_261_228;
    const random = (below: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    let [whole, refused] = [0, 0];
    for (let round = 0; round < 6_000; round++) {
      const body = samples[round % samples.length]!.slice();
      for (let i = random(4); i >= 0; i--) body[random(body.length)] = random(256);
      const sent = random(4) === 0 ? body.subarray(0, random(body.length)) : body;
      try {
        read(sent);
        whole++;
      } catch (error) {
        if (!(error instanceof Malformed)) throw error;
        refused++;
      }
    }
    expect(whole).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(100);
  });
});

describe("OTLP answers", () => {
  it("say nothing when everything was taken, and are what the official decoder reads", () => {
    expect(encodeExportResponse(0, null).length).toBe(0);
    // From protobufjs with opentelemetry-proto 1.x: { partialSuccess: { rejectedSpans: 300, errorMessage: "why" } }.
    expect(Buffer.from(encodeExportResponse(300, "why")).toString("hex")).toBe("0a0808ac021203776879");
    // google.rpc.Status: { message: "no" }.
    expect(Buffer.from(encodeStatus("no")).toString("hex")).toBe("12026e6f");
  });

  it("are read back whole", () => {
    const r = new WireReader(encodeExportResponse(20_000, "é"));
    expect(r.next()).toBe(true);
    r.enter();
    r.next();
    expect(r.varint()).toBe(20_000);
    r.next();
    expect(r.text(10)).toBe("é");
  });
});
