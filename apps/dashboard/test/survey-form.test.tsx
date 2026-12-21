// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { blankDraft, blankQuestion, checkDraft, SurveyEditor } from "../src/tabs/Surveys.tsx";

afterEach(cleanup);

it("says which field of which question has the first problem", () => {
  const draft = { ...blankDraft(), name: "Checkout" };
  draft.questions[0] = { ...draft.questions[0]!, prompt: "How was it?" };
  draft.questions.push({ ...blankQuestion(draft.questions), prompt: "Plan?", highLabel: "x".repeat(61) });
  expect(checkDraft(draft)).toEqual({
    problem: { text: "Question 2: labels use at most 60 characters.", field: "highLabel", question: 1 },
  });
  expect(checkDraft({ ...draft, sample: "0" })).toEqual({
    problem: { text: "The sample must be from 1 to 100%.", field: "sample" },
  });
});

it("marks the field with the problem and moves there", async () => {
  render(<SurveyEditor appId="app_1" survey={null} />);
  const form = screen.getByRole("form", { name: "New survey" });
  const name = within(form).getByRole("textbox", { name: "Name" });
  expect(document.activeElement).toBe(name);
  const save = async () => {
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Create survey" }));
    });
  };
  await save();
  expect(name.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(name, { target: { value: "Checkout" } });
  expect(name.getAttribute("aria-invalid")).toBeNull();
  await save();
  const prompt = within(within(form).getByRole("group", { name: "Question 1" })).getByRole("textbox", { name: "Question text" });
  await waitFor(() => expect(document.activeElement).toBe(prompt));
  expect(prompt.getAttribute("aria-invalid")).toBe("true");
});
