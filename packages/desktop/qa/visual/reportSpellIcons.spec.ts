import { expect, test } from "@playwright/test";

import { isolateExternalRequests } from "../support/stubExternal";

for (const lang of ["zh", "en"] as const) {
  test(`spell icons in the four engagement panels (${lang})`, async ({
    page,
  }) => {
    const leaked = await isolateExternalRequests(page);
    await page.goto(`/?scene=report-battle&lang=${lang}&icons=sample`);
    const panel = page.getByTestId("engagement-panel");
    for (const tab of ["kick", "dispel", "aura", "cc"]) {
      await page.getByTestId(`engage-tab-${tab}`).click();
      const expandable = panel.locator("tr.rpt-stats-expandable").first();
      if (await expandable.count()) await expandable.click();
      const firstIcon = panel.locator(".rpt-inline-spell img").first();
      await expect(firstIcon).toBeVisible();
      await expect(firstIcon).toHaveAccessibleName(/.+/);
      await expect(firstIcon.locator("..")).toHaveAttribute(
        "title",
        (await firstIcon.getAttribute("alt")) ?? "",
      );
      await expect(panel).toHaveScreenshot(`${tab}-${lang}.png`);
    }
    expect(leaked).toEqual([]);
  });
}
