import { expect, test } from "./fixtures";

const MINUTE = 60_000;

test("a forgotten tab stops downloading, and comes back on a key press", async ({ page }) => {
  let reads = 0;
  page.on("request", (r) => {
    if (/\/(rest|functions|realtime)\/v1\//.test(r.url())) reads++;
  });
  await page.goto("/nursing-board");
  await expect(page.getByTestId("simulation-strip")).toBeVisible();
  await page.clock.runFor(5 * MINUTE);
  expect(reads).toBeGreaterThan(0);

  await page.clock.runFor(17 * MINUTE);
  await expect(page.getByTestId("paused-screen")).toBeVisible();
  // What was already on its way may finish.
  await page.clock.runFor(2 * MINUTE);
  reads = 0;
  await page.clock.runFor(30 * MINUTE);
  expect(reads, "requests while paused").toBe(0);

  await page.keyboard.press("Shift");
  await expect(page.getByTestId("paused-screen")).toBeHidden();
  await expect.poll(() => reads).toBeGreaterThan(0);
});
