/**
 * The sidebar alone, light and dark: axe on the menu (WCAG 2.1 AA, no serious or critical violation), it fits
 * 1366×700 with Find products closed, and Find products opens, is remembered and opens itself on its own pages.
 * Read only (the GET-only route block). Run on its own: `npm run test:a11y -- e2e/sidebar.spec.ts`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { open, readOnly } from "./helpers";

const SIDEBAR = "[data-slot=sidebar-container]";

test.use({ viewport: { width: 1366, height: 700 } });

for (const theme of ["light", "dark"] as const) {
  test(`sidebar, ${theme}: axe, fit, Find products`, async ({ page }) => {
    await readOnly(page);
    for (const path of ["/help", "/pl"]) {
      await open(page, path, theme);
      const res = await new AxeBuilder({ page }).include(SIDEBAR).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(bad.map((v) => `${path} · ${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`)).toEqual([]);
    }

    // Outside Find products: closed, and the menu fits without scrolling.
    await open(page, "/help", theme);
    const toggle = page.getByRole("button", { name: "Find products" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await page.locator("[data-sidebar=content]").first().evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0);
    await expect(page.getByRole("link", { name: "Wholesale", exact: true })).toBeHidden();

    // Opened, it's remembered after a reload.
    await toggle.click();
    await expect(page.getByRole("link", { name: "Wholesale", exact: true })).toBeVisible();
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("button", { name: "Find products" })).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Find products" }).click();
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByRole("button", { name: "Find products" })).toHaveAttribute("aria-expanded", "false");

    // On one of its pages it opens itself.
    await open(page, "/pl", theme);
    await expect(page.getByRole("button", { name: "Find products" })).toHaveAttribute("aria-expanded", "true");
  });
}
