import { expect } from "playwright/test";

import {
  createWebTestUser,
  it,
  signIn,
  waitForHydration,
} from "../../utils/browser";

it(
  "captures mixed evidence, recalls intent and undoes the batch",
  { timeout: 90000 },
  async ({ page }) => {
    const { email } = await createWebTestUser();
    await signIn(page, email);
    const home = page.getByRole("region", { name: "DenAtlas", exact: true });
    const capture = home.getByRole("button", { name: "Capture" });
    await waitForHydration(capture);
    await capture.click();
    const text = home.getByPlaceholder(/Paste links/);
    await text.fill(
      "AIHubMix https://gateway.example\nAlternative https://another.example\nTodo: evaluate gateways",
    );
    await home
      .getByPlaceholder(/Why save/)
      .fill("Affordable inference with prepaid credit");
    await text.press("Control+Enter");
    await expect(home.getByText("Saved 2 records")).toBeVisible();
    await expect(
      home.getByText("Todo: evaluate gateways", { exact: true }),
    ).toBeVisible();
    await home.getByRole("searchbox").fill("cheap AI website");
    await expect(home.getByText("Search results")).toBeVisible();
    await expect(home.getByRole("link", { name: "AIHubMix" })).toHaveAttribute(
      "href",
      "https://gateway.example",
    );
    await home.getByText("Show original evidence").first().click();
    await expect(home.locator("article")).toContainText(
      "Todo: evaluate gateways",
    );
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(
          (mode) =>
            document.documentElement.classList.toggle("dark", mode === "dark"),
          theme,
        );
        await page.screenshot({
          path: `atlas-screenshots/${width}-${theme}.png`,
          animations: "disabled",
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(width);
      }
    }
    await home.getByRole("button", { name: "Undo" }).click();
    await expect(home.getByText("Capture undone")).toBeVisible();
    await expect(home.getByRole("link", { name: "AIHubMix" })).toHaveCount(0);
  },
);
