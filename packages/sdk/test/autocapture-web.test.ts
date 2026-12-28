// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { normalizePath } from "../src/autocapture.js";
import { createPulso } from "../src/index.js";
import { fakeServer, options } from "./helpers.js";

const clients: { close(): void }[] = [];
beforeEach(() => {
  History.prototype.replaceState.call(history, null, "", "/");
  document.body.innerHTML = "";
});
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  vi.restoreAllMocks();
});

const server = () => fakeServer((path) => (path === "/v1/flags" ? { json: { flags: {} } } : { json: { accepted: 1 } }));
/** Autocapture imports its browser module in the background. This file already loaded it, so one turn is enough. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const start = async (extra: Record<string, unknown>) => {
  const s = server();
  const c = createPulso(options({ fetch: s.fetch, app: { version: "1.2.0" }, ...extra }));
  clients.push(c);
  await c.ready;
  await settle();
  return { c, s };
};
const screens = (events: any[]) => events.filter((e) => e.kind === "screen").map((e) => e.name);
const clicks = (events: any[]) => events.filter((e) => e.name === "element_clicked").map((e) => e.props);
/** Whether a history method is the browser's own rather than a patch. */
const isNative = (method: "pushState" | "replaceState") =>
  Reflect.get(history, method) === Reflect.get(History.prototype, method);
const click = (selector: string) => (document.querySelector(selector) as HTMLElement).click();

describe("normalizePath", () => {
  it("replaces numeric, UUID, long hex and email-like segments", () => {
    expect(normalizePath("/users/42/orders")).toBe("/users/:id/orders");
    expect(normalizePath("/o/0f8fa2c1-1d2e-4c3b-9a8f-0123456789ab")).toBe("/o/:id");
    expect(normalizePath("/commit/9fceb02d0ae598e95dc970b74767f19372d61af8")).toBe("/commit/:id");
    expect(normalizePath("/u/jane@example.invalid/x/jane%40example.invalid")).toBe("/u/:id/x/:id");
    expect(normalizePath("/blog/cafe")).toBe("/blog/cafe");
    expect(normalizePath("/")).toBe("/");
  });
});

describe("web screen autocapture", () => {
  it("records the path on load, history changes and popstate, without query or hash", async () => {
    const { c, s } = await start({ autocapture: { screens: true } });
    history.pushState(null, "", "/users/42/orders?tab=paid#top");
    history.replaceState(null, "", "/users/42/orders?tab=all");
    history.pushState(null, "", "/users/43/orders");
    history.pushState(null, "", "/settings");
    // A path change that bypasses the patch, then the browser's back button.
    History.prototype.pushState.call(history, null, "", "/help");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await c.flush();
    expect(screens(s.events())).toEqual(["/", "/users/:id/orders", "/settings", "/help"]);
    const sent = JSON.stringify(
      s
        .events()
        .filter((e: any) => e.kind === "screen")
        .map((e: any) => [e.name, e.props]),
    );
    expect(sent).not.toContain("tab=");
    expect(sent).not.toContain("#top");
    expect(sent).not.toContain("42");
  });

  it("applies excludeScreens and normalizeScreen after the default normalization", async () => {
    const seen: string[] = [];
    const { c, s } = await start({
      autocapture: true,
      excludeScreens: ["/admin"],
      normalizeScreen: (name: string) => {
        seen.push(name);
        return name.startsWith("/private") ? null : name.replace(/^\/users/, "/people");
      },
    });
    history.pushState(null, "", "/users/7");
    history.pushState(null, "", "/admin");
    history.pushState(null, "", "/private/files");
    await c.flush();
    expect(screens(s.events())).toEqual(["/", "/people/:id"]);
    expect(seen).toContain("/users/:id");
    // No app lifecycle on the web.
    expect(s.events().some((e: any) => e.name?.startsWith("app_"))).toBe(false);
  });

  it("skips a screen that repeats the previous name", async () => {
    const { c, s } = await start({ autocapture: { screens: true } });
    c.screen("/pricing");
    history.pushState(null, "", "/pricing");
    await c.flush();
    expect(screens(s.events())).toEqual(["/", "/pricing"]);
  });

  it("removes its history patches and listeners on close", async () => {
    const { c } = await start({ autocapture: true });
    expect(isNative("pushState")).toBe(false);
    // A closed client drops every event, so a listener left behind would only show here.
    const fromWindow = vi.spyOn(window, "removeEventListener");
    const fromDocument = vi.spyOn(document, "removeEventListener");
    c.close();
    expect(isNative("pushState")).toBe(true);
    expect(isNative("replaceState")).toBe(true);
    expect(fromWindow).toHaveBeenCalledWith("popstate", expect.any(Function));
    expect(fromDocument).toHaveBeenCalledWith("click", expect.any(Function), true);
  });

  it("stays off by default", async () => {
    const { c, s } = await start({});
    expect(isNative("pushState")).toBe(true);
    document.body.innerHTML = '<button id="buy">Buy</button>';
    history.pushState(null, "", "/next");
    click("#buy");
    await c.flush();
    expect(screens(s.events())).toEqual([]);
    expect(clicks(s.events())).toEqual([]);
  });

  it("sends nothing without analytics consent", async () => {
    const { c, s } = await start({ autocapture: true, consent: { analytics: false } });
    document.body.innerHTML = '<button id="buy">Buy</button>';
    history.pushState(null, "", "/next");
    click("#buy");
    await c.flush();
    expect(s.events().filter((e: any) => e.kind === "screen" || e.kind === "track")).toEqual([]);
  });
});

