// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { AppInfo, OtaAdoption, OtaRollout, OtaUpdate, Principal } from "../src/api.ts";
import { AccessProvider } from "../src/session.tsx";
import { OtaTab } from "../src/tabs/Ota.tsx";
import { rollbackCommand } from "../src/tabs/ota/commands.ts";

const DAY = 86_400_000;
const update = (id: string, next: Partial<OtaUpdate> = {}): OtaUpdate => ({
  id,
  channel: "production",
  platform: "ios",
  runtimeVersion: "1.0.0",
  createdAt: Date.UTC(2026, 11, 20),
  publishedAt: Date.UTC(2026, 11, 20),
  keyId: "main",
  message: `Update ${id}`,
  rollbackOf: null,
  current: false,
  rollout: null,
  ...next,
});
const NOW = update("now", { current: true });
const ANDROID = update("android", { platform: "android", current: true });
const BETA = update("beta", { channel: "beta", runtimeVersion: "2.0.0", current: true });
const OLD = update("old");

let settings: { enabled: boolean; certificates: { keyId: string; fingerprint: string; expiresAt: number }[] };
let active: OtaUpdate[];
let rollouts: OtaUpdate[];
/** Answers a change of a rollout. */
let onChange: (body: Record<string, unknown>) => Response;
let history: (query: URLSearchParams) => Response;
let adoption: () => Response;
let calls: { method: string; url: URL }[];
const seen = (platforms: OtaAdoption["platforms"]) => () => Response.json({ platforms });

beforeEach(() => {
  settings = { enabled: true, certificates: [{ keyId: "main", fingerprint: "AA", expiresAt: Date.now() + 1000 * DAY }] };
  active = [NOW, ANDROID, BETA];
  rollouts = [];
  history = () => Response.json({ updates: [NOW, ANDROID, BETA, OLD], next: null });
  adoption = seen([]);
  calls = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = async (app: Partial<AppInfo> = {}, permissions: Principal["permissions"] = ["read"]) => {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://localhost");
    calls.push({ method: init.method ?? "GET", url });
    if (init.method === "PUT") return onChange(JSON.parse(init.body as string));
    if (url.pathname.endsWith("/ota/active")) return Response.json({ updates: active, rollouts });
    if (url.pathname.endsWith("/ota/adoption")) return adoption();
    if (url.pathname.endsWith("/ota/updates")) return history(url.searchParams);
    return Response.json({
      manifestUrl: "https://pulso.example.invalid/v1/updates/app_1",
      stored: { assets: 12, bytes: 3_400_000 },
      ...settings,
    });
  });
  render(
    <AccessProvider principal={{ permissions } as Principal}>
      <OtaTab app={{ id: "app_1", ...app } as AppInfo} days={30} sub={[]} reloadApp={() => {}} />
    </AccessProvider>,
  );
};
const section = async (name: string) => within((await screen.findByRole("heading", { name })).closest("section")!);
const rowOf = (within_: ReturnType<typeof within>, text: string) => within(within_.getByText(text).closest("tr")!);

it("shows who was seen running each update, as a sample and never as installs", async () => {
  adoption = seen([{ platform: "ios", users: 8, updates: [{ id: "now", users: 6, lastSeen: 1 }] }]);
  await open();
  const now = await section("What apps receive now");
  await screen.findByText(/sample, not installs or downloads/);
  expect(rowOf(now, "Update now").getByText("75.0%")).toBeTruthy();
  expect(rowOf(now, "Update now").getByText("6 people")).toBeTruthy();
  expect(rowOf(now, "Update beta").getByText("0.0%")).toBeTruthy();
  // Nothing measured is not the same as nobody.
  expect(rowOf(now, "Update android").getByText("Not measured")).toBeTruthy();
  expect(screen.getByText(/last 30 days \(iOS: 8\)/)).toBeTruthy();
});

it("says why adoption is unknown instead of showing zeros", async () => {
  await open({ modules: ["errors"] });
  expect(await screen.findByText(/turn on the Performance module/)).toBeTruthy();
  expect(screen.queryByText("0.0%")).toBeNull();
  cleanup();
  adoption = () => Response.json({ error: "busy" }, { status: 503 });
  await open();
  expect(await screen.findByText("Could not load who runs each update.")).toBeTruthy();
  expect(screen.queryByText("Seen running it")).toBeNull();
});

