// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "bun:test";
import { createPulso } from "../src/index.js";
import { PulsoProvider } from "../src/react.js";
import { collectSurveyAnswers, PulsoSurvey, SurveyForm } from "../src/survey-ui.js";
import type { Survey } from "../src/types.js";
import { fakeServer, options } from "./helpers.js";

afterEach(() => cleanup());

const checkout: Survey = {
  id: "s1",
  name: "Checkout feedback",
  trigger: "checkout_completed",
  questions: [
    { id: "nps", type: "nps", prompt: "How likely are you to recommend us?", required: true },
    { id: "stars", type: "rating", prompt: "Rate the checkout", required: false, lowLabel: "Bad", highLabel: "Great" },
    { id: "plan", type: "single", prompt: "Which plan?", required: true, choices: ["Free", "Pro"] },
    { id: "uses", type: "multiple", prompt: "What do you use?", required: false, choices: ["Charts", "Alerts", "Flags"] },
    { id: "why", type: "text", prompt: "Anything else?", required: false },
  ],
};

const surveyServer = (surveys: Survey[] = [checkout]) =>
  fakeServer((path) =>
    path === "/v1/surveys"
      ? { json: { surveys } }
      : path === "/v1/flags"
        ? { json: { flags: {} } }
        : { json: { accepted: true } },
  );

const outcomes = (server: ReturnType<typeof fakeServer>) =>
  server.calls.filter((c) => c.path === "/v1/surveys/responses").map((c) => c.body);

describe("collectSurveyAnswers", () => {
  it("leaves out blank optional answers, trims text and reports missing required questions", () => {
    expect(collectSurveyAnswers(checkout, { nps: 0, why: "  " })).toEqual({ ok: false, missing: ["plan"] });
    expect(collectSurveyAnswers(checkout, { nps: 0, plan: "Pro", uses: [], why: "  Fast  " })).toEqual({
      ok: true,
      answers: { nps: 0, plan: "Pro", why: "Fast" },
    });
  });
});

