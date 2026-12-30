import { expect, test } from "./fixtures";
import { chooseInBar, expectNoSidewaysScroll, open, openChart } from "./helpers";
import { PENICILLIN, STROKE } from "./mock/data";

test("open charts are tabs: switch between them, close one, and a new role starts with none", async ({
  page,
}) => {
  await open(page, "/nursing-board");
  const tabs = page.getByRole("navigation", { name: "Open work" });
  await expect(tabs.getByRole("link")).toHaveText(["Status board"]);
  await page
    .getByRole("table", { name: "Unit census" })
    .getByRole("link", { name: "Marlowe, Edith" })
    .click();
  await expect(tabs.getByRole("link", { name: "Marlowe, Edith" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await tabs.getByRole("link", { name: "Status board" }).click();
  await page
    .getByRole("table", { name: "Unit census" })
    .getByRole("link", { name: "Fenwick, Tobias" })
    .click();
  await expect(tabs.getByRole("link")).toHaveText([
    "Status board",
    "Marlowe, Edith",
    "Fenwick, Tobias",
  ]);

  await tabs.getByRole("link", { name: "Marlowe, Edith" }).click();
  await expect(page).toHaveURL(new RegExp(STROKE.mrn));
  await tabs.getByRole("button", { name: "Close chart of Marlowe, Edith" }).click();
  await expect(page).toHaveURL(/nursing-board/);
  await expect(tabs.getByRole("link")).toHaveText(["Status board", "Fenwick, Tobias"]);

  await chooseInBar(page, "role", /Clinical Pharmacist/);
  await expect(tabs.getByRole("link")).toHaveText(["Pharmacy queue"]);
});

test("the patient column stays beside every tab and opens what it summarises", async ({ page }) => {
  await openChart(page, PENICILLIN.mrn);
  const column = page.getByTestId("patient-column");
  await expect(column).toContainText("Penicillin (Hives)");
  await expect(column).toContainText("Full Code");
  await column.getByRole("button", { name: "Medicines" }).click();
  await expect(page).toHaveURL(/#mar$/);
  await expect(column).toBeInViewport();
  await column.getByRole("button", { name: "Vital signs" }).click();
  await expect(page).toHaveURL(/#vitals$/);
  // The chart has no navigation rail; the menu button opens the same pages.
  await expect(page.getByTestId("nav-rail")).toHaveCount(0);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Laboratory" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 900, height: 844 });
  await expect(column).toBeHidden();
  await expect(page.getByTestId("patient-banner")).toBeVisible();
  await expectNoSidewaysScroll(page);
});
