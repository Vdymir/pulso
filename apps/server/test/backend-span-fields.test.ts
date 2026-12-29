// What is kept of a span and how it is cleaned, and what its sampler says about it.
import { describe, expect, it } from "bun:test";
import { cleanSpan, FIELDS, fieldsFor, readAttributes, readResource, weightOf } from "../src/backend-span-fields.ts";
import type { Span, Value } from "../src/otlp-traces.ts";

const CLIENT = 3;
const make = (over: { name?: string; kind?: number; attributes?: Record<string, Value> }): Span => ({
  traceId: new Uint8Array(16),
  spanId: new Uint8Array(8),
  parentId: null,
  name: over.name ?? "x",
  kind: over.kind ?? 2,
  startUs: 1,
  durationUs: 1,
  error: false,
  remoteParent: false,
  traceState: "",
  attributes: new Map(Object.entries(over.attributes ?? {})),
});
const nameOf = (name: string, attributes?: Record<string, Value>) =>
  cleanSpan(make({ name, ...(attributes ? { attributes } : {}) }), FIELDS).name;
const kept = (attributes: Record<string, Value>, kind = 2, hidden: string[] = []) => {
  const stored = cleanSpan(make({ kind, attributes }), fieldsFor(hidden)).attributes;
  return readAttributes(stored === null ? null : JSON.parse(stored));
};

describe("span names", () => {
  it("lose what names one person or thing", () => {
    const cases: Record<string, string> = {
      "GET /orders/:id": "GET /orders/:id",
      "GET /users/42/orders?token=s3cret": "GET /users/:id/orders",
      "GET /u/8f14e45f-ceea-467f-9f2b-1c2d3e4f5a6b": "GET /u/:id",
      "GET /files/5f4dcc3b5aa765d61d8327deb882cf99": "GET /files/:id",
      "mail ana@example.com": "mail :id",
      "GET /api/v2/orders": "GET /api/v2/orders",
      "job 'Ana Lopez'": "job ?",
      "line\nbreak\u202e": "line break",
      "": "(unnamed)",
    };
    for (const [name, expected] of Object.entries(cases)) expect(nameOf(name), name).toBe(expected);
  });

  it("keep only the verb and the table of a statement", () => {
    const sql = "SELECT * FROM users WHERE email = 'ana@example.com' AND pin = 1234";
    expect(nameOf(sql)).toBe("SELECT users");
    expect(nameOf("insert into public.orders (name) values ('Ana')")).toBe("INSERT public.orders");
    expect(nameOf("select name from people where city is null", { "db.system.name": "postgresql" })).toBe("SELECT people");
    // Not a statement, only a word in common.
    expect(nameOf("update cache")).toBe("update cache");
  });

  it("take a bounded time, whatever they have", () => {
    const start = performance.now();
    const letters = "abcdefghijklmnopqrstuvwxyz";
    for (let i = 0; i < 300; i++) {
      const unique = letters[i % 26]! + letters[Math.floor(i / 26)]!;
      nameOf(unique + "a".repeat(100_000));
      nameOf(unique + "@a.".repeat(30_000));
      nameOf(unique + "'\"`".repeat(30_000));
      nameOf(`SELECT ${unique}${" (".repeat(30_000)}`);
    }
    // About 60 ms here. It would be minutes if the length of the text counted.
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});

describe("attributes", () => {
  it("are the ones of the list, with their current names", () => {
    const all = {
      "http.method": "POST",
      "http.route": "/orders/:id",
      "http.status_code": 503,
      "exception.type": "TypeError",
      "db.system": "mysql",
      "db.operation": "SELECT",
      "db.sql.table": "orders",
      "net.peer.name": "db.internal",
      "net.peer.port": 3306,
      "rpc.grpc.status_code": 14,
    };
    expect(kept(all, CLIENT)).toEqual({
      "http.request.method": "POST",
      "http.route": "/orders/:id",
      "http.response.status_code": 503,
      "error.type": "TypeError",
      "db.system.name": "mysql",
      "db.operation.name": "SELECT",
      "db.collection.name": "orders",
      "server.address": "db.internal",
      "server.port": 3306,
      "rpc.response.status_code": "14",
    });
    // Of a request that comes in, the host is what the client wrote.
    expect(kept({ "server.address": "ana.example.com", "server.port": 443 })).toEqual({});
  });

  it("drop everything else and what does not look like it should", () => {
    expect(
      kept({
        "db.query.text": "SELECT 1",
        "db.statement": "SELECT 1",
        "url.full": "https://example.invalid/?a=b",
        "url.query": "a=b",
        "http.request.header.authorization": "Bearer x",
        "user.id": "ana",
        "enduser.id": "ana",
        "client.address": "203.0.113.9",
        "exception.message": "no row for ana",
        "db.collection.name": "orders where email = ana",
        "server.address": "https://ana:pw@example.invalid/",
        "http.response.status_code": 9_999,
      }),
    ).toEqual({});
    // Says that there was an error, not which.
    expect(kept({ "error.type": "no row for ana@example.com" })).toEqual({ "error.type": "_OTHER" });
    expect(kept({ "http.request.method": "ana" })).toEqual({ "http.request.method": "_OTHER" });
    expect(kept({ "http.route": "/u/ana@example.com?x=1" })).toEqual({ "http.route": "/u/:id" });
  });

  it("also drop the ones that the app redacts", () => {
    const all = { "http.route": "/x", "db.collection.name": "patients" };
    expect(kept(all, CLIENT, ["collection"])).toEqual({ "http.route": "/x" });
  });

  it("read the names of a resource, the current one first", () => {
    const resource = (all: Record<string, Value>) => readResource(new Map(Object.entries(all)));
    expect(resource({ "service.name": " shop\n", "deployment.environment": "old", "service.version": "1.0" })).toEqual({
      service: "shop",
      environment: "old",
      version: "1.0",
    });
    expect(resource({ "deployment.environment.name": "new", "deployment.environment": "old", "service.name": "" })).toEqual({
      service: null,
      environment: "new",
      version: null,
    });
  });
});

describe("sampling", () => {
  const id = (last: string) => new Uint8Array(Buffer.from(last.padStart(32, "a"), "hex"));
  it("knows how many spans each one stands for, from tracestate", () => {
    // Examples of the specification: 0 keeps all, 8 half, c a quarter and fd70a4 about one in a hundred.
    expect(weightOf("ot=th:0", id("0"))).toBe(1);
    expect(weightOf("ot=th:8", id("ffffffffffffff"))).toBe(2);
    expect(weightOf("vendor=x, ot=rv:e0000000000000;th:c", id("0"))).toBe(4);
    expect(weightOf("ot=th:fd70a4", id("ffffffffffffff"))).toBeCloseTo(100, 3);
  });
  it("says nothing when it is missing, wrong or contradicts the span", () => {
    for (const state of ["", "ot=", "ot=rv:ffffffffffffff", "ot=th:", "ot=th:xyz", "ot=th:123456789abcdef", "other=th:8"])
      expect(weightOf(state, id("ffffffffffffff")), state).toBeNull();
    expect(weightOf("ot=th:c", id("1"))).toBeNull();
  });
});
