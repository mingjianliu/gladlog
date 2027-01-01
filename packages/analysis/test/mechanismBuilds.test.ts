import { expect, it } from "vitest";

import timers from "../src/actionWindows/actionGcdTimers.json";
import power from "../src/actionWindows/actionPower.json";
import manifest from "../src/data/datagen-manifest.json";
import rating from "../src/data/hasteRatingGenerated.json";
import { ranges, verifyMechanismBuild } from "../src/data/mechanismBuilds";
import sources from "../src/data/rechargeSources.json";
import inventory from "../src/data/talentEffectInventoryGenerated.json";

it("rejects a partial refresh of any gated source", () => {
  const builds = { power: power.build, timers: timers.build, rating: rating.meta.build,
    sources: sources.build, inventory: inventory._meta.build };
  for (const [source, build] of Object.entries(builds))
    expect(build, source).toBe(manifest.build);
});

it("requires review of every mechanism when the live data build changes", () => {
  verifyMechanismBuild(manifest.build);
  const next = manifest.build.replace(/\d+$/, (n) => String(Number(n) + 1));
  expect(() => verifyMechanismBuild(next)).toThrow(
    `Re-verify mechanisms for ${next}: ${Object.keys(ranges).join(", ")}`,
  );
});
