// @vitest-environment happy-dom
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createPulso } from "../src/index.js";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen } from "../src/react.js";
import { useExperiment } from "../src/experiments.js";
import { fakeServer, options } from "./helpers.js";

afterEach(() => vi.restoreAllMocks());

it("registra una exposición real aunque coincida con el default y excluye simulaciones", async () => {
  const server = fakeServer(() => ({ json: { flags: { offer: "a" } } }));
  const client = createPulso(options({ debug: true, fetch: server.fetch, defaults: { offer: "a" } }));
  function Offer() {
    return <p>{useExperiment("offer")}</p>;
  }
  const view = render(
    <PulsoProvider client={client}>
      <Offer />
    </PulsoProvider>,
  );
  await act(() => client.refreshFlags());
  act(() => client.simulateFlag?.("offer", "b"));
  await client.flush();
  expect(
    server
      .events()
      .filter((e) => e.name === "experiment_exposure")
      .map((e) => e.props.variant),
  ).toEqual(["a"]);
  view.unmount();
  client.close();
});

it("useFlag se actualiza cuando llegan los flags y useScreen registra la vista", async () => {
  const server = fakeServer((path) => (path === "/v1/flags" ? { json: { flags: { paywall: "v2" } } } : { json: {} }));
  const client = createPulso(options({ fetch: server.fetch, defaults: { paywall: "control" } }));
  const View = () => {
    useScreen("Paywall");
    return <p>{useFlag("paywall", "control")}</p>;
  };
  render(
    <PulsoProvider client={client}>
      <View />
    </PulsoProvider>,
  );
  expect(screen.getByText("control")).toBeTruthy();
  await act(() => client.refreshFlags());
  expect(screen.getByText("v2")).toBeTruthy();
  await client.flush();
  expect(server.events().some((e: any) => e.kind === "screen" && e.name === "Paywall")).toBe(true);
  client.close();
});

it("PulsoErrorBoundary muestra el fallback y envía el error con el component stack", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const server = fakeServer();
  const client = createPulso(options({ fetch: server.fetch }));
  const Boom = () => {
    throw new Error("render roto");
  };
  render(
    <PulsoProvider client={client}>
      <PulsoErrorBoundary fallback={<p>Algo salió mal</p>}>
        <Boom />
      </PulsoErrorBoundary>
    </PulsoProvider>,
  );
  expect(screen.getByText("Algo salió mal")).toBeTruthy();
  await client.flush();
  const error = server.events().find((e: any) => e.kind === "error");
  expect(error).toMatchObject({ message: "render roto", handled: false, tags: { mechanism: "ErrorBoundary" } });
  expect(error.extra.componentStack).toContain("Boom");
  client.close();
});
