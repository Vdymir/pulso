// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { Principal } from "../src/api.ts";
import { versionsOf } from "../src/api/config.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";
import { changesOf, diffSnapshots, draftOf, parseValue } from "../src/tabs/config/draft.ts";
import { createMock, DEV_ACTIVE, editor, KEYS } from "./remote-config-mock.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  window.location.hash = "";
});

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

const open = async (who: Principal = editor, mock = createMock()) => {
  vi.stubGlobal("fetch", mock.fetch);
  render(
    <AccessProvider principal={who}>
      <AppView appId="app_1" tab="config" sub={[]} />
    </AccessProvider>,
  );
  await screen.findByRole("heading", { name: "Values" });
  return mock;
};

const keyField = (key: string) => screen.getByRole("group", { name: new RegExp(`^${key}\\b`) });

it("parses typed values, validates JSON and builds partial publish patches", () => {
  expect(parseValue("boolean", "true")).toEqual({ value: true });
  expect(parseValue("string", "  hi ")).toEqual({ value: "  hi " });
  expect(parseValue("number", "12.5")).toEqual({ value: 12.5 });
  expect(parseValue("number", "")).toHaveProperty("error");
  expect(parseValue("json", '{"a":[1]}')).toEqual({ value: { a: [1] } });
  expect(parseValue("json", "{bad")).toHaveProperty("error");
  // No SDK reads a scalar from a json key.
  for (const scalar of ['"text"', "5", "true", "null"]) expect(parseValue("json", scalar)).toHaveProperty("error");

  const keys = [...KEYS, { key: "promo", type: "json" as const, defaultValue: { on: true } }];
  const draft = draftOf(keys, DEV_ACTIVE);
  expect(draft.promo).toEqual({ type: "json", text: '{\n  "on": true\n}', enabled: true });
  expect(changesOf(keys, DEV_ACTIVE, draft).values).toEqual({});

  draft.greeting = { ...draft.greeting!, text: "Hola" };
  draft.show_banner = { ...draft.show_banner!, enabled: false };
  draft.promo = { ...draft.promo!, text: '{"on":false}' };
  const changes = changesOf(keys, DEV_ACTIVE, draft);
  expect(changes.errors).toEqual({});
  expect(changes.values).toEqual({
    greeting: { value: "Hola" },
    show_banner: { enabled: false },
    promo: { value: { on: false } },
  });
  draft.theme = { ...draft.theme!, text: "{broken" };
  expect(changesOf(keys, DEV_ACTIVE, draft).errors.theme).toContain("Invalid JSON");

  const older = {
    version: 3,
    values: {
      greeting: { type: "string" as const, value: "Hey", enabled: true },
      max_items: { type: "number" as const, value: 12, enabled: true },
      theme: { type: "json" as const, value: { mode: "dark", contrast: true }, enabled: true },
    },
  };
  expect(diffSnapshots(DEV_ACTIVE, older).map(({ key, kind }) => ({ key, kind }))).toEqual([
    { key: "greeting", kind: "changed" },
    { key: "show_banner", kind: "removed" },
  ]);
  expect(versionsOf([{ version: 1 }, { version: 3 }, { version: 2 }]).map((v) => v.version)).toEqual([3, 2, 1]);
  expect(versionsOf({ versions: [{ version: 2 }] }).map((v) => v.version)).toEqual([2]);
});

it("edits a draft, publishes only changed fields with expectedVersion, and refreshes history", async () => {
  const mock = await open();
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Hi");

  fireEvent.change(within(keyField("greeting")).getByLabelText("Value"), { target: { value: "Hola" } });
  fireEvent.change(within(keyField("max_items")).getByLabelText("Value"), { target: { value: "15" } });
  await click(within(keyField("show_banner")).getByRole("checkbox", { name: /Enabled/ }));
  fireEvent.change(screen.getByLabelText("Publish message (optional)"), { target: { value: "Ready for release" } });

  expect(screen.getByText("3 unpublished changes")).toBeTruthy();
  expect(mock.calls.filter((call) => call.method === "POST")).toHaveLength(0);

  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText(/Published version 5 to Development/);
  const post = mock.calls.find((call) => call.method === "POST" && call.path.endsWith("/config/envs/development/versions"));
  expect(post?.body).toEqual({
    values: { greeting: { value: "Hola" }, max_items: { value: 15 }, show_banner: { enabled: false } },
    message: "Ready for release",
    expectedVersion: 4,
  });
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Hola");
  expect((screen.getByRole("button", { name: "Publish changes" }) as HTMLButtonElement).disabled).toBe(true);
  const history = screen.getByRole("heading", { name: "History" }).closest("section")!;
  expect(await within(history).findByText("v5")).toBeTruthy();
});

