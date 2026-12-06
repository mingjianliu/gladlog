import { mkdir, readFile } from "node:fs/promises";
import { join, normalize } from "node:path";

import { _electron as electron, expect } from "@playwright/test";

import { BOOT_TIMEOUT_MS } from "../support/launch";

const [executablePath, language, isolatedProfile] = process.argv.slice(2);
if (
  !executablePath ||
  !process.env.APPDATA ||
  (language !== "zh" && language !== "en")
) {
  throw new Error(
    "Expected the installed executable, Windows APPDATA, and zh or en",
  );
}

// The Chinese install and the silent reinstall use the same default profile
// the uninstaller would remove if it regressed into deleting app data.
const expectedUserData = isolatedProfile ?? join(process.env.APPDATA, "gladlog");
const env: Record<string, string> = {};
for (const [name, value] of Object.entries(process.env)) {
  if (value !== undefined) env[name] = value;
}
delete env.GLADLOG_E2E;
delete env.GLADLOG_E2E_USER_DATA;
if (isolatedProfile) {
  await mkdir(isolatedProfile, { recursive: true });
  env.GLADLOG_E2E = "1";
  env.GLADLOG_E2E_USER_DATA = isolatedProfile;
}
const app = await electron.launch({ executablePath, env });
try {
  const runtime = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    userData: app.getPath("userData"),
  }));
  expect(runtime.packaged).toBe(true);
  expect(normalize(runtime.userData).toLowerCase()).toBe(
    normalize(expectedUserData).toLowerCase(),
  );
  const page = await app.firstWindow({ timeout: BOOT_TIMEOUT_MS });
  await expect(page.getByTestId("onboard")).toBeVisible({
    timeout: BOOT_TIMEOUT_MS,
  });
  await expect(page.locator("html")).toHaveAttribute(
    "lang",
    language === "zh" ? "zh-CN" : "en",
  );
  const settings = JSON.parse(
    await readFile(join(expectedUserData, "settings.json"), "utf8"),
  );
  expect(settings.language).toBe(language);
} finally {
  await app.close();
}
