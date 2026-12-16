/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T674 (wsl2 lead decision B, 2026-12-16): the spam fold's
 * threshold (`SPAM_FOLD_THRESHOLD`, a noise heuristic) keeps counting the
 * copy rows the cast lines never print — only the Overgrowth bundle row is
 * left out of it. The fold's own xN counts presses only.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeUnit } from "./ported/testHelpers";

const START = 1_000_000;
const ms = (s: number) => START + s * 1000;
const VE_PRESS = "360995"; // Verdant Embrace
const VE_COPY = "361195"; // its copy row (COPY_CAST_IDS)

// alternating targets: no F151 same-target run fold
const cast = (spellId: string, atS: number, dest: string): any => ({
  spellId,
  spellName: "Verdant Embrace",
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});

function render(rows: any[]): string[] {
  const owner = makeUnit("PlayerYou", {
    spec: CombatUnitSpec.Evoker_Preservation,
    spellCastEvents: rows,
  });
  const alice = makeUnit("Alice", { spec: CombatUnitSpec.Hunter_BeastMastery });
  const bob = makeUnit("Bob", { spec: CombatUnitSpec.Mage_Fire });
  const empty = {
    allyCleanse: [],
    ourPurges: [],
    hostilePurges: [],
    missedCleanseWindows: [],
    missedPurgeWindows: [],
  } as any;
  return buildMatchTimeline({
    owner,
    ownerSpec: "Preservation Evoker",
    ownerCDs: [],
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] } as any,
    ccTrinketSummaries: [],
    dispelSummary: empty,
    enemyDispelSummary: empty,
    enemyCCSummaries: [],
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: [owner, alice, bob],
    enemies: [],
    allUnits: [owner, alice, bob],
    matchStartMs: START,
    matchEndMs: ms(200),
    isHealer: true,
    playerIdMap: new Map([
      ["PlayerYou", 1],
      ["Alice", 2],
      ["Bob", 3],
    ]),
    enemyIdMap: new Map(),
    outgoingCCChains: [],
    criticalWindowSeconds: new Set<number>(),
  } as any)
    .split("\n")
    .filter((l) => /^\d+:\d\d {2}\[YOU\] \[CAST\]/.test(l));
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T674 — 折叠门槛照旧数复制行，折叠的 xN 只数按键", () => {
  const presses = Array.from({ length: 8 }, (_, i) => 10 + i * 5);
  const to = (i: number) => (i % 2 === 0 ? "Alice" : "Bob");

  it("8 次按键 + 8 行复制:门槛够 12,折成一行，写 x8", () => {
    const rows = presses.flatMap((t, i) => [
      cast(VE_PRESS, t, to(i)),
      cast(VE_COPY, t + 0.02, to(i)),
    ]);
    const lines = render(rows);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Verdant Embrace \(x8 over 35s\) → various/);
  });

  it("8 次按键、没有复制行：不到 12,逐条打印", () => {
    const lines = render(presses.map((t, i) => cast(VE_PRESS, t, to(i))));
    expect(lines).toHaveLength(8);
    expect(lines.every((l) => !/\(x\d/.test(l))).toBe(true);
  });
});
