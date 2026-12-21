// @vitest-environment happy-dom
import { act, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import { afterEach, expect, it, vi } from "bun:test";
import { createPulso } from "../src/index.js";
import { PulsoErrorBoundary, PulsoProvider, useFlag, useScreen, useSurvey } from "../src/react.js";
import { useExperiment } from "../src/experiments.js";
import { fakeServer, options } from "./helpers.js";

afterEach(() => vi.restoreAllMocks());

it("records real exposures matching defaults and excludes simulations", async () => {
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

it("useFlag updates after refresh and useScreen records the view", async () => {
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

it("PulsoErrorBoundary shows the fallback and reports the component stack", async () => {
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

it("useSurvey shows triggered surveys one at a time and records their outcomes", async () => {
  const question = { id: "nps", type: "nps", prompt: "Recommend us?", required: true };
  const surveys = [
    { id: "s1", name: "First", trigger: "paid", questions: [question] },
    { id: "s2", name: "Second", trigger: "shared", questions: [question] },
  ];
  const server = fakeServer((path) =>
    path === "/v1/surveys"
      ? { json: { surveys } }
      : path === "/v1/flags"
        ? { json: { flags: {} } }
        : { json: { accepted: true } },
  );
  const client = createPulso(options({ fetch: server.fetch }));
  let api: ReturnType<typeof useSurvey> | undefined;
  const Surveys = () => {
    api = useSurvey();
    const { survey, shown } = api;
    useEffect(() => {
      if (survey) shown();
    }, [survey, shown]);
    return <p>{survey ? survey.name : "none"}</p>;
  };
  render(
    <StrictMode>
      <PulsoProvider client={client}>
        <Surveys />
      </PulsoProvider>
    </StrictMode>,
  );
  expect(screen.getByText("none")).toBeTruthy();
  act(() => {
    client.track("paid");
    client.track("shared");
  });
  await waitFor(() => expect(screen.getByText("First")).toBeTruthy());
  await act(async () => {
    expect(await api!.complete({ nps: 9 })).toBe("sent");
  });
  await waitFor(() => expect(screen.getByText("Second")).toBeTruthy());
  act(() => api!.dismiss());
  await waitFor(() => expect(screen.getByText("none")).toBeTruthy());
  await client.flush();
  const sent = server.calls.filter((c) => c.path === "/v1/surveys/responses").map((c) => [c.body.surveyId, c.body.kind]);
  expect(sent).toEqual([
    ["s1", "shown"],
    ["s1", "completed"],
    ["s2", "shown"],
    ["s2", "dismissed"],
  ]);
  client.close();
});
