import { expect, test } from "./fixtures";
import { open } from "./helpers";

// A laptop that enlarges the picture to 150% leaves the page this much room.
test.use({ viewport: { width: 1280, height: 585 } });

test("a small laptop gets the compact size, and the whole status board row fits", async ({
  page,
}) => {
  await open(page, "/nursing-board");
  await expect(page.getByText("Open Chart").first()).toBeVisible();
  const { font, smallest, over } = await page.evaluate(() => {
    const table = document.querySelector("table")!;
    return {
      font: parseFloat(getComputedStyle(document.documentElement).fontSize),
      smallest: parseFloat(getComputedStyle(table).fontSize),
      over: table.scrollWidth - table.parentElement!.clientWidth,
    };
  });
  expect(font).toBeCloseTo(13.6, 1);
  expect(smallest).toBeGreaterThanOrEqual(11);
  expect(over, "pixels of the table past the edge").toBeLessThanOrEqual(0);
});
