// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { IngestLimit, Principal } from "../src/api.ts";
import { IngestLimitCard } from "../src/IngestLimit.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const principal = (permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "viewer",
  permissions,
  appIds: null,
});
const none: IngestLimit = {
  eventsPerMinute: null,
  serverDefault: null,
  effective: null,
  burst: null,
  throttled: 0,
  lastThrottledAt: null,
};

const setup = async (state: IngestLimit, permissions: Principal["permissions"], put?: (body: any) => Response) => {
  const saved: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method !== "PUT") return Response.json(state);
    const body = JSON.parse(String(init.body));
    saved.push(body);
    return put ? put(body) : Response.json(state);
  });
  render(
    <AccessProvider principal={principal(permissions)}>
      <IngestLimitCard appId="app_1" />
    </AccessProvider>,
  );
  await screen.findByText(/This app/);
  return saved;
};
const submit = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save limit" })));

it("saves an own limit, no limit and the server default", async () => {
  const saved = await setup(none, ["read", "manage"], ({ eventsPerMinute }) =>
    Response.json({
      ...none,
      eventsPerMinute,
      effective: eventsPerMinute || null,
      burst: eventsPerMinute ? eventsPerMinute * 10 : null,
    }),
  );
  expect(screen.getByText("This app has no limit.")).toBeTruthy();
  expect(screen.queryByLabelText("Events per minute")).toBeNull();
  fireEvent.change(screen.getByLabelText("Limit"), { target: { value: "custom" } });
  fireEvent.change(screen.getByLabelText("Events per minute"), { target: { value: "1200" } });
  await submit();
  expect(screen.getByText(/1,200 events per minute on average, and up to 12,000 at once/)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Limit saved");
  for (const mode of ["none", "default"]) {
    fireEvent.change(screen.getByLabelText("Limit"), { target: { value: mode } });
    await submit();
  }
  expect(saved).toEqual([{ eventsPerMinute: 1200 }, { eventsPerMinute: 0 }, { eventsPerMinute: null }]);
});

it("shows the server's error and keeps the form", async () => {
  await setup(none, ["read", "manage"], () => Response.json({ error: "Invalid ingest limit" }, { status: 400 }));
  await submit();
  expect(screen.getByRole("alert").textContent).toContain("60 to 10,000,000");
});

it("shows rejections, and no form without permission", async () => {
  await setup(
    { ...none, serverDefault: 600, effective: 600, burst: 6000, throttled: 42, lastThrottledAt: Date.UTC(2026, 11, 21, 16) },
    ["read"],
  );
  expect(screen.getByText(/Requests refused so far: 42/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save limit" })).toBeNull();
});