it("blocks publishing invalid JSON with an accessible field error and focus", async () => {
  const mock = await open();
  const area = within(keyField("theme")).getByLabelText("Value") as HTMLTextAreaElement;
  fireEvent.change(area, { target: { value: "{ nope" } });
  expect(area.getAttribute("aria-invalid")).toBe("true");
  expect(within(keyField("theme")).getByText(/Invalid JSON:/)).toBeTruthy();

  await click(screen.getByRole("button", { name: "Publish changes" }));
  expect(screen.getByRole("alert").textContent).toContain("Fix the highlighted values before publishing.");
  expect(document.activeElement).toBe(area);
  expect(mock.calls.filter((call) => call.method === "POST")).toHaveLength(0);

  fireEvent.change(area, { target: { value: '{"mode":"light"}' } });
  expect(area.getAttribute("aria-invalid")).toBeNull();
  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText(/Published version 5 to Development/);
  const post = mock.calls.find((call) => call.method === "POST");
  expect(post?.body).toEqual({ values: { theme: { value: { mode: "light" } } }, expectedVersion: 4 });
});

it("marks a stale draft on 409 and requires reloading the latest version before publishing", async () => {
  const mock = await open();
  fireEvent.change(within(keyField("greeting")).getByLabelText("Value"), { target: { value: "Mine" } });
  mock.state.override = (call) => {
    if (call.method !== "POST" || !call.path.endsWith("/versions")) return undefined;
    const env = mock.state.envs.development;
    env.active = {
      ...env.active,
      version: 5,
      values: { ...env.active.values, greeting: { type: "string", value: "Theirs", enabled: true } },
    };
    env.nextVersion = 6;
    env.versions.unshift({ version: 5, message: "Theirs", createdAt: Date.UTC(2026, 11, 21) });
    return Response.json({ error: "This configuration changed since you opened it" }, { status: 409 });
  };
  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText(/Version 5 is active now/);
  expect((screen.getByRole("button", { name: "Publish changes" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Mine");

  mock.state.override = null;
  await click(screen.getByRole("button", { name: "Reload latest version" }));
  await waitFor(() => expect(screen.queryByText(/Version 5 is active now/)).toBeNull());
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Theirs");

  fireEvent.change(within(keyField("greeting")).getByLabelText("Value"), { target: { value: "After" } });
  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText(/Published version 6 to Development/);
  const posts = mock.calls.filter((call) => call.method === "POST" && call.path.endsWith("/versions"));
  expect(posts.map((call) => call.body.expectedVersion)).toEqual([4, 5]);
  expect(posts[1]?.body).toEqual({ values: { greeting: { value: "After" } }, expectedVersion: 5 });
});

it("switches environment, drops the previous draft and requests that environment's data", async () => {
  const mock = await open();
  fireEvent.change(within(keyField("greeting")).getByLabelText("Value"), { target: { value: "Dev only" } });
  await click(screen.getByRole("tab", { name: "Preview" }));
  await screen.findByText(/Editing Preview/);
  expect(mock.calls.some((call) => call.path === "/api/apps/app_1/config/envs/preview/active")).toBe(true);
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Hello");
  expect((within(keyField("greeting")).getByRole("checkbox", { name: /Enabled/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText("No keys for this environment yet.")).toBeTruthy();

  await click(screen.getByRole("tab", { name: "Production" }));
  await screen.findByText(/Editing Production/);
  expect(mock.calls.some((call) => call.path === "/api/apps/app_1/config/envs/production/active")).toBe(true);
});

it("publishes a new key with its default and nothing else to change", async () => {
  const mock = createMock();
  mock.state.keys.push({ ...KEYS[0]!, key: "subtitle", defaultValue: "Welcome" });
  await open(editor, mock);
  expect(screen.getByText("Publishing also adds: subtitle.")).toBeTruthy();
  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText(/Published version 5 to Development/);
  expect(mock.calls.find((call) => call.method === "POST")?.body).toEqual({ values: {}, expectedVersion: 4 });
  expect(mock.state.envs.development.active.values.subtitle).toEqual({ type: "string", value: "Welcome", enabled: true });
  expect(screen.queryByText(/Publishing also adds/)).toBeNull();
  expect((screen.getByRole("button", { name: "Publish changes" }) as HTMLButtonElement).disabled).toBe(true);
});

it("removes archived keys with a publish, even when none is left", async () => {
  const mock = createMock();
  for (const key of mock.state.keys) key.archived = true;
  await open(editor, mock);
  expect(screen.getByText(/Publishing also removes the archived keys: greeting, max_items, show_banner, theme\./)).toBeTruthy();
  await click(screen.getByRole("button", { name: "Publish changes" }));
  await screen.findByText("No active config keys");
  expect(mock.state.envs.development.active.values).toEqual({});
});

it("warns and reports when a rollback restores a snapshot containing an archived key", async () => {
  const mock = createMock();
  const archived = mock.state.keys.find((key) => key.key === "max_items")!;
  archived.archived = true;
  archived.revision = 2;
  await open(editor, mock);
  const history = (await screen.findByRole("heading", { name: "History" })).closest("section")!;
  const h = within(history);
  await h.findByText("Release 3");
  await click(h.getByRole("button", { name: "Roll back to version 2" }));
  const dialog = within(screen.getByRole("dialog", { name: "Roll back Development to version 2?" }));
  await waitFor(() => expect((dialog.getByRole("button", { name: "Roll back" }) as HTMLButtonElement).disabled).toBe(false));
  expect(dialog.getByText(/restores archived keys exactly as they were published: max_items/)).toBeTruthy();
  await click(dialog.getByRole("button", { name: "Roll back" }));
  await screen.findByText(/Rolled back Development to version 2\. Restored archived keys: max_items\./);
});

it("shows a version diff and confirms rollback with a message before posting", async () => {
  const mock = await open();
  const history = (await screen.findByRole("heading", { name: "History" })).closest("section")!;
  const h = within(history);
  await h.findByText("Release 3");
  expect(h.queryByRole("button", { name: /Compare version 4/ })).toBeNull();

  await click(h.getByRole("button", { name: "Compare version 3 with active" }));
  await h.findByText('"Hey"');
  expect(h.getByText("Value changed")).toBeTruthy();
  expect(h.getByText("Removed")).toBeTruthy();

  await click(h.getByRole("button", { name: "Roll back to version 2" }));
  const cancelled = within(screen.getByRole("dialog", { name: "Roll back Development to version 2?" }));
  await waitFor(() => expect((cancelled.getByRole("button", { name: "Roll back" }) as HTMLButtonElement).disabled).toBe(false));
  await click(cancelled.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mock.calls.some((call) => call.method === "POST")).toBe(false);

  await click(h.getByRole("button", { name: "Roll back to version 3" }));
  const dialog = within(screen.getByRole("dialog", { name: "Roll back Development to version 3?" }));
  await waitFor(() => expect((dialog.getByRole("button", { name: "Roll back" }) as HTMLButtonElement).disabled).toBe(false));
  expect(dialog.getByText('"Hey"')).toBeTruthy();
  fireEvent.change(dialog.getByLabelText("Message (optional)"), { target: { value: "Bad release" } });
  await click(dialog.getByRole("button", { name: "Roll back" }));
  await screen.findByText(/Rolled back Development to version 3/);
  expect(screen.queryByRole("dialog")).toBeNull();
  const post = mock.calls.find((call) => call.method === "POST" && call.path.endsWith("/rollback"));
  expect(post?.body).toEqual({ toVersion: 3, message: "Bad release", expectedVersion: 4 });
  expect((within(keyField("greeting")).getByLabelText("Value") as HTMLInputElement).value).toBe("Hey");
  expect(within(keyField("show_banner")).getByText("Default (not published)")).toBeTruthy();
  expect(screen.getByText(/active version v5/)).toBeTruthy();
});
