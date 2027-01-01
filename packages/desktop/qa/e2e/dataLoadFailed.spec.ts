import { expect, test } from "@playwright/test";
import { chmodSync, existsSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

import { synthArenaLog } from "../../../parser/src/testing/synthLog";
import {
  BOOT_TIMEOUT_MS,
  firstMatchId,
  freshUserData,
  importLog,
  launchApp,
} from "../support/launch";

/**
 * A data file of the app that cannot be imported, in the packaged renderer
 * (src/renderer/src/analysisData.ts). Two things only the real browser can
 * tell: that the failure outlives a second import — the reason the way back is
 * a fresh window and not "try again" — and that a fresh window does not end
 * what main is doing: a model call paid for goes on, and its answer is kept.
 */
test("技能数据加载失败 → 说明 → 重新载入窗口恢复,在途的模型调用不断", async () => {
  test.skip(process.platform === "win32", "the stub CLI is a shell script");
  const userData = freshUserData("gladlog-e2e-data-");
  const cli = join(userData, "claude-stub.sh");
  const answered = join(userData, "answered");
  writeFileSync(
    cli,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi
cat > /dev/null
sleep 6
echo '{"type":"result","is_error":false,"result":"[]"}'
echo done >> "${answered}"
`,
    "utf-8",
  );
  chmodSync(cli, 0o755);
  writeFileSync(
    join(userData, "settings.json"),
    JSON.stringify({
      language: "zh",
      aiBackend: "claudeCli",
      aiBackendCommand: cli,
    }),
    "utf-8",
  );
  const logPath = join(userData, "WoWCombatLog-e2e.txt");
  writeFileSync(logPath, synthArenaLog(), "utf-8");

  const { app, page } = await launchApp(userData);
  try {
    await importLog(app, page, logPath);
    const matchId = firstMatchId(userData);

    // the file is "broken" from here on
    const cdp = await page.context().newCDPSession(page);
    let url = "";
    let broken = true;
    let requests = 0;
    cdp.on("Fetch.requestPaused", (e) => {
      url = e.request.url;
      requests++;
      void (broken
        ? cdp.send("Fetch.failRequest", {
            requestId: e.requestId,
            errorReason: "Failed",
          })
        : cdp.send("Fetch.continueRequest", { requestId: e.requestId }));
    });
    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*spellNames*" }],
    });
    await page.reload();
    const notice = page.getByTestId("data-notice").first();
    await expect(notice).toContainText("技能和天赋数据没有加载成功", {
      timeout: BOOT_TIMEOUT_MS,
    });

    // mended, and still no use to this page: the second import sends nothing
    broken = false;
    const before = requests;
    const again = await page.evaluate(
      (u) =>
        import(/* @vite-ignore */ u).then(
          () => "loaded",
          () => "failed",
        ),
      url,
    );
    expect([again, requests - before]).toEqual(["failed", 0]);

    // a model call main has under way
    await page.evaluate((id) => {
      void window.gladlog.analysis.run({
        matchId: id,
        candidates: [
          {
            id: "death:a:30",
            type: "death",
            t: 30,
            unitNames: ["Me-R"],
            facts: { t: "30", unit: "Me-R" },
          },
        ] as never,
        richContext: "0:10 x",
        spec: "Discipline Priest",
      } as never);
    }, matchId);
    const state = () =>
      page.evaluate(
        (id) => window.gladlog.analysis.getState(id),
        matchId,
      ) as Promise<{ running?: boolean; cached?: unknown }>;
    await expect.poll(async () => !!(await state()).running).toBe(true);

    await notice.getByTestId("data-reload").click();
    await expect(page.getByTestId("rpt-timeline")).toBeVisible({
      timeout: BOOT_TIMEOUT_MS,
    });
    await expect(page.getByTestId("data-notice")).toHaveCount(0);
    // it was not stopped by the fresh window…
    expect(existsSync(answered)).toBe(false);
    expect(!!(await state()).running).toBe(true);
    // …and its answer is there
    await expect
      .poll(async () => !!(await state()).cached, { timeout: 20_000 })
      .toBe(true);
    expect(existsSync(answered)).toBe(true);
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
