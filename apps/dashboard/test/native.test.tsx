// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import type { DebugFiles, IssueDetail, Principal } from "../src/api.ts";
import { AppView } from "../src/AppView.tsx";
import { AccessProvider } from "../src/session.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const principal = (permissions: Principal["permissions"]): Principal => ({
  kind: "member",
  id: "self",
  name: "Self",
  email: "self@example.invalid",
  role: "editor",
  permissions,
  appIds: ["demo"],
});
const app = { id: "demo", name: "Demo", publicKey: "pk_demo", revenueCat: {} };
const UUID = "7240C87C-8BC8-3118-B7EA-C4EDE7C9382A";
const BUILD_ID = "dbfdf43ad8cb33430e9a822e9146121d2cce4a4f";

const files: DebugFiles = {
  files: [
    {
      id: "f1",
      kind: "r8",
      name: "mapping.txt",
      release: "1.4.0",
      build: "42",
      uuid: null,
      arch: null,
      mapId: "b4fae0",
      size: 969,
      uploadedAt: 0,
    },
    {
      id: "f2",
      kind: "dsym",
      name: "Checkout",
      release: null,
      build: null,
      uuid: UUID,
      arch: "arm64",
      mapId: null,
      size: 9952,
      uploadedAt: 0,
    },
    {
      id: "f3",
      kind: "elf",
      name: "app.android-arm64.symbols",
      release: null,
      build: null,
      uuid: BUILD_ID,
      arch: "arm64",
      mapId: null,
      size: 4_200_000,
      uploadedAt: 0,
    },
  ],
  toolchain: { retrace: true, symbolizer: null },
};

const serve = (routes: Record<string, () => Response>) => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${String(url).split("?")[0]}`;
    calls.push(key);
    if (key.endsWith("/fixes")) return Response.json({ issueId: "i1", fixes: [] });
    return routes[key]?.() ?? Response.json(app);
  });
  return calls;
};

it("lists debug files per exact build, shows missing tools and lets uploaders delete", async () => {
  const calls = serve({
    "GET /api/apps/demo/debug-files": () => Response.json(files),
    "DELETE /api/apps/demo/debug-files/f1": () => new Response(null, { status: 204 }),
  });
  vi.stubGlobal("confirm", () => true);
  render(
    <AccessProvider principal={principal(["read", "write", "sourcemaps"])}>
      <AppView appId="demo" tab="settings" sub={[]} />
    </AccessProvider>,
  );
  const section = await screen.findByRole("region", { name: "Native debug files" });
  await within(section).findByText("1.4.0 (42)");
  expect(section.textContent).toContain(`arm64 ${UUID}`);
  expect(section.textContent).toContain("R8 retrace");
  expect(section.textContent).toContain("llvm-symbolizer not installed");
  expect(section.textContent).toContain("upload-mapping");
  expect(section.textContent).toContain("ELF symbols");
  expect(section.textContent).toContain(`arm64 ${BUILD_ID}`);
  expect(section.textContent).toContain("upload-symbols");
  await act(async () => {
    fireEvent.click(within(section).getAllByRole("button", { name: "Delete" })[0]!);
  });
  expect(calls).toContain("DELETE /api/apps/demo/debug-files/f1");
});

it("hides deletion from members without the sourcemaps permission", async () => {
  serve({ "GET /api/apps/demo/debug-files": () => Response.json(files) });
  render(
    <AccessProvider principal={principal(["read"])}>
      <AppView appId="demo" tab="settings" sub={[]} />
    </AccessProvider>,
  );
  const section = await screen.findByRole("region", { name: "Native debug files" });
  await within(section).findByText("1.4.0 (42)");
  expect(within(section).queryByRole("button", { name: "Delete" })).toBeNull();
});

const detail = (latest: Partial<NonNullable<IssueDetail["latest"]>>): IssueDetail =>
  ({
    issue: {
      id: "i1",
      type: "MetricKitCrash",
      message: "Native crash",
      culprit: "at Checkout + 0x4b4",
      status: "open",
      first_seen: 0,
      last_seen: 0,
      count: 1,
      fatal_count: 1,
      first_release: "1.4.0",
      last_release: "1.4.0",
    },
    latest: {
      id: "e1",
      ts: 0,
      stack: "at capture (checkout.c:7) in Checkout + 0x4b4",
      rawStack: `at Checkout + 0x4b4 {${UUID}}`,
      fatal: 1,
      handled: 0,
      user_key: null,
      platform: "ios",
      app_version: "1.4.0",
      session_id: null,
      tags: null,
      extra: null,
      device: null,
      breadcrumbs: null,
      ...latest,
    },
    daily: [],
    releases: [],
    versions: [],
    platforms: [],
    users: 0,
    payingUsers: 0,
    activeSubscribers: 0,
    identifiedShare: null,
  }) as unknown as IssueDetail;

it("explains how a native stack was symbolicated and keeps the original", async () => {
  serve({
    "GET /api/apps/demo/issues/i1": () =>
      Response.json(detail({ symbolication: { kind: "dsym", status: "partial", missing: [`libdyld.dylib ${UUID}`] } })),
  });
  render(<AppView appId="demo" tab="errors" sub={["i1"]} />);
  await screen.findByText("dSYM · Partly symbolicated");
  expect(screen.getByText("1 images without a dSYM")).toBeTruthy();
  expect(screen.getByText("Original stack trace")).toBeTruthy();
  expect(document.body.textContent).toContain("at capture (checkout.c:7) in Checkout + 0x4b4");
});

it("tells which Android build needs a mapping", async () => {
  serve({
    "GET /api/apps/demo/issues/i1": () =>
      Response.json(
        detail({
          stack: "at a.b(SourceFile:1)",
          rawStack: "at a.b(SourceFile:1)",
          symbolication: { kind: "r8", status: "missing_debug_files", release: "1.4.0", build: "42" },
        }),
      ),
  });
  render(<AppView appId="demo" tab="errors" sub={["i1"]} />);
  await screen.findByText("R8 mapping · No debug file for this build");
  expect(screen.getByText("Upload the R8 mapping for 1.4.0 (42).")).toBeTruthy();
});

it("lists the native libraries and Dart builds without symbols", async () => {
  serve({
    "GET /api/apps/demo/issues/i1": () =>
      Response.json(
        detail({
          stack: "#00 checkout (/src/checkout.c:9)",
          rawStack: `build_id: '${BUILD_ID}'\n#00 abs 0000007a1c2e8668 virt 0000000000000668 _kDartIsolateSnapshotInstructions+0x668`,
          symbolication: { kind: "elf", status: "partial", missing: [`libapp.so ${BUILD_ID}`] },
        }),
      ),
  });
  render(<AppView appId="demo" tab="errors" sub={["i1"]} />);
  await screen.findByText("ELF symbols · Partly symbolicated");
  expect(screen.getByText("1 libraries without symbols")).toBeTruthy();
  expect(document.body.textContent).toContain("#00 checkout (/src/checkout.c:9)");
});
