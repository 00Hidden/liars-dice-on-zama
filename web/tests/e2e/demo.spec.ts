import { expect, test } from "@playwright/test";

// The e2e tests force the low tier: software WebGL is too slow for the transmission material.
const DEMO = "/demo?tier=low";

test("the dice are thrown with their values, and later rounds need no button", async ({ page }) => {
  await page.goto(DEMO);
  await expect(page.locator("canvas")).toBeVisible();
  const scene = page.locator("[data-scene='3d']");
  const chips = page.getByRole("list", { name: "Your dice" }).getByRole("listitem");
  await page.getByRole("button", { name: "Start a round" }).click();
  const throwBtn = page.getByRole("button", { name: "Throw your dice" });
  await expect(throwBtn).toBeVisible({ timeout: 20_000 });
  await expect(chips).toHaveText(["·", "·", "·", "·", "·"]);
  await throwBtn.click();
  await expect(chips).toHaveText(["5", "2", "3", "1", "6"], { timeout: 60_000 });
  await expect(scene).toHaveAttribute("data-settled", "true");
  await page.screenshot({ path: "test-results/demo-us1.png" });

  // Later rounds: after the first throw (the permit) the dice fly without a button.
  await page.getByRole("button", { name: "Start a round" }).click();
  await expect(chips).toHaveText(["·", "·", "·", "·", "·"]);
  await expect(chips).toHaveText(["5", "2", "3", "1", "6"], { timeout: 60_000 });
  await expect(throwBtn).toHaveCount(0);
});

test("the 2D stub shows the same data and never loads the scene", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  await page.goto("/demo?screen=2d");
  await expect(page.getByRole("region", { name: "Game (2D)" })).toBeVisible();
  await expect(page.locator("canvas")).toHaveCount(0);
  await page.getByRole("button", { name: "Start a round" }).click();
  await page.getByRole("button", { name: "Throw your dice" }).click({ timeout: 10_000 });
  await expect(page.getByText("Your dice (5): 5, 2, 3, 1, 6")).toBeVisible();
});
