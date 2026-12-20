// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetModules();
});

it.each([
  ["en", "How these metrics are measured", "Data coverage", "Funnel conversion", "Sessions attributed to a user: 3 / 4 (75.0%)"],
  [
    "es",
    "Cómo se miden estas métricas",
    "Cobertura de datos",
    "Conversión del embudo",
    "Sesiones atribuidas a un usuario: 3 / 4 (75,0 %)",
  ],
])("explains metrics and shows coverage in %s", async (lang, summary, coverage, term, line) => {
  localStorage.setItem("pulso:language", lang);
  const { Coverage, CoverageLine, Definitions } = await import("../src/definitions.tsx");
  render(
    <Definitions metrics={["funnel", "activeUsers"]}>
      <Coverage>
        <CoverageLine
          label={lang === "es" ? "Sesiones atribuidas a un usuario" : "Sessions attributed to a user"}
          part={3}
          total={4}
        />
        <CoverageLine label="Empty" part={0} total={0} />
      </Coverage>
    </Definitions>,
  );
  expect(screen.getByText(summary)).toBeTruthy();
  expect(screen.getByText(coverage)).toBeTruthy();
  expect(screen.getByText(term).tagName).toBe("DT");
  expect(screen.getByText(line)).toBeTruthy();
  expect(screen.getByText(lang === "es" ? "Empty: sin datos en este período" : "Empty: no data in this period")).toBeTruthy();
});
