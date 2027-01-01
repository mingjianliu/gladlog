import { expect, it } from "vitest";

import effects from "../src/data/castEffectAuraGenerated.json";
import manifest from "../src/data/datagen-manifest.json";

it("keeps the cast and aura pair counts in sync with the generated data", () => {
  const rows = Object.values(effects.casts);
  expect(manifest.artifacts["castEffectAuraGenerated.json"]).toMatchObject({
    casts: rows.length,
    pairs: rows.reduce((total, ids) => total + ids.length, 0),
  });
});