describe("web click autocapture", () => {
  it("sends only tag, data-pulso name, id and route", async () => {
    const { c, s } = await start({ autocapture: { clicks: true } });
    c.setSuperProperties({ plan: "pro" });
    History.prototype.pushState.call(history, null, "", "/cart/42?coupon=SECRET");
    document.body.innerHTML = `
      <button id="buy" data-pulso="checkout" class="primary" aria-label="Pay">Pay <span id="inner">now</span></button>
      <a id="docs" href="https://example.invalid/docs?token=abc">Docs</a>
      <input id="send" type="submit" value="Send 4242">
      <input id="field" type="text" value="typed text">
      <div role="button" id="jane@example.invalid">Account</div>
      <div data-pulso="  ${"x".repeat(120)}  "><p id="card">Card</p></div>
      <p id="plain">Plain text</p>
      <div data-pulso-ignore><button id="secret">Hidden</button></div>`;
    // Stay on the page when the link is clicked.
    document.querySelector("#docs")!.addEventListener("click", (event) => event.preventDefault());
    for (const selector of ["#inner", "#docs", "#send", "#field", "[role=button]", "#card", "#plain", "#secret"]) click(selector);
    await c.flush();
    expect(clicks(s.events())).toEqual([
      { tag: "button", name: "checkout", id: "buy", route: "/cart/:id" },
      { tag: "a", id: "docs", route: "/cart/:id" },
      { tag: "input", id: "send", route: "/cart/:id" },
      { tag: "div", route: "/cart/:id" },
      { tag: "div", name: "x".repeat(100), route: "/cart/:id" },
    ]);
    // No screens without the screens switch, and nothing from the page's text, links or values.
    expect(screens(s.events())).toEqual([]);
    const sent = JSON.stringify(clicks(s.events()));
    for (const secret of ["Pay", "now", "https", "token", "4242", "typed", "primary", "Account", "SECRET", "plan", "Hidden"]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("follows sampling and beforeSend like manual events", async () => {
    const { c, s } = await start({
      autocapture: { clicks: true },
      eventSampleRates: { element_clicked: 0 },
    });
    document.body.innerHTML = '<button id="buy">Buy</button>';
    click("#buy");
    await c.flush();
    expect(clicks(s.events())).toEqual([]);

    const dropped = await start({
      autocapture: { clicks: true },
      beforeSend: (e: any) => (e.name === "element_clicked" ? null : e),
    });
    click("#buy");
    await dropped.c.flush();
    expect(clicks(dropped.s.events())).toEqual([]);
  });
});
