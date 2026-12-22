// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  vi.resetModules();
});

it.each([
  [null, "en", "Sign in", "Language", "12.5%"],
  ["fr", "en", "Sign in", "Language", "12.5%"],
  ["es", "es", "Entrar", "Idioma", "12,5 %"],
] as const)("uses the saved language or falls back to English (%s)", async (saved, lang, signIn, selector, percent) => {
  if (saved) localStorage.setItem("pulso:language", saved);
  vi.stubGlobal("fetch", async () => Response.json({ error: "unauthorized" }, { status: 401 }));
  const { App } = await import("../src/App.tsx");
  const { pct } = await import("../src/format.ts");
  render(<App />);
  expect(document.documentElement.lang).toBe(lang);
  expect(await screen.findByRole("button", { name: signIn })).toBeTruthy();
  expect((screen.getByRole("combobox", { name: selector }) as HTMLSelectElement).value).toBe(lang);
  expect(pct(0.125)).toBe(percent);
});

it.each(["en", "es"])("asks for the notification history in the language of the dashboard (%s)", async (lang) => {
  localStorage.setItem("pulso:language", lang);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return url.includes("/alerts")
      ? Response.json({ destinations: [], rules: [], deliveries: [] })
      : Response.json({ id: "demo", name: "Demo", publicKey: "pk_test", revenueCat: {} });
  });
  const { AppView } = await import("../src/AppView.tsx");
  render(<AppView appId="demo" tab="alerts" sub={[]} />);
  expect(
    await screen.findByRole("heading", { name: lang === "es" ? "Notificaciones recientes" : "Recent notifications" }),
  ).toBeTruthy();
  expect(asked).toContain(`/api/apps/demo/alerts?locale=${lang}`);
});

it.each([
  ["en", "ajustes", "Public key", "Settings"],
  ["es", "settings", "Clave pública", "Ajustes"],
])("renders settings in %s and preserves app names", async (lang, tab, title, label) => {
  localStorage.setItem("pulso:language", lang);
  vi.stubGlobal("fetch", async () => Response.json({ id: "demo", name: "Mi aplicación", publicKey: "pk_test", revenueCat: {} }));
  const { AppView } = await import("../src/AppView.tsx");
  render(<AppView appId="demo" tab={tab} sub={[]} />);
  expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Mi aplicación" })).toBeTruthy();
  expect(screen.getByRole("link", { name: label }).getAttribute("href")).toBe("#/apps/demo/settings");
});

it.each([
  ["en", "Below 99.5% over 24 h (at least 1 session)", "Events above 1,500.5 over 24 h"],
  ["es", "Por debajo del 99,5\u00a0% en 24 h (al menos 1 sesión)", "Eventos por encima de 1500,5 en 24 h"],
])("writes the numbers of alert rules in %s", async (lang, crashFree, metric) => {
  localStorage.setItem("pulso:language", lang);
  const { condition } = await import("../src/tabs/Alerts.tsx");
  const rule = { name: "R", destinations: [], enabled: true, windowHours: 24 };
  expect(condition({ ...rule, kind: "crash_free", threshold: 99.5, minSessions: 1 })).toBe(crashFree);
  expect(condition({ ...rule, kind: "metric", metric: "events", condition: "above", threshold: 1500.5 })).toBe(metric);
});
