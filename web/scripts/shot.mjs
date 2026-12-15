// Development helper: screenshots of /demo on the real GPU (not software WebGL).
// Usage: node scripts/shot.mjs [tier] [width] [height] [out] [reduced]
import { chromium } from "@playwright/test";

const [tier = "high", w = "1456", h = "816", out = "test-results/shot.png", reduced = "", style = "plates"] =
  process.argv.slice(2);
const browser = await chromium.launch({
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({
  viewport: { width: Number(w), height: Number(h) },
  deviceScaleFactor: 1,
  reducedMotion: reduced ? "reduce" : "no-preference",
});
await page.goto(`http://localhost:3000/demo?tier=${tier}&style=${style}`);
await page.locator("canvas").waitFor();
await page.waitForTimeout(1500);
await page.screenshot({ path: out.replace(/\.png$/, "-idle.png") });
const renderer = await page.evaluate(() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unknown";
});
await page.getByRole("button", { name: "Start a round" }).click();
await page.getByRole("button", { name: "Throw your dice" }).click({ timeout: 20000 });
// One frame in the air (the dice already carry their pips), then wait until they rest.
await page.waitForSelector("[data-scene='3d'][data-settled='false']", { timeout: 20000 });
await page.waitForTimeout(700);
await page.screenshot({ path: out.replace(/\.png$/, "-air.png") });
await page.waitForSelector("[data-scene='3d'][data-settled='true']", { timeout: 30000 });
await page.waitForTimeout(1200);
await page.locator("details summary").click();
await page.screenshot({ path: out });
const fps = await page.evaluate(
  () =>
    new Promise((resolve) => {
      let n = 0;
      const t0 = performance.now();
      const tick = () => {
        n++;
        if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
        else resolve(Math.round((n * 1000) / (performance.now() - t0)));
      };
      requestAnimationFrame(tick);
    }),
);
console.log(JSON.stringify({ tier, renderer, fps, out }));
await browser.close();
