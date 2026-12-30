import { mkdir, writeFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { open } from "./helpers";
import { PENICILLIN } from "./mock/data";

/**
 * Serious and critical axe-core findings on the main screens, one JSON file per screen in e2e-results/a11y.
 * A report for now; E2E_A11Y_STRICT=1 makes a finding fail the run.
 */
const DIR = "e2e-results/a11y";
const CHART = `/patient/${PENICILLIN.mrn}`;
const SCREENS = {
  gateway: "/",
  nursing: "/nursing-board",
  chart: CHART,
  ...Object.fromEntries(
    ["results", "vitals", "imaging", "mar", "orders", "notes", "history", "administrative"].map(
      (tab) => [`chart-${tab}`, `${CHART}#${tab}`],
    ),
  ),
  "print-mar": `/print/${PENICILLIN.mrn}?doc=mar`,
  physician: "/physician-board",
  ancillary: "/ancillary-services",
  lab: "/lab-board",
  radiology: "/radiology-board",
  pharmacy: "/pharmacy-queue",
  finance: "/finance-board",
  analytics: "/analytics",
  "analytics-visuals": "/analytics?view=visuals",
  "admin-controls": "/system-admin",
  "admin-users": "/system-admin?tab=users",
  "admin-audit": "/system-admin?tab=audit",
  "admin-fhir": "/system-admin?tab=fhir_interop",
  dictionary: "/system-admin?tab=dictionary",
};

for (const [name, path] of Object.entries(SCREENS)) {
  test(`accessibility report: ${path}`, async ({ page }) => {
    await open(page, path);
    await page.waitForLoadState("networkidle");
    const { violations } = await new AxeBuilder({ page }).analyze();
    const found = violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map(({ id, impact, help, helpUrl, nodes }) => ({
        id,
        impact,
        help,
        helpUrl,
        count: nodes.length,
        examples: nodes.slice(0, 5).map((n) => ({ target: n.target, html: n.html })),
      }));
    await mkdir(DIR, { recursive: true });
    await writeFile(`${DIR}/${name}.json`, JSON.stringify({ path, violations: found }, null, 2));
    const summary = found.map((v) => `${v.id} (${v.impact}, ${v.count})`).join(", ");
    test.info().annotations.push({ type: "a11y", description: summary || "none" });
    if (process.env.E2E_A11Y_STRICT) expect(summary).toBe("");
  });
}
