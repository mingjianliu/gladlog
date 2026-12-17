import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { buildMatchContext, DefensiveState } from "@gladlog/analysis";

/** Reproduce the historical ablations without shipping their switches. */
export const REFERENCE_SHA = "6c5469655ed42eb34c856f0090123f961eb60f69";

type ReferenceOptions = NonNullable<Parameters<typeof buildMatchContext>[3]> & {
  controlEvidence?: boolean;
  observeCooldownReturns?: boolean;
  defensiveLifecycle?: "legacy" | "current";
};
type ContextArgs = Parameters<typeof buildMatchContext>;
type Historical = {
  ensureAnalysisData(): Promise<void>;
  DefensiveState: typeof DefensiveState;
  buildMatchContext(
    combat: ContextArgs[0],
    friends: ContextArgs[1],
    enemies: ContextArgs[2],
    options: ReferenceOptions,
  ): string;
};

function referenceEntry() {
  const root = process.env.GLADLOG_ROUND_REFERENCE;
  if (!root)
    throw Error(
      "Set GLADLOG_ROUND_REFERENCE to a clean checkout of " + REFERENCE_SHA,
    );
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  if (
    git("rev-parse", "HEAD") !== REFERENCE_SHA ||
    git(
      "status",
      "--porcelain",
      "--",
      "packages/analysis",
      "packages/parser-compat",
      "packages/parser",
    )
  )
    throw Error("Historical reference must be clean at " + REFERENCE_SHA);
  const entry = realpathSync(join(root, "packages/analysis/src/index.ts"));
  const resolve = createRequire(entry);
  for (const name of ["parser-compat", "parser"]) {
    if (
      !realpathSync(resolve.resolve("@gladlog/" + name)).startsWith(
        realpathSync(join(root, "packages", name)) + sep,
      )
    )
      throw Error(
        "Install the reference checkout's own workspace links for " + name,
      );
  }
  return entry;
}

export async function loadReference(): Promise<Historical> {
  const entry = referenceEntry();
  const api = (await import(pathToFileURL(entry).href)) as Historical;
  await api.ensureAnalysisData();
  return api;
}

/** Only this historical module supported null to bypass the lifecycle. */
export async function loadLegacyWindows() {
  const entry = referenceEntry();
  await loadReference();
  type Compute =
    typeof import("@gladlog/analysis/src/utils/offensiveWindows").computeOffensiveWindowsUncached;
  type Args = Parameters<Compute>;
  const mod = await import(
    new URL("./utils/offensiveWindows.ts", pathToFileURL(entry)).href
  );
  return (
    enemies: Args[0],
    friends: Args[1],
    combat: Args[2],
  ): ReturnType<Compute> =>
    mod.computeOffensiveWindowsUncached(
      enemies,
      friends,
      combat,
      undefined,
      null,
    );
}
