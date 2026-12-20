// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "bun:test";
// Load AppView first: it imports every tab, and Errors imports UserLink back from it.
import "../src/AppView.tsx";
import { ErrorsTab } from "../src/tabs/Errors.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const app = {
  id: "app_1",
  name: "Demo",
  publicKey: "pk_demo",
  createdAt: 0,
  revenueCat: { webhookUrl: "https://example.invalid/hook", authorizationHeader: null, signingSecretConfigured: false },
};

it("shows active subscribers apart from historical buyers, with identity coverage", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).includes("/payer-alerts"))
      return Response.json([
        {
          id: "i1",
          type: "CheckoutError",
          users: 5,
          buyers: 5,
          activeSubscribers: 1,
          affectedUsers: 8,
          events: 10,
          identifiedEvents: 8,
          identifiedShare: 0.8,
        },
        // A response from an older server only has `users`.
        { id: "i2", type: "LegacyError", users: 3 },
      ]);
    return Response.json([]);
  });
  render(<ErrorsTab app={app} days={30} sub={[]} reloadApp={() => {}} />);
  const first = (await screen.findByText("CheckoutError")).closest("a") as HTMLElement;
  expect(first.textContent).toContain("1 active subscribers");
  expect(first.textContent).toContain("5 buyers");
  expect(first.textContent).toContain("80.0% of events identified");
  const legacy = screen.getByText("LegacyError").closest("a") as HTMLElement;
  expect(legacy.textContent).toContain("3 buyers");
  expect(legacy.textContent).not.toContain("active subscribers");
  expect(screen.getByText(/does not prove lost revenue/)).toBeTruthy();
});
