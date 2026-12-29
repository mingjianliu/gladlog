import { describe, expect, it } from "vitest";

import { CHAIN_LEGENDS } from "../src/analysis/buildFindingsPrompt";
import { positionMistakeEvents } from "../src/analysis/candidateFindings";

const owner = { id: "p1", name: "Owner" };
const stayed = (
  ownerSnaredSeconds: number | undefined,
  cc = { ownerCcSeconds: 2.403, ownerRootSeconds: 0 },
) =>
  positionMistakeEvents(
    [
      {
        type: "STAYED_IN" as const,
        atSeconds: 127,
        nearestEnemyName: "Enemy",
        ownerHpStartPct: 57,
        ownerHpMinPct: 12,
        startDistanceYards: 8,
        endDistanceYards: 9,
        minDistanceYards: 2,
        maxDistanceYards: 8,
        ...cc,
        ...(ownerSnaredSeconds === undefined ? {} : { ownerSnaredSeconds }),
      },
    ],
    owner,
  )[0]!.facts;

// A label may describe the existing rounded estimate. The underlying aura
// intervals can miss a break between two applications or miss a slow entirely.
describe("stayed-in snare duration", () => {
  it("keeps the original rounded value without promising a minimum", () => {
    expect(stayed(9.645)["snaredS"]).toBe("10");
    expect(stayed(0.499)["snaredS"]).toBeUndefined();
    expect(stayed(0.5)["snaredS"]).toBe("1");
    const legend = CHAIN_LEGENDS["position-mistake"]!;
    expect(legend).toContain("facts.snaredS (when present) = estimated time");
    expect(legend).toContain("rounded to the nearest second");
    expect(legend).not.toContain("at least that much");
  });
});
