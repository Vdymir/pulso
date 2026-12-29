// Where the spans of the backends go under a request of the app, and what is said about the request.
import { describe, expect, it } from "bun:test";
import { answerOf, createJoiner, type ServerSpan } from "../src/trace-join.ts";

const s = (spanId: string, parentId: string | null, startMs: number, durationMs: number, sourceId = 1, kind = 2): ServerSpan => ({
  sourceId,
  spanId,
  parentId,
  kind,
  startMs,
  durationMs,
  error: false,
});
const places = (joined: ReturnType<ReturnType<typeof createJoiner>["take"]>) =>
  joined?.spans.map((x) => [x.span.spanId, x.offsetMs, x.placed]);

describe("the place of a backend", () => {
  it("is the middle of the request, whatever its clock says", () => {
    for (const clock of [0, 5_000, 1e12, -1e12]) {
      const joined = createJoiner([s("in", "app", clock, 60), s("db", "in", clock + 10, 20)]).take("app", 1_000, 100)!;
      expect(places(joined)).toEqual([
        ["in", 1_020, "centered"],
        ["db", 1_030, "clock"],
      ]);
      expect(joined.durationMs).toBe(60);
    }
  });

  it("is the start of the request when it lasts longer", () => {
    const joined = createJoiner([s("in", "app", 0, 500)]).take("app", 10, 100)!;
    expect(places(joined)).toEqual([["in", 10, "start"]]);
    expect(joined.durationMs).toBe(500);
  });

  it("keeps the distance between attempts, and counts what overlaps once", () => {
    const joined = createJoiner([s("a", "app", 0, 20), s("b", "app", 10, 20), s("c", "app", 50, 30, 2)]).take("app", 0, 100)!;
    expect(places(joined)).toEqual([
      ["a", 10, "centered"],
      ["b", 20, "centered"],
      ["c", 60, "centered"],
    ]);
    expect(joined.durationMs).toBe(60);
  });

  it("does not trust the distance between attempts when it does not fit", () => {
    const joined = createJoiner([s("a", "app", 0, 20), s("b", "app", 9_000, 40, 2)]).take("app", 0, 100)!;
    expect(places(joined)).toEqual([
      ["a", 40, "centered"],
      ["b", 30, "centered"],
    ]);
    expect(joined.durationMs).toBe(40);
  });

  it("moves a service whose clock is wrong into its caller, and leaves queued work after it", () => {
    const joined = createJoiner([
      s("in", "app", 1_000, 100),
      s("early", "in", 400, 20, 2),
      s("late", "in", 5_000, 20, 3),
      s("queued", "in", 1_300, 50, 4, 5),
    ]).take("app", 0, 100)!;
    expect(places(joined)).toEqual([
      ["in", 0, "centered"],
      ["early", 40, "centered"],
      ["late", 40, "centered"],
      ["queued", 300, "clock"],
    ]);
  });
});

describe("the spans of a trace", () => {
  it("belong to one request each, and the rest keeps the clock of the backend", () => {
    const joiner = createJoiner([s("a", "one", 0, 10), s("b", "two", 5, 10), s("own", null, 100, 10), s("x", "gone", 130, 5)]);
    expect(places(joiner.take("one", 0, 10))).toEqual([["a", 0, "centered"]]);
    expect(places(joiner.take("two", 0, 10))).toEqual([["b", 0, "centered"]]);
    expect(joiner.take("one", 0, 10)).toBeNull();
    const rest = joiner.rest()!;
    expect(rest.startMs).toBe(100);
    expect(rest.spans.map((x) => [x.span.spanId, x.offsetMs])).toEqual([
      ["own", 0],
      ["x", 30],
    ]);
    expect(joiner.rest()).toBeNull();
  });

  it("stay under the backend when the app sends a span with the id of their parent", () => {
    const joiner = createJoiner([s("in", null, 0, 100), s("db", "in", 10, 20)]);
    expect(joiner.take("in", 0, 5_000)).toBeNull();
    expect(joiner.rest()!.spans).toHaveLength(2);
  });

  it("may be each other's parents, or their own", () => {
    const joiner = createJoiner([s("a", "b", 0, 10), s("b", "a", 5, 10), s("self", "self", 7, 1)]);
    expect(joiner.take("app", 0, 10)).toBeNull();
    expect(
      joiner
        .rest()!
        .spans.map((x) => x.span.spanId)
        .sort(),
    ).toEqual(["a", "b", "self"]);
  });

  it("use the parent of their own service when two services share a span id", () => {
    const joined = createJoiner([s("in", "app", 0, 50), s("in", "app", 0, 40, 2), s("db", "in", 5, 5, 2)]).take("app", 0, 50)!;
    expect(joined.spans.map((x) => [x.span.spanId, x.span.sourceId])).toEqual([
      ["in", 1],
      ["in", 2],
      ["db", 2],
    ]);
  });
});

it("says whether it was the backend only as far as both sides tell", () => {
  const ask = (httpStatus: number | null, backendMs: number, backendFailed = false, durationMs = 90) =>
    answerOf({ httpStatus, durationMs, backendMs, backendFailed });
  expect(ask(0, 40)).toBe("lost_after_backend");
  expect(ask(503, 40, true)).toBe("backend_failed");
  expect(ask(502, 40)).toBe("failed_between");
  expect(ask(200, 60)).toBe("mostly_backend");
  expect(ask(200, 30)).toBe("mostly_outside");
  expect(ask(404, 45, true)).toBe("both");
  expect(ask(null, 45)).toBe("both");
  expect(ask(200, 91)).toBe("unknown");
  expect(ask(200, 0, false, 0)).toBe("unknown");
});
