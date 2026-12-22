// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
import { AcceptInvite } from "../src/Invite.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("moves to the password that needs correcting", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ email: "ana@example.invalid", name: "Ana" }));
  render(<AcceptInvite token="inv_example" onAccepted={() => {}} />);
  const password = await screen.findByLabelText("New password");
  const repeat = screen.getByLabelText("Repeat the password");
  const submit = async (first: string, second: string) => {
    fireEvent.change(password, { target: { value: first } });
    fireEvent.change(repeat, { target: { value: second } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Set password and sign in" }));
    });
  };
  await submit("short", "short");
  expect(document.activeElement).toBe(password);
  expect(password.getAttribute("aria-invalid")).toBe("true");
  await submit("correct horse battery", "correct horse");
  expect(document.activeElement).toBe(repeat);
  expect(password.getAttribute("aria-invalid")).toBeNull();
  expect(repeat.getAttribute("aria-invalid")).toBe("true");
});