describe("SurveyForm", () => {
  it("draws every question type with accessible names and validates required questions", async () => {
    const submitted: unknown[] = [];
    let dismissed = 0;
    render(<SurveyForm survey={checkout} onSubmit={(a) => submitted.push(a)} onDismiss={() => dismissed++} thanksMs={0} />);
    const dialog = screen.getByRole("dialog", { name: "Checkout feedback" });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(document.activeElement?.textContent).toBe("Checkout feedback");

    // NPS: 0 to 10 with default end labels; rating: 1 to 5 with the survey's labels.
    expect(screen.getByRole("group", { name: /How likely/ }).querySelectorAll("input[type=radio]")).toHaveLength(11);
    expect(screen.getByLabelText("10 of 10")).toBeTruthy();
    expect(screen.getByText("0: Not at all likely")).toBeTruthy();
    expect(screen.getByRole("group", { name: /Rate the checkout/ }).querySelectorAll("input[type=radio]")).toHaveLength(5);
    expect(screen.getByText("5: Great")).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByRole("textbox", { name: "Anything else?" }).getAttribute("maxlength")).toBe("2000");

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dismissed).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(submitted).toEqual([]);
    expect(screen.getAllByText("Please answer this question.")).toHaveLength(2);
    // Focus moves to the first unanswered required question, which points at its error.
    const first = document.activeElement as HTMLInputElement;
    expect(first.name).toBe((screen.getByLabelText("0 of 10") as HTMLInputElement).name);
    expect(first.getAttribute("aria-invalid")).toBe("true");
    const npsGroup = screen.getByRole("group", { name: /How likely/ });
    const errorId = npsGroup.getAttribute("aria-describedby")?.split(" ")[1] ?? "";
    expect(document.getElementById(errorId)?.textContent).toBe("Please answer this question.");

    fireEvent.click(screen.getByLabelText("9 of 10"));
    fireEvent.click(screen.getByLabelText("4 of 5"));
    fireEvent.click(screen.getByLabelText("Pro"));
    fireEvent.click(screen.getByLabelText("Flags"));
    fireEvent.click(screen.getByLabelText("Charts"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Faster charts" } });
    expect(screen.queryByText("Please answer this question.")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Submit" })));
    // Multiple choice keeps the survey's order.
    expect(submitted).toEqual([{ nps: 9, stars: 4, plan: "Pro", uses: ["Charts", "Flags"], why: "Faster charts" }]);
  });

  it("uses Spanish texts for es locales and accepts overrides", () => {
    render(
      <SurveyForm
        survey={checkout}
        locale="es-MX"
        labels={{ submit: "Listo" }}
        onSubmit={() => undefined}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "Cerrar encuesta" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Listo" })).toBeTruthy();
    expect(screen.getByLabelText("3 de 10")).toBeTruthy();
    expect(screen.getByText("10: Muy probable")).toBeTruthy();
    expect(screen.getByText("Selecciona todas las que correspondan.")).toBeTruthy();
    expect(screen.getAllByText("(Obligatoria)", { exact: false })).toHaveLength(2);
  });

  it("leaves out the stylesheet when unstyled and lays the card out inline", () => {
    const { container } = render(
      <SurveyForm survey={checkout} unstyled floating={false} onSubmit={() => undefined} onDismiss={() => undefined} />,
    );
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector(".pulso-survey--floating")).toBeNull();
  });
});

describe("PulsoSurvey", () => {
  it("opens on the trigger, reports shown once and completes through the SDK", async () => {
    const server = surveyServer();
    const client = createPulso(options({ fetch: server.fetch }));
    const completed: string[] = [];
    const view = (thanksMs: number) => (
      <StrictMode>
        <PulsoProvider client={client}>
          <PulsoSurvey thanksMs={thanksMs} onComplete={(s, status) => completed.push(`${s.id}:${status}`)} />
        </PulsoProvider>
      </StrictMode>
    );
    // The thanks stay until the test has read them, however slow the machine is.
    const { rerender } = render(view(60_000));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => client.track("checkout_completed"));
    await screen.findByRole("dialog", { name: "Checkout feedback" });

    fireEvent.click(screen.getByLabelText("10 of 10"));
    fireEvent.click(screen.getByLabelText("Free"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Submit" })));
    expect((await screen.findByRole("status")).textContent).toBe("Thanks for your feedback!");
    expect(completed).toEqual(["s1:sent"]);
    rerender(view(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Shown once and never offered again on this device.
    act(() => client.track("checkout_completed"));
    expect(await client.surveys()).toEqual([]);
    await client.flush();
    expect(outcomes(server).map((o) => [o.surveyId, o.kind, o.answers])).toEqual([
      ["s1", "shown", undefined],
      ["s1", "completed", { nps: 10, plan: "Free" }],
    ]);
    client.close();
  });

  it("records a dismissal from the close button and shows a chosen survey without a trigger", async () => {
    const anytime: Survey = { ...checkout, id: "s2", trigger: null };
    const server = surveyServer([anytime]);
    const client = createPulso(options({ fetch: server.fetch }));
    const [survey] = await client.surveys();
    const closed: string[] = [];
    render(
      <PulsoProvider client={client}>
        <PulsoSurvey survey={survey ?? null} onDismiss={(s) => closed.push(s.id)} />
      </PulsoProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Close survey" }));
    expect(closed).toEqual(["s2"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(async () => expect(await client.surveys()).toEqual([]));
    await client.flush();
    expect(outcomes(server).map((o) => [o.surveyId, o.kind])).toEqual([
      ["s2", "shown"],
      ["s2", "dismissed"],
    ]);
    client.close();
  });

  it("shows nothing without analytics consent and closes when consent is withdrawn", async () => {
    const server = surveyServer([{ ...checkout, trigger: null }]);
    const client = createPulso(options({ fetch: server.fetch, consent: { analytics: false } }));
    const survey = { ...checkout, trigger: null };
    const closed: string[] = [];
    render(
      <PulsoProvider client={client}>
        <PulsoSurvey survey={survey} onClose={(s) => closed.push(s.id)} />
      </PulsoProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => client.setConsent({ analytics: true }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(outcomes(server).map((o) => o.kind)).toEqual(["shown"]));

    act(() => client.setConsent({ analytics: false }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(closed).toEqual(["s1"]);
    await client.flush();
    // No dismissal is recorded without consent.
    expect(outcomes(server).map((o) => o.kind)).toEqual(["shown"]);
    client.close();
  });
});
