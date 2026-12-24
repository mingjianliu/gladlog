import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { synthArenaLog } from "../../../parser/src/testing/synthLog";
import { BOOT_TIMEOUT_MS, freshUserData, importLog, launchApp, matchRows } from "../support/launch";

test("从归档读取行动窗口，切换行动并跳到回放", async () => {
  const dir = freshUserData("gladlog-actions-");
  const path = join(dir, "WoWCombatLog-actions.txt");
  writeFileSync(path, synthArenaLog());
  const { app, page } = await launchApp(dir);
  try {
    await importLog(app, page, path);
    await matchRows(page).first().click();
    await page.getByTestId("round-launch").click();
    await page.getByTestId("state-actions").click();
    const panel = page.getByRole("region", { name: "行动窗口" });
    await expect(panel).toBeVisible({ timeout: BOOT_TIMEOUT_MS });
    await expect(panel.getByLabel("选择窗口").locator("option:checked")).toContainText("死亡");
    const action = panel.getByLabel("选择行动");
    await expect(action.locator("option:checked")).toContainText("Delta-Realm");
    await action.selectOption({ index: 1 });
    await expect(action.locator("option:checked")).toContainText("Echo-Realm");
    await expect(panel.getByLabel("行动条件")).toContainText(/原始回合行 [1-9]/);
    await expect(panel).toContainText("不能据此判定失误");
    await panel.getByRole("button", { name: /^回放/ }).click();
    await expect(panel).toBeHidden();
    const mismatch = await page.evaluate(async () => {
      const [match] = await window.gladlog.matches.list();
      return window.gladlog.matches.getActionReview(match!.id, match!.id, match!.startTime + 1);
    });
    expect(mismatch).toBeNull();
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
