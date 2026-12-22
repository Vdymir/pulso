// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { useState } from "react";
import { DataTable } from "../src/charts.tsx";
import { usePrevious, useReleases } from "../src/hooks.ts";
import { Change, Menu, PageHead, Period, Section, Tabs, useCompared, useSectionCounts } from "../src/section.tsx";
import { AccountContext, findItems, type NavGroup, PortfolioShell, Shell } from "../src/shell.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.location.hash = "";
});

// ───────── DataTable ─────────

const rows = Array.from({ length: 60 }, (_, i) => ({ name: `Row ${i}`, n: i }));
const columns = [
  { key: "name", label: "Name", render: (r: (typeof rows)[number]) => r.name },
  { key: "n", label: "Count", num: true, render: (r: (typeof rows)[number]) => r.n },
];

it("stays a table for assistive technology when the layout turns it into a list", () => {
  const { container } = render(<DataTable rows={rows.slice(0, 2)} columns={columns} />);
  // The attributes, not the implicit roles: `display: block` removes those.
  for (const [selector, role] of [
    ["table", "table"],
    ["thead", "rowgroup"],
    ["tbody", "rowgroup"],
    ["tr", "row"],
    ["th", "columnheader"],
    ["td", "cell"],
  ] as const)
    for (const el of container.querySelectorAll(selector)) expect(el.getAttribute("role")).toBe(role);
  const cells = container.querySelectorAll("tbody tr:first-child td");
  expect([...cells].map((c) => c.getAttribute("data-label"))).toEqual([null, "Count"]);
});

it("names a column of buttons for screen readers", () => {
  render(<DataTable rows={rows.slice(0, 1)} columns={[...columns, { key: "x", label: "", render: () => null }]} />);
  expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();
});

it("shows long tables in steps", () => {
  render(<DataTable rows={rows} columns={columns} limit={10} />);
  expect(screen.getAllByRole("row")).toHaveLength(11);
  fireEvent.click(screen.getByRole("button", { name: "Show 40 more" }));
  expect(screen.getAllByRole("row")).toHaveLength(51);
  fireEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
  expect(screen.getAllByRole("row")).toHaveLength(61);
  expect(screen.queryByRole("button")).toBeNull();
});

// ───────── Change, Section, Menu, Tabs ─────────

it("writes a change in words and colors only clear bad news", () => {
  const show = (props: Parameters<typeof Change>[0]) => {
    cleanup();
    const { container } = render(<Change {...props} />);
    const el = container.querySelector(".delta");
    return el && [el.textContent, el.classList.contains("bad")];
  };
  expect(show({ now: 191, before: 100, days: 30, worse: "up" })).toEqual(["↑ 91%up 91% on the 30 days before", true]);
  expect(show({ now: 191, before: 100, days: 30 })).toEqual(["↑ 91%up 91% on the 30 days before", false]);
  expect(show({ now: 103, before: 100, days: 30, worse: "up" })?.[1]).toBe(false);
  expect(show({ now: 0.976, before: 0.994, days: 7, unit: "points", worse: "down" })).toEqual([
    "↓ 1.8 ptsdown 1.8 pts on the 7 days before",
    true,
  ]);
  expect(show({ now: 100, before: 100, days: 7 })?.[0]).toBe("= 0%no change on the 7 days before");
  expect(show({ now: 5, before: 0, days: 7 })).toBeNull();
  expect(show({ now: 5, before: null, days: 7 })).toBeNull();
});

