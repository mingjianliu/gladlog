import { expect, it, vi } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run } from "../scripts/scan5/t681";

vi.mock("@gladlog/analysis/src/data/mitigationData", () => ({
  MITIGATION_OVERRIDES: {
    "387804": { pct: 15, schoolMask: 127 },
    "414658": { pct: 70, schoolMask: 127, pctOnOthers: 35 },
  },
}));

it("flags a copied DB2 row once per round and preserves extra semantics", () => {
  const violate = vi.fn();
  const auraEvents = ["387804", "387804", "414658"].map((spellId) => ({
    spellId,
    logLine: { timestamp: 123 },
  }));
  run({
    players: [{ auraEvents }],
    firstOwnerOfRound: true,
    violate,
    bump: vi.fn(),
  } as unknown as IRoundCtx);
  expect(violate).toHaveBeenCalledTimes(1);
  expect(violate.mock.calls[0]?.slice(0, 3)).toEqual([
    "duplicateMitigationOverride",
    "387804",
    123,
  ]);
});
