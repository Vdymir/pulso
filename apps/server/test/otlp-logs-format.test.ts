// The reader of OTLP logs, with what nobody should send, and what it never reads.
import { describe, expect, it } from "bun:test";
import { type LogsRequest, OTLP_LOG_LIMITS, readLogsRequest } from "../src/otlp-logs.ts";
import { Malformed } from "../src/otlp-common.ts";
import { bytes, int, message, SHOP, START, together, traceId, spanId } from "./helpers/otlp.ts";
import { log, logGroup, type LogInput, logs, map } from "./helpers/otlp-logs.ts";

const read = (body: Uint8Array): LogsRequest => {
  const steps = readLogsRequest(body);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
};
const one = (l: LogInput) => read(logs([l])).groups[0]!.records[0]!;
const withBody = (...body: Uint8Array[]) => one({ body: null, extra: [message(5, ...body)] }).body;
const text = (value: string) => bytes(1, value);

/**
 * Three logs as OpenTelemetry sends them: the Node SDK 0.303.0, and the Collector 0.167.0 after the same SDK. The Collector
 * writes the fields in another order.
 */
const official = (name: string) => Bun.file(new URL(`./fixtures/otlp/${name}.bin`, import.meta.url)).bytes();

describe("OTLP logs", () => {
  it.each(["node-sdk-logs", "collector-logs"])("reads what an official sender sends: %s", async (name) => {
    const { groups, logs: all, omitted } = read(await official(name));
    expect([groups.length, all, omitted]).toEqual([1, 3, 0]);
    const [failed, low, number] = groups[0]!.records;
    expect(failed).toMatchObject({
      timeUs: START * 1_000,
      observedUs: (START + 5) * 1_000,
      severity: 17,
      severityText: "ERROR",
      body: "payment failed for order 4512",
      event: "payment.failed",
      scope: { name: "payments" },
    });
    expect(Buffer.from(failed!.traceId!).toString("hex")).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(Object.fromEntries(failed!.attributes)).toEqual({
      "exception.type": "TypeError",
      "exception.message": "secret message",
    });
    expect(low).toMatchObject({ severity: 13, body: "stock is low", traceId: null });
    expect(number).toMatchObject({ severity: 9, body: null, observedUs: (START + 5) * 1_000 });
    expect(Object.fromEntries(groups[0]!.resource)).toEqual({
      "service.name": "shop",
      "service.version": "1.2.3",
      "deployment.environment.name": "production",
    });
  });

  it("reads what a log says of itself", () => {
    expect(
      one({ severity: 13, level: "WARN", body: "slow", trace: traceId(1), span: spanId(2), event: "db.slow", observed: 5 }),
    ).toEqual({
      timeUs: START * 1_000,
      observedUs: (START + 5) * 1_000,
      severity: 13,
      severityText: "WARN",
      body: "slow",
      scope: { name: "payments" },
      event: "db.slow",
      attributes: new Map(),
      traceId: new Uint8Array(Buffer.from(traceId(1), "hex")),
      spanId: new Uint8Array(Buffer.from(spanId(2), "hex")),
    });
  });

  it("reads only the attributes that may stay", () => {
    const { attributes } = one({
      attributes: { "exception.type": "TypeError", "exception.stacktrace": "at secret()", "user.email": "ana@example.invalid" },
    });
    expect(Object.fromEntries(attributes)).toEqual({ "exception.type": "TypeError" });
  });

  it("takes from a structured body only its message", () => {
    expect(withBody(map({ user: "ana", message: "payment failed", token: "x" }))).toBe("payment failed");
    expect(withBody(map({ msg: "short" }))).toBe("short");
    expect(withBody(map({ user: "ana" }))).toBeNull();
    expect(withBody(map({ message: 5 }))).toBeNull();
    // A list, a number and bytes.
    expect(withBody(message(5, message(1, text("ana"))))).toBeNull();
    expect(withBody(int(3, 5))).toBeNull();
    expect(withBody(bytes(7, "ana"))).toBeNull();
  });

  it("counts a wrong trace, level or time as not said", () => {
    expect(one({ trace: "00".repeat(16), span: spanId(1) })).toMatchObject({ traceId: null, spanId: null });
    expect(one({ trace: "ab" })).toMatchObject({ traceId: null });
    expect(one({ trace: traceId(1), span: "ab" })).toMatchObject({ spanId: null, traceId: expect.any(Uint8Array) });
    expect(one({ severity: 25 }).severity).toBe(0);
    expect(one({ at: null })).toMatchObject({ timeUs: null, observedUs: null });
    expect(one({ at: -START })).toMatchObject({ timeUs: null });
  });

  it("takes an empty request, and ignores fields that it does not know", () => {
    expect(read(new Uint8Array())).toEqual({ groups: [], logs: 0, omitted: 0 });
    expect(read(together(logs([{ extra: [bytes(99, "later")] }]), int(98, 1))).logs).toBe(1);
  });

  it("refuses a broken request whole", () => {
    const whole = logs([{}, {}]);
    for (const cut of [1, 5, whole.length - 1]) expect(() => read(whole.subarray(0, cut))).toThrow(Malformed);
    expect(() => read(new TextEncoder().encode('{"resourceLogs":[]}'))).toThrow(Malformed);
  });

  it("stops at its limits, and never at the end of a letter", () => {
    const record = log({ body: "x" });
    const {
      groups,
      logs: all,
      omitted,
    } = read(
      logGroup(
        Array.from({ length: OTLP_LOG_LIMITS.logs + 3 }, () => record),
        SHOP,
      ),
    );
    expect([groups[0]!.records.length, all, omitted]).toEqual([OTLP_LOG_LIMITS.logs, OTLP_LOG_LIMITS.logs + 3, 3]);
    const long = one({ body: `x${"ñ".repeat(OTLP_LOG_LIMITS.bodyBytes)}` }).body!;
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(OTLP_LOG_LIMITS.bodyBytes + 2);
    expect(long).toMatch(/^xñ+\uFFFD?$/);
  });
});