it("swaps a section for its table", () => {
  render(
    <Section title="Vital signs" table={<p>as a table</p>}>
      <p>as a chart</p>
    </Section>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show table" }));
  expect(screen.getByText("as a table")).toBeTruthy();
  expect(screen.queryByText("as a chart")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show chart" }));
  expect(screen.getByText("as a chart")).toBeTruthy();
});

it("closes a menu with Escape, a choice or a click outside, and keeps its content in the document", () => {
  render(
    <Menu button="Download CSV">
      <button type="button">Users</button>
    </Menu>,
  );
  const trigger = screen.getByRole("button", { name: "Download CSV" });
  const open = () => trigger.getAttribute("aria-expanded");
  expect(screen.getByRole("button", { name: "Users" })).toBeTruthy();
  fireEvent.click(trigger);
  expect(open()).toBe("true");
  fireEvent.keyDown(screen.getByRole("button", { name: "Users" }), { key: "Escape" });
  expect(open()).toBe("false");
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Users" }));
  expect(open()).toBe("false");
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(open()).toBe("false");
});

it("moves between tabs with the arrow keys", () => {
  const Example = () => {
    const [current, setCurrent] = useState("a");
    const items = ["a", "b", "c"].map((id) => ({ id, label: `Tab ${id}` }));
    return (
      <Tabs label="Views" current={current} items={items} onSelect={setCurrent}>
        Panel {current}
      </Tabs>
    );
  };
  render(<Example />);
  fireEvent.keyDown(screen.getByRole("tab", { name: "Tab a" }), { key: "ArrowLeft" });
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Tab c");
  expect(document.activeElement?.textContent).toBe("Tab c");
  expect(screen.getByRole("tabpanel", { name: "Tab c" }).textContent).toBe("Panel c");
});

// ───────── Shell ─────────

const nav: NavGroup[] = [
  { label: null, items: [{ id: "overview", en: "Overview", es: "Resumen", href: "#/apps/demo/overview" }] },
  {
    label: "Stability",
    items: [
      { id: "errors", en: "Errors", es: "Errores", href: "#/apps/demo/errors" },
      { id: "retention", en: "Retention", es: "Retención", href: "#/apps/demo/retention" },
    ],
  },
];
const apps = [
  { id: "demo", name: "Demo" },
  { id: "other", name: "Other" },
];

it("finds sections in either language, without accents, best match first", () => {
  const ids = (text: string) => findItems(nav, text).map((i) => i.id);
  expect(ids("retencion")).toEqual(["retention"]);
  expect(ids("RES")).toEqual(["overview", "errors"]);
  expect(ids("er")).toEqual(["errors", "overview"]);
  expect(ids("  ")).toEqual([]);
});

const Counts = () => {
  useSectionCounts({ errors: { n: 3, label: "3 open issues" }, retention: { n: 0, label: "none" } });
  return null;
};

it("keeps the section when the app changes, and describes counts apart from the link's name", async () => {
  vi.stubGlobal("fetch", async () => Response.json(apps));
  render(
    <Shell app={{ id: "demo", name: "Demo" }} nav={nav} current="errors" title="Errors" tools={<Period days={7} />}>
      <Counts />
    </Shell>,
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Demo");
  expect(screen.getByRole("heading", { level: 2, name: "Errors" })).toBeTruthy();
  const link = screen.getByRole("link", { name: "Errors" });
  expect(link.getAttribute("data-count")).toBe("3");
  expect(document.getElementById(link.getAttribute("aria-describedby") ?? "")?.textContent).toBe("3 open issues");
  expect(screen.getByRole("link", { name: "Retention" }).hasAttribute("data-count")).toBe(false);
  await screen.findByRole("option", { name: "Other" });
  fireEvent.change(screen.getByRole("combobox", { name: "Switch app" }), { target: { value: "other" } });
  expect(window.location.hash).toBe("#/apps/other/errors");
});

it("names a comparison only while the page has one", () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  const Page = ({ compared }: { compared: boolean }) => {
    useCompared(compared);
    return null;
  };
  const shell = (compared: boolean) => (
    <Shell app={{ id: "demo", name: "Demo" }} nav={nav} current="overview" title="Overview" tools={<Period days={7} />}>
      <Page compared={compared} />
    </Shell>
  );
  const { rerender } = render(shell(false));
  expect(screen.queryByText(/compared with/)).toBeNull();
  rerender(shell(true));
  expect(screen.getByText(/compared with the 7 days before$/)).toBeTruthy();
  rerender(shell(false));
  expect(screen.queryByText(/compared with/)).toBeNull();
});

it("lists sections and the user while typing, and clears with Escape", () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  render(
    <Shell app={{ id: "demo", name: "Demo" }} nav={nav} current="overview">
      {null}
    </Shell>,
  );
  const box = screen.getByRole("searchbox") as HTMLInputElement;
  const form = screen.getByRole("search");
  fireEvent.change(box, { target: { value: "ret" } });
  expect(
    within(form)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href")),
  ).toEqual(["#/apps/demo/retention", "#/apps/demo/users/ret"]);
  box.focus();
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("Retention");
  fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
  expect(box.value).toBe("");
  expect(document.activeElement).toBe(box);
});

it("shows server pages only to admins, and the title as the first heading", () => {
  const principal = { kind: "member", id: "m1", name: "Ana", email: "ana@example.invalid", role: "viewer", permissions: [] };
  const page = (isAdmin: boolean) => (
    <AccountContext value={{ principal: principal as never, isAdmin, signOut: () => {} }}>
      <PortfolioShell current="portfolio" apps={apps}>
        <PageHead title="Portfolio" />
      </PortfolioShell>
    </AccountContext>
  );
  const { rerender } = render(page(false));
  const links = () =>
    within(screen.getByRole("navigation"))
      .getAllByRole("link")
      .map((a) => a.textContent);
  expect(links()).toEqual(["Portfolio", "Demo", "Other"]);
  expect(screen.getByRole("heading", { level: 1, name: "Portfolio" })).toBeTruthy();
  rerender(page(true));
  expect(links()).toEqual(["Portfolio", "Demo", "Other", "Access", "Security", "Activity log", "System"]);
});

// ───────── Requests that nobody waits for ─────────

const Probe = ({ days }: { days: number | null }) => {
  const previous = usePrevious("demo", days);
  const { flags, settled, failed } = useReleases("demo", days);
  return <output>{JSON.stringify({ previous, flags: flags.length, settled, failed })}</output>;
};
const seen = () => JSON.parse(screen.getByRole("status").textContent ?? "") as Record<string, unknown>;

it("compares complete days and asks for nothing until the page has its data", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const daily = Array.from({ length: 7 }, (_, i) => ({ users: 1, sessions: 1, errors: 0, revenue: i + 1 }));
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input);
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path.includes("/reports/preview"))
      return Response.json({ widgets: [{ id: "sessions", type: "kpi", metric: "sessions", value: 30, previous: 20 }] });
    if (path.includes("/overview")) return Response.json({ daily });
    return Response.json({ platforms: [] });
  });
  const { rerender } = render(<Probe days={null} />);
  expect(calls).toHaveLength(0);
  rerender(<Probe days={3} />);
  await waitFor(() => expect((seen().previous as { change: object } | null)?.change).toHaveProperty("sessions"));
  expect(seen().previous).toMatchObject({
    change: { sessions: { now: 30, before: 20 }, net_revenue: { now: 4 + 5 + 6, before: 1 + 2 + 3 } },
  });
  expect(calls.some((c) => c.path.endsWith("/overview?days=7"))).toBe(true);
  const range = calls.find((c) => c.path.includes("/reports/preview"))?.body as { range: { type: string; to: string } };
  expect(range.range.type).toBe("absolute");
  expect(range.range.to < new Date().toISOString().slice(0, 10)).toBe(true);
});

it("takes refunds off the revenue of both periods", async () => {
  // Three days before, three complete days and today, with a refund in each period.
  const refunds = [0, -5, 0, 0, 0, -15, -100];
  const daily = refunds.map((refund) => ({ users: 1, sessions: 1, errors: 0, revenue: 10, refunds: refund }));
  vi.stubGlobal("fetch", async (input: string) => Response.json(String(input).includes("/overview") ? { daily } : {}));
  render(<Probe days={3} />);
  await waitFor(() => expect(seen().previous).toMatchObject({ change: { net_revenue: { now: 15, before: 25 } } }));
});

it("stays silent when those requests fail or answer something else", async () => {
  vi.stubGlobal("fetch", async (input: string) =>
    String(input).includes("release-health") ? Response.json({ message: "no" }, { status: 500 }) : Response.json([]),
  );
  render(<Probe days={7} />);
  await waitFor(() => expect(seen()).toEqual({ previous: null, flags: 0, settled: true, failed: true }));
});