it("filters what apps receive and the history by channel, platform and runtime", async () => {
  await open();
  const now = await section("What apps receive now");
  const filters = within(await screen.findByRole("group", { name: "Filter updates" }));
  const runtime = filters.getByRole("combobox", { name: "Runtime" }) as HTMLSelectElement;
  expect([...runtime.options].map((o) => o.text)).toEqual(["All runtimes", "1.0.0", "2.0.0"]);
  fireEvent.change(filters.getByRole("combobox", { name: "Platform" }), { target: { value: "ios" } });
  fireEvent.change(filters.getByRole("combobox", { name: "Channel" }), { target: { value: "beta" } });
  fireEvent.change(runtime, { target: { value: "2.0.0" } });
  expect(now.getAllByRole("row")).toHaveLength(2);
  expect(now.getByText("Update beta")).toBeTruthy();
  const last = calls.filter(({ url }) => url.pathname.endsWith("/ota/updates")).at(-1)!.url.searchParams;
  expect(Object.fromEntries(last)).toEqual({ limit: "25", platform: "ios", channel: "beta", runtimeVersion: "2.0.0" });
  fireEvent.change(runtime, { target: { value: "1.0.0" } });
  expect(now.getByText("No updates match these filters.")).toBeTruthy();
});

it("prepares the rollback command and sends nothing to the server", async () => {
  await open();
  const past = await section("History");
  await past.findByText("Update old");
  // Only what no build receives any more can come back.
  expect(past.getAllByRole("button", { name: /Go back to this/ })).toHaveLength(1);
  expect(rowOf(past, "Update now").getByText("Active")).toBeTruthy();
  const before = calls.length;
  fireEvent.click(past.getByRole("button", { name: /Go back to this.*Update old/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Go back to this update" }));
  const command = `PULSO_API_TOKEN=pat_… npx @vdymirlabs/pulso-cli ota rollback --endpoint ${location.origin} --app app_1 \\
  --to old --private-key ../keys/private-key.pem`;
  expect(dialog.getByText((_, element) => element?.tagName === "PRE").textContent).toBe(command);
  const written: string[] = [];
  vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => written.push(text) } });
  fireEvent.click(dialog.getByRole("button", { name: "Copy command" }));
  expect(written).toEqual([command]);
  expect(dialog.getByText(/which must never leave your side/)).toBeTruthy();
  // No field takes a key, here or anywhere else on the page.
  expect(document.querySelector("input, textarea")).toBeNull();
  expect(calls).toHaveLength(before);
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

it("names the key when an app has more than one, and keeps app IDs from looking like flags", () => {
  const old = update("old", { keyId: "second" });
  expect(rollbackCommand("app_1", old, true)).toEndWith("--private-key ../keys/private-key.pem --key-id second");
  expect(rollbackCommand("-app", old, false)).toContain(" --app=-app ");
});

it("loads the history in pages and recovers from a failure", async () => {
  let broken = true;
  history = (query) =>
    query.get("before") === null
      ? Response.json({ updates: [NOW], next: 7 })
      : broken
        ? Response.json({ error: "busy" }, { status: 500 })
        : Response.json({ updates: [OLD], next: null });
  await open();
  const past = await section("History");
  fireEvent.click(await past.findByRole("button", { name: "Load more" }));
  const retry = await past.findByRole("button", { name: "Retry" });
  expect(past.getByText("Update now")).toBeTruthy();
  broken = false;
  fireEvent.click(retry);
  await past.findByText("Update old");
  expect(past.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(calls.at(-1)?.url.searchParams.get("before")).toBe("7");
});

it("explains how to start, and that nothing is delivered while updates are off", async () => {
  settings = { enabled: false, certificates: [] };
  active = [];
  await open();
  expect(await screen.findByText(/pulso-cli ota enable --endpoint/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "History" })).toBeNull();
  cleanup();

  active = [NOW];
  settings.certificates = [{ keyId: "main", fingerprint: "AA", expiresAt: Date.now() + 10 * DAY }];
  await open();
  expect((await screen.findByRole("status")).textContent).toContain("apps receive nothing");
  expect(screen.queryByRole("heading", { name: "What apps receive now" })).toBeNull();
  await screen.findByText("Update old");
  expect(screen.queryByRole("button", { name: /Go back/ })).toBeNull();
  expect(screen.getByText(/^Expires/).closest(".level")).toBeTruthy();
});

describe("gradual rollouts", () => {
  const rollout = (next: Partial<OtaRollout> = {}): OtaRollout => ({
    status: "active",
    percentage: 5,
    revision: 3,
    startedAt: 1,
    updatedAt: 1,
    ...next,
  });
  const next = (over: Partial<OtaRollout> = {}) => update("next", { rollout: rollout(over) });
  beforeEach(() => {
    rollouts = [next()];
    history = () => Response.json({ updates: [...rollouts, NOW, ANDROID, OLD], next: null });
  });
  const openDialog = async () => {
    const section_ = await section("Gradual rollouts");
    fireEvent.click(section_.getByRole("button", { name: /Change.*Update next/ }));
    return within(screen.getByRole("dialog", { name: "Change rollout" }));
  };

  it("tells who is offered an update apart from who was seen running it", async () => {
    adoption = seen([{ platform: "ios", users: 100, updates: [{ id: "next", users: 2, lastSeen: 1 }] }]);
    await open();
    const row = rowOf(await section("Gradual rollouts"), "Update next");
    expect(row.getByText("5%")).toBeTruthy();
    expect(await row.findByText("2.0%")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Offered to" })).toBeTruthy();
    expect((await section("What apps receive now")).queryByText("Update next")).toBeNull();
    // Without permission to publish there is nothing to press.
    expect(row.queryByRole("button")).toBeNull();
  });

  it("raises the percentage from the revision on screen", async () => {
    const bodies: unknown[] = [];
    onChange = (body) => {
      bodies.push(body);
      rollouts = [next({ percentage: 25, revision: 4 })];
      return Response.json(rollouts[0]);
    };
    await open({}, ["read", "ota"]);
    const dialog = await openDialog();
    expect((dialog.getByRole("spinbutton") as HTMLInputElement).value).toBe("25");
    fireEvent.click(dialog.getByRole("button", { name: "Raise percentage" }));
    expect(await screen.findByText("25%")).toBeTruthy();
    expect(bodies).toEqual([{ revision: 3, percentage: 25 }]);
    expect(calls.find(({ method }) => method === "PUT")!.url.pathname).toBe("/api/apps/app_1/ota/updates/next/rollout");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the newest state when somebody else changed it first", async () => {
    onChange = () => {
      rollouts = [next({ status: "paused", revision: 4 })];
      return Response.json({ error: "The rollout changed meanwhile" }, { status: 409 });
    };
    await open({}, ["read", "ota"]);
    const dialog = await openDialog();
    fireEvent.click(dialog.getByRole("button", { name: "Pause" }));
    expect(await screen.findByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.getByText(/Paused at 5%: nobody new gets it/)).toBeTruthy();
  });

  it("asks twice before cancelling", async () => {
    const bodies: unknown[] = [];
    onChange = (body) => {
      bodies.push(body);
      rollouts = [next({ status: "cancelled", revision: 4 })];
      return Response.json(rollouts[0]);
    };
    await open({}, ["read", "ota"]);
    const dialog = await openDialog();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel rollout" }));
    expect(bodies).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel it for good" }));
    const section_ = await section("Gradual rollouts");
    expect(await section_.findByText(/Cancelled · 5%/)).toBeTruthy();
    expect(bodies).toEqual([{ revision: 3, status: "cancelled" }]);
    expect(section_.queryByRole("button", { name: /Change/ })).toBeNull();
  });

  it("offers going back to what everyone receives while part of the apps run a newer one", async () => {
    await open();
    const past = await section("History");
    await past.findByText("Update old");
    expect(rowOf(past, "Update now").getByRole("button", { name: /Go back to this/ })).toBeTruthy();
    expect(rowOf(past, "Update next").getByText("Active · 5%")).toBeTruthy();
    expect(rowOf(past, "Update android").getByText("Active")).toBeTruthy();
  });
});
