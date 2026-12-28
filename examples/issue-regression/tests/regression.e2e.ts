import { test } from "@e2e-dev/mobile";
import { expect } from "e2e";

// Issue "ISSUE_ID", reproduced on commit 8f464ccac3c332167104310e84ac399df933edea.
test("issue ISSUE_ID does not happen again", async ({ app, device, screen }) => {
  await app.open();
  await device.locator('role=button label="Pay"').first().waitFor({ state: "visible", timeout: 90000 });
  await device.locator('role="button" label="Remove discount" || label="Remove discount"').tap();
  await device.locator('label="No discount"').first().waitFor({ state: "visible", timeout: 5000 });
  await device.locator('role="button" label="Pay" || label="Pay"').tap();
  // Step 6 waited for the error of the issue, which is not what should happen.
  // What should happen: "It shows the total"
  await expect(screen.getByText("Paid 40")).toBeVisible();
});
