// Development helper: a few screenshots of the intro after a round starts.
// Usage: node scripts/shot-seq.mjs <out-prefix> [times in ms, comma separated] [style]
import { chromium } from "@playwright/test";

const [prefix = "test-results/seq", times = "700,1600,2400,3200,4500", style = "plates"] =
  process.argv.slice(2);
const browser = await chromium.launch({
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width: 1456, height: 816 }, deviceScaleFactor: 1 });
await page.goto(`http://localhost:3000/demo?tier=high&style=${style}`);
await page.locator("canvas").waitFor();
await page.waitForTimeout(4000);
await page.locator("details summary").click();
await page.locator("details").evaluate((d) => (d.open = true));
await page.getByRole("button", { name: "Start a round" }).click();
await page.locator("details").evaluate((d) => (d.open = false));
let last = 0;
for (const [i, t] of times.split(",").map(Number).entries()) {
  await page.waitForTimeout(t - last);
  last = t;
  await page.screenshot({ path: `${prefix}-${i}.png` });
}
await browser.close();
